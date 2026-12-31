import { describe, expect, it, vi } from 'vitest';
import { allocate, fingerprint, planInput, receiptInput, returnEvents } from '../src/modules/returns/ledger';
import { parseReturnScreenshot } from '../src/modules/returns/screenshot';
import { fromYmd } from '../src/lib/dates';
import { barkDetail } from '../src/notify/bark-digest';
import { barkBatches } from '../src/notify/bark-alarms';

vi.mock('../src/lib/prisma', () => ({ prisma: {} }));

const purchase = { date: '2025-01-01', description: '商户甲', amount: 10000, source: '信用卡', destination: '工行 1234', due: '2025-01-10', expected: 9900, notify: true };
const plan = { ...purchase, id: 10, allocations: [{ amount: 1000 }] };
const receipt = { date: '2025-01-09', description: '到账', destination: '工行1234', amount: 8900, planIds: [10] };

describe('回款对账', () => {
  it('分笔和合并到账，逐分核销', () => {
    expect(allocate({ ...receipt, amount: 100 }, [plan])).toEqual([{ planId: 10, amount: 100 }]);
    expect(allocate({ ...receipt, amount: 17800, planIds: [10, 11] }, [plan, { ...plan, id: 11 }])).toEqual([
      { planId: 10, amount: 8900 }, { planId: 11, amount: 8900 },
    ]);
    expect(allocate({ ...receipt, planIds: [] }, [])).toEqual([]);
  });
  it('批量登记按所选顺序核对余额，单笔也须全额，不能混入未指定收款卡', () => {
    const other = { ...plan, id: 11, expected: 2000 };
    const batch = receiptInput.parse({ ...receipt, planIds: [11, 10], planBalances: [1000, 8900], amount: 9900 });
    expect(allocate(batch, [plan, other])).toEqual([{ planId: 11, amount: 1000 }, { planId: 10, amount: 8900 }]);
    expect(allocate({ ...receipt, destination: '', planBalances: [8900] }, [{ ...plan, destination: '' }]))
      .toEqual([{ planId: 10, amount: 8900 }]);
    expect(() => allocate({ ...batch, planBalances: [9900] }, [plan, other])).toThrow(/逐笔/);
    expect(() => allocate({ ...batch, planIds: [] }, [])).toThrow(/逐笔/);
    expect(() => allocate({ ...receipt, planBalances: [8900], amount: 500 }, [plan])).toThrow(/金额/);
    expect(() => allocate(batch, [plan, { ...other, destination: '' }])).toThrow(/收款卡已变更/);
    expect(() => allocate({ ...batch, destination: '' }, [plan, other])).toThrow(/收款卡已变更/);
    expect(() => allocate(batch, [plan])).toThrow(/已删除/);
    expect(fingerprint(batch)).toBe(fingerprint({ ...receipt, amount: 9900 }));
    for (const planBalances of [[], [0], [-1], [0.01], Array(101).fill(100)]) {
      expect(receiptInput.safeParse({ ...receipt, planBalances }).success).toBe(false);
    }
  });
  it('不允许错卡、跨日期、超收、重复关联或不等额合并', () => {
    for (const change of [{ amount: 8901 }, { date: '2024-12-31' }, { destination: '建行1234' }, { planIds: [10, 10] }, { planIds: [10, 11] }]) {
      expect(() => allocate({ ...receipt, ...change }, [plan, { ...plan, id: 11 }])).toThrow();
    }
    expect(() => allocate(receipt, [{ ...plan, expected: 1000 }])).toThrow();
  });
  it('拦截无效数据，去重不受修改回款日或重新匹配影响', () => {
    expect(planInput.safeParse({ ...purchase, due: '2024-12-01' }).success).toBe(false);
    expect(receiptInput.safeParse({ ...receipt, amount: -1 }).success).toBe(false);
    expect(receiptInput.safeParse({ ...receipt, destination: '6222 0000 0000 0000' }).success).toBe(false);
    expect(fingerprint({ ...purchase, due: '2025-01-14' })).toBe(fingerprint(purchase));
    expect(fingerprint({ ...receipt, planIds: [], destination: '工行 1234' })).toBe(fingerprint(receipt));
  });
  it('仅到期和逾期的未收余额参与提醒，可选 Bark 长铃并定位明细', () => {
    const events = (date: string) => returnEvents([plan, { ...plan, notify: false }, { ...plan, expected: 1000 }], fromYmd(date));
    expect(events('2025-01-09')).toEqual([]);
    const due = events('2025-01-10');
    expect(due).toHaveLength(1);
    expect(due[0].title).toContain('今天应回款 · 待收 ¥89.00');
    expect(barkDetail(due[0]).path).toBe('/returns?plan=10');
    expect(barkBatches(due, ['returns'])[0].alarm).toBe(true);
    expect(events('2025-01-12')[0].title).toContain('逾期 2 天');
  });
});

describe('回款截图', () => {
  it('长图最后一单实付被遮挡时保留单价待确认，不少一单也不把残缺金额当成实付', () => {
    const previous = Array.from({ length: 17 }, (_, i) =>
      '已完成 订单编号:20260102000000' + String(i).padStart(2, '0') + 'PO\n商品甲\n¥88.0 ×1\n共1件商品 实付款: ¥80.0');
    const header = ['预售订单', ...previous, '已完成', '订单编号:2026010200000020PO', '商品乙'];
    for (const tail of ['￥11,880.0 ×1\n共1件商品 实付款: ￥1188↑', '￥11880.0\n× 1\n共1件商品 实付款: ￥11880.',
      '￥11880.0\n共1件商品 实付款: ￥11...']) {
      const result = parseReturnScreenshot([...header, tail, '— END —'].join('\n'), 'plans');
      expect(result.transactions).toHaveLength(18);
      expect(result.transactions.at(-1)).toEqual({
        date: '2026-01-02', description: '商品乙 · 订单尾号000020', amount: 0, unitPrice: 11880,
      });
      expect(result.transactions.reduce((n, t) => n + t.amount, 0)).toBe(17 * 80);
      expect(result.warning).toContain('1 笔实付款不清晰');
    }
    const clear = [...header, '￥11880.0 ×1', '共1件商品 实付款: ￥11000.50 ↑ — END —'].join('\n');
    expect(parseReturnScreenshot(clear, 'plans').transactions.at(-1)?.amount).toBe(11000.50);
    expect(parseReturnScreenshot(clear, 'receipts').transactions).toEqual([]);
  });

  it('缺失订单头的缩略图只提供末笔候选，不推断日期、状态、卡号或到账', () => {
    const text = '<预售订单 ☆\n全部\n1000\n1000\n11880.0\nY1880';
    expect(parseReturnScreenshot(text, 'plans').transactions).toEqual([
      { date: '', description: '预售订单', amount: 0, unitPrice: 11880 },
    ]);
    expect(parseReturnScreenshot(text, 'receipts').transactions).toEqual([]);
    expect(parseReturnScreenshot(text.replace('Y1880', 'Y2500'), 'plans').transactions).toEqual([]);
    expect(parseReturnScreenshot(text.replace('全部', '已退款'), 'plans').transactions).toEqual([]);
  });

  it('同一编号的完整实付优先于残缺候选，同价不同编号不合并', () => {
    const block = '已完成 订单编号:2026010200000020PO\n商品乙\n￥320.0 ×1\n共1件商品 实付款: ￥';
    const text = ['预售订单', block + '32', block + '300', block.replace('20PO', '21PO') + '300'].join('\n');
    const { transactions } = parseReturnScreenshot(text, 'plans');
    expect(transactions.map(t => t.amount)).toEqual([300, 300]);
    expect(transactions.every(t => !t.unitPrice)).toBe(true);
  });

  it('不从多件、退款、折扣、实付为零或冲突金额推算单价', () => {
    for (const body of ['¥20.0 ×2', '¥20.0 ×1\n¥10.0 ×1', '¥20.0 ×1\n部分退款', '¥20.0 ×1\n优惠5元',
      '¥20.0 ×1\n实付款:¥0.00', '¥20.0 ×1\n实付20\n实付10']) {
      const text = '预售订单\n已完成 订单编号:2026010200000020PO\n商品\n' + body + '\n-- END --';
      expect(parseReturnScreenshot(text, 'plans').transactions).toEqual([]);
    }
  });

  it('待出库详情仅在待付款为零、汇总一致时按订单总额生成待核对消费', () => {
    const detail = [
      '订单详情', '联系售后·提交工单', '编号：JD-20261222-123 待出库', '旅行礼品券5000元',
      '旅行大额代金券', '5000', '商品图 ¥4951', '商品总额 ￥4951', '运费 +￥0',
      '总额：￥4951', '待付款：￥0', '下单时间：2026-12-2212:26:45',
    ].join('\n');
    const result = parseReturnScreenshot(detail, 'plans');
    expect(result.transactions).toEqual([{ date: '2026-12-22', amount: 4951, description: '旅行礼品券5000元 · 订单尾号22-123' }]);
    expect(result.warning).toContain('核对实际付款');
    expect(parseReturnScreenshot(detail.replace('总额：￥4951', '总金额：\n￥4,951.00')
      .replace('待付款：￥0', '待付款：￥0.00'), 'plans').transactions).toEqual(result.transactions);
    expect(parseReturnScreenshot(detail, 'receipts').transactions).toEqual([]);
    for (const invalid of [detail.replace('待付款：￥0', '待付款：￥0.01'), detail.replace('待付款：￥0', ''),
      detail.replace('总额：￥4951', '总额：￥5000'), detail.replace('运费 +￥0', '运费 +￥10'),
      detail.replace('待出库', '待支付'), detail.replace('下单时间', '发货时间'), detail + '\n已退款',
      detail + '\n已取消', detail + '\n总额：￥123', detail + '\n编号：JD-20261222-456 待出库']) {
      expect(parseReturnScreenshot(invalid, 'plans').transactions).toEqual([]);
    }
  });

  it('订单详情合并重复编号，只取实付款，区分券面值、商品价和下单日期', () => {
    const detail = [
      '<订单详情 ☆ 0', '已完成 订单号：2026010200001234PO', '收货地址示例', '1000元酒店预订代券',
      '1000', '￥9900.0 ×null', '订单信息', '订单编号： 2026010200001234P0',
      '商品总额： ￥9900.0', '下单时间： 2026-01-0312:41', '支付方式： 支付宝', '实付款： ￥9900.0',
    ].join('\n');
    const parsed = parseReturnScreenshot(detail, 'plans');
    expect(parsed.transactions).toEqual([{ date: '2026-01-03', amount: 9900, description: '1000元酒店预订代券 · 订单尾号001234' }]);
    expect(parsed.warning).toContain('下单日期');
    expect(parsed.fields.tail).toBeUndefined();
    const paid = parseReturnScreenshot(detail.replace('实付款： ￥9900.0', '付款时间：2026-01-04 00:01\n实付款：\n￥9,800.50'), 'plans');
    expect(paid.transactions[0]).toMatchObject({ amount: 9800.5, date: '2026-01-04' });
    expect(paid.warning).toBeUndefined();
    expect(parseReturnScreenshot(detail, 'receipts').transactions).toEqual([]);
    for (const invalid of [detail.replace('已完成','已退款'), detail.replace('已完成','待支付'),
      detail.replace('1234P0','5678P0'), detail.replace('实付款','优惠金额'), detail + '\n实付款：￥12']) {
      expect(parseReturnScreenshot(invalid, 'plans').transactions).toEqual([]);
    }
  });

  it('预售订单列表逐笔读取实付款，不累计单价，不把编号当卡号或回款', () => {
    const list = [
      '预售订单', '全部 已完成 已退款',
      '已完成 订单编号：2026010200000001P0', '训练包|定制|原...', '商品图 ￥900.0 ×2', '共2件商品 实付款：￥1,420.0',
      '已完成', '订单编号：2026010200000002PO', '训练包|定制|原.', '￥1420.0 x1', '共1件商品实付款：', '￥1420.0',
      '已完成 订单编号：2026010200000003PO', '训练包', '付款时间：2026年1月3日 09:20', '共1件商品 实付款：￥70.01',
      '已完成 订单编号：2026010200000001PO', '训练包', '共2件商品 实付款：￥1420.0',
    ].join('\n');
    const result = parseReturnScreenshot(list, 'plans');
    expect(result.fields.tail).toBeUndefined();
    expect(result.transactions).toEqual([
      { date: '2026-01-02', description: '训练包|定制 · 订单尾号000001', amount: 1420 },
      { date: '2026-01-02', description: '训练包|定制 · 订单尾号000002', amount: 1420 },
      { date: '2026-01-03', description: '训练包 · 订单尾号000003', amount: 70.01 },
    ]);
    expect(result.warning).toContain('订单编号前八位');
    expect(result.warning).toContain('跳过 1 条');
    expect(parseReturnScreenshot(list, 'receipts').transactions).toEqual([]);
  });

  it('预售订单跳过退款、未付和实付不明的订单，编号日期不合法时留空', () => {
    const list = [
      '预售订单', '已完成 订单编号：2026023000000001PO', '商品甲', '共1件商品实付款：￥200.0',
      '已退款', '订单编号：2026010200000002PO', '商品乙', '共1件商品实付款：￥80.0',
      '待支付 订单编号：2026010200000003PO', '商品丙', '共1件商品实付款：￥90.0',
      '已完成 订单编号：2026010200000004PO', '商品丁', '￥75.0 ×1',
      '已完成 订单编号：2026010200000005PO', '商品戊', '实付款：￥60.00', '实付款：￥65.00',
      '已完成 订单编号：2026010200000006PO', '商品己', '实付款：￥50.00', '部分退款',
    ].join('\n');
    const result = parseReturnScreenshot(list, 'plans');
    expect(result.transactions).toEqual([{ date: '', description: '商品甲 · 订单尾号000001', amount: 200 }]);
    expect(result.warning).toContain('请补填');
    expect(parseReturnScreenshot('预售订单\n已退款 订单编号：2026010200000007PO\n￥85.0', 'plans').transactions).toEqual([]);
  });

  it('根据方向区分单笔支付和入账，忽略余额和手续费', () => {
    const text = '已到账\n+￥1,200.01\n付款人：测试甲\n收款账户 工行(1234)\n交易时间 2025年1月2日 12:00\n余额 2500.99\n手续费 0.01';
    expect(parseReturnScreenshot(text, 'receipts').transactions).toEqual([{ amount: 1200.01, description: '测试甲', date: '2025-01-02', tail: '1234' }]);
    expect(parseReturnScreenshot(text, 'plans').transactions).toEqual([]);
    expect(parseReturnScreenshot('支付成功\n实付金额：¥80.01\n商户名称：测试店\n2025/01/01', 'plans').transactions[0]).toMatchObject({ amount: 80.01, description: '测试店' });
  });
  it('区分流水方向和信用卡账单正负，拒绝不确定金额', () => {
    const raw = '2025-01-01 交易甲 -100.00\n2025-01-02 转入 +100.00';
    expect(parseReturnScreenshot(raw, 'plans').transactions.map(r => r.description)).toEqual(['交易甲']);
    expect(parseReturnScreenshot(raw, 'receipts').transactions.map(r => r.description)).toEqual(['转入']);
    expect(parseReturnScreenshot('2025-01-01 示例商户 80.00', 'plans').transactions).toHaveLength(1);
    expect(parseReturnScreenshot('付款账户 尾号1234\n到账金额 80.00', 'receipts').fields.tail).toBeUndefined();
    expect(parseReturnScreenshot('信用卡未出账单\n2025-01-01 商户甲 80.00', 'plans').transactions).toHaveLength(1);
    for (const raw of ['转账失败\n¥5.00', '账户余额\n¥5.00', '¥20.00\n¥12.99', '美元\n+5.00']) {
      expect(parseReturnScreenshot(raw, 'receipts').transactions).toEqual([]);
    }
  });
});

it('不指定收款卡也能记消费、提醒、手动核销，不能用空卡合并不同指定卡', () => {
  const noCard = planInput.parse({ ...purchase, destination: undefined });
  const income = receiptInput.parse({ ...receipt, destination: '  ' });
  expect(noCard.destination).toBe('');
  expect(income.destination).toBe('');
  const unknown = { ...plan, destination: '' };
  expect(returnEvents([unknown], fromYmd(plan.due))[0].body).toContain('商户甲\n应回');
  for (const [r, p] of [[income, plan], [income, unknown], [receipt, unknown]] as const) {
    expect(allocate(r, [p])).toEqual([{ planId: 10, amount: 8900 }]);
  }
  expect(() => allocate({ ...income, amount: 17800, planIds: [10, 11] }, [
    plan, { ...plan, id: 11, destination: '另一张储蓄卡' },
  ])).toThrow('收款卡不同');
});

describe('储蓄卡流水截图', () => {
  it('按日期分组，过滤支出、余额、合计、失败及负数转入，不拿付款卡当收款卡', () => {
    const r = parseReturnScreenshot('账户明细\n储蓄卡 尾号1234\n2025年1月\n本月收入 +999.00\n16日\n跨行转入 +¥1,200.01\n付款方 借记卡尾号8888\n余额 3,000.00\n微信支付 -50.00\n转入 -80.00\n15日\n网银来账\n+ 89.00\n借记卡123412:01\n转账失败 +100.00', 'receipts');
    expect(r.fields.tail).toBe('1234');
    expect(r.transactions).toEqual([
      { date: '2025-01-16', description: '跨行转入', amount: 1200.01, tail: '1234' },
      { date: '2025-01-15', description: '网银来账 12:01', amount: 89, tail: '1234' },
    ]);
  });
  it('识别行首日期，保留不同时间，截断日期和非法日期不能自动沿用', () => {
    const r = parseReturnScreenshot('交易明细\n转账 +80.00\n2025-01-10 08:30 跨行转入 +89.00\n2025/01/10 11:30 跨行转入 +89.00\n2025年2月30日\n转入 +70.00\n支出 80.00', 'receipts');
    expect(r.transactions.map(t => t.date)).toEqual(['', '2025-01-10', '2025-01-10', '']);
    expect(r.transactions[1].description).not.toBe(r.transactions[2].description);
    expect(r.warning).toContain('日期');
  });
  it('保存时重新检查待收余额和日期，手工登记仍可部分核销', () => {
    const batch = receiptInput.parse({ ...receipt, matchDays: 1 });
    expect(allocate(batch, [plan])).toEqual([{ planId: 10, amount: 8900 }]);
    expect(() => allocate({ ...batch, matchDays: 0 }, [plan])).toThrow(/日期/);
    expect(() => allocate(batch, [{ ...plan, allocations: [] }])).toThrow(/待收/);
    expect(allocate(receipt, [{ ...plan, allocations: [] }])).toHaveLength(1);
  });
});

it('缩略图按原图顺序保留候选、缺口和被遮挡末单，不从模糊金额直接入账', () => {
  const text = '预售订单\n全部\n1000\n11880.0\nY1880';
  const bands = [120, null, 120, null];
  const result = parseReturnScreenshot(text, 'plans', [], bands);
  expect(result.transactions.map(t => [t.date, t.amount, t.unitPrice])).toEqual([
    ['', 0, 120], ['', 0, 120], ['', 0, 11880],
  ]);
  expect(result.warning).toContain('第 2 笔');
  expect(parseReturnScreenshot(text, 'receipts', [], bands).transactions).toEqual([]);
  expect(parseReturnScreenshot(text + '\n退款中', 'plans', [], bands).transactions).toEqual([]);
});

it('多笔训练包独立识别，不把商品名课时数量当成金额', () => {
  const lines = ['预售订单', '全部 已完成 已退款'];
  const amounts = [14240, 21360, 7120];
  amounts.forEach((n, i) => lines.push('已完成 订单编号:20260102000020' + i + 'PO',
    '私教20课时进阶训练包 | 1V1定制 | 原...', '￥' + n + '.0 ×1', '共1件商品 实付款：￥' + n + '.0'));
  expect(parseReturnScreenshot(lines.join('\n'), 'plans').transactions.map(t => t.amount)).toEqual(amounts);
});
describe('同卡汇总到账', () => {
  it('识别工行行首日号并隔离缺失的月份，不把金额或时间当日期', () => {
    const lines = '账户明细\n储蓄卡2056\n2026年12月\n29 ¥ 他行汇入 +42,720.00\n25 他行汇入 +35,640.00';
    const full = parseReturnScreenshot(lines, 'receipts');
    expect(full.transactions.map(r => [r.date,r.description,r.amount])).toEqual([
      ['2026-12-29','他行汇入',42720], ['2026-12-25','他行汇入',35640],
    ]);
    const cropped = parseReturnScreenshot(lines.replace('2026年12月\n',''), 'receipts');
    expect(cropped.transactions.map(r => [r.date,r.dayHint])).toEqual([['','29'],['','25']]);
    const invalid = parseReturnScreenshot('账户明细\n2026年2月\n29 他行汇入 +1.00\n12:31 他行汇入 +2.00','receipts');
    expect(invalid.transactions.map(r => r.date)).toEqual(['','']);
  });
  it('储蓄卡流水合并到账校验全部余额、日期和卡，不允许拆分变化或超额', () => {
    const planBalances = [1424000,2136000,712000];
    const plans = planBalances.map((expected,i) => ({ ...plan, id:i+1, expected, allocations:[] }));
    const row = { ...receipt, planIds:[1,2,3], amount:4272000, planBalances, matchDays:1 };
    expect(allocate(row,plans)).toEqual(plans.map(p => ({planId:p.id, amount:p.expected})));
    expect(() => allocate({...row,planBalances:undefined},plans)).toThrow(/余额/);
    expect(() => allocate({...row,amount:4271999},plans)).toThrow(/金额/);
    expect(() => allocate({...row,planBalances:[1423999,2136001,712000]},plans)).toThrow(/变更/);
    expect(() => allocate(row,[plans[0],{...plans[1],due:'2025-01-11'},plans[2]])).toThrow(/日期/);
    expect(() => allocate(row,[plans[0],{...plans[1],destination:'另一张卡'},plans[2]])).toThrow(/收款卡/);
    const empty = plans.map(p => ({...p,destination:''}));
    const snapshot = receiptInput.parse({...row,unassignedPlanIds:[1,2,3]});
    expect(allocate(snapshot,empty)).toEqual(allocate(row,plans));
    expect(allocate({...snapshot,unassignedPlanIds:[2,3]},[plans[0],...empty.slice(1)])).toEqual(allocate(row,plans));
    expect(() => allocate(row,empty)).toThrow(/收款卡/);
    expect(() => allocate(snapshot,[plans[0],...empty.slice(1)])).toThrow(/变更/);
    expect(() => allocate(snapshot,[{...plans[0],destination:'异卡'},...empty.slice(1)])).toThrow(/变更/);
    expect(() => allocate(snapshot,[{...empty[0],due:receipt.date},...empty.slice(1)])).toThrow(/日期/);
    expect(() => allocate({...snapshot,unassignedPlanIds:[5]},empty)).toThrow(/收款卡/);
    expect(() => allocate({...snapshot,matchDays:undefined},empty)).toThrow(/收款卡/);
    expect(() => allocate({...snapshot,destination:''},empty)).toThrow(/收款卡/);
  });
});
