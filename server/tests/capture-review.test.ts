import { describe, expect, it, vi } from 'vitest';
import { reviewReturnImage, type Layout } from '../src/modules/returns/capture-review';
import { orderKey } from '../src/modules/returns/screenshot';

const pending = [
  '订单详情', '编号：JD-20250519-123 待出库', '旅行券5000元', '商品总额 ￥4951',
  '运费 +￥0', '总金额：￥4951', '待付款：￥0', '下单时间：2025-05-19 12:26:45',
].join('\n');
const done = ['订单详情', '已完成 订单号：2025051900001234PO', '1000元酒店代金券', '￥9900.0 ×null',
  '订单信息', '订单编号：2025051900001234P0', '商品总额：￥9900.0', '下单时间：2025-05-19 12:41', '实付款：￥9900.0'].join('\n');
const amounts = [
  { label: '待付款', value: '￥0', score: .88, y: .72 },
  { label: '运费', value: '+￥0', score: .85, y: .60 },
];
const read = (text: string, layout: Partial<Layout> = {}) => reviewReturnImage({text, ...layout}, 'plans', []);

describe('按原图字段核对', () => {
  it.each(['运费', '运费 +*0', '运费 +$0', '运费 +￥O'])('复读 %s 后只按订单总额生成待核对草稿', async freight => {
    const retry = vi.fn();
    const text = pending.replace('运费 +￥0', freight).replace('待付款：￥0', '待付款：￥O');
    const result = await reviewReturnImage({ text, amounts }, 'plans', [], retry);
    expect(retry).not.toHaveBeenCalled();
    expect(result.page.transactions).toMatchObject([{ date:'2025-05-19', amount:4951, review: expect.any(String), orderKey:orderKey('JD-20250519-123') }]);
    expect(result.first).toBe(0);
    expect(result.reviewCount).toBe(1);
  });

  it.each(['运费 +* 0', '运费 +× 0'])('%s 仅在局部复读确认零运费时恢复订单金额', async freight => {
    const text = pending.replace('运费 +￥0', freight);
    const result = await read(text, { amounts: [amounts[1]] });
    expect(result.issues).not.toContain('amount_conflict');
    expect(result.page.transactions).toMatchObject([{
      amount: 4951, date: '2025-05-19', review: '待付款为零，请核对实际支付金额和日期', orderKey: orderKey('JD-20250519-123'),
    }]);
    const missing = await read(text);
    expect(missing.issues).not.toContain('amount_conflict');
    expect(missing.page.transactions).toMatchObject([{ amount: 0, review: expect.stringContaining('运费未读清') }]);
    const mismatch = await read(text, { amounts: [{ ...amounts[1], value: '+￥1' }] });
    expect(mismatch.issues).toContain('amount_conflict');
    expect(mismatch.page.transactions[0].amount).toBe(0);
    for (const invalid of ['运费 +* 0.01', '运费 +× 1', '运费 -* 0']) {
      const conflict = await read(text.replace(freight, invalid), { amounts });
      expect(conflict.page.transactions[0].amount).toBe(0);
    }
  });

  it('编号冒号、时间标点偏差不丢金额，复读未确认或冲突只保留可靠字段', async () => {
    const varied = pending.replace('编号：', '编号 ').replace('26:45','26.45');
    expect((await read(varied)).page.transactions[0].amount).toBe(4951);
    for (const text of [pending.replace('待付款：￥0', '待付款：'), pending.replace('待付款：￥0',''),
      pending.replace('运费 +￥0','运费 +￥10'), pending.replace('总金额：￥4951', '总金额：￥495'),
      pending.replace('编号：JD-20250519-123 ', '')]) {
      expect((await read(text)).page.transactions).toMatchObject([{ date:'2025-05-19', amount:0, review:expect.any(String) }]);
    }
    const low = await read(pending.replace('待付款：￥0', '待付款：'), {amounts: [{...amounts[0], score: .6}]});
    expect(low.page.transactions[0].amount).toBe(0);
  });
  it('不采用退款、未付、币种冲突和跨单证据', async () => {
    for (const text of [pending.replace('待付款：￥0','待付款：￥0.01'), pending + '\n已取消', pending + '\n已退款',
      pending.replace('旅行券','USD 旅行券'), done.replace('已完成','待支付'), done.replace('1234P0','1235P0')]) {
      expect((await read(text,{ amounts })).page.transactions).toEqual([]);
    }
    expect((await reviewReturnImage({text:pending, amounts},'receipts',[])).page.transactions).toHaveLength(0);
  });
  it('完成单折扣或少一位数不能默默按实付保存', async () => {
    const clear = (await read(done)).page.transactions[0];
    expect(clear.amount).toBe(9900);
    const risky = await read(done.replace('实付款：￥9900.0','实付款：￥990.0'));
    expect(risky.page.transactions).toMatchObject([{ amount:0, orderKey:clear.orderKey, review:expect.any(String) }]);
    expect(risky.issues).toContain('amount_conflict');
    expect((await read(done.replace('代金券','礼品券'))).page.transactions[0].orderKey).toEqual(clear.orderKey);
  });

  it('保留长图每个位置，金额候选不入账，不能跨笔', async () => {
    const bands = [3100, null, 5000];
    const bandRegions = bands.map((_, i) => ({ top: i/3, bottom: (i+1)/3 }));
    const result = await read('预售订单\n全部 已完成 已退款\n标题', { bands, bandRegions });
    expect(result.page.transactions.map(t => [t.position, t.unitPrice, t.amount])).toEqual([[1,3100,0],[2,undefined,0],[3,5000,0]]);
    expect(result.page.transactions[1].region).toEqual(bandRegions[1]);
    expect(result.reviewCount).toBe(3);
    expect(result.first).toBe(2);
  });
  it('已完成但漏金额保留位置，退款跳过，同日同价不同编号保留', async () => {
    const list = ['预售订单', '已完成 订单编号:2025051900001111PO','商品甲','实付款:￥99',
      '已退款 订单编号:2025051900002222PO','实付款:￥99','已完成 订单编号:2025051900003333PO','实付款:',
      '已完成 订单编号:2025051900004444PO','实付款:￥99'].join('\n');
    const result = await read(list);
    expect(result.page.transactions.map(t => [t.position,t.amount])).toEqual([[1,99],[3,0],[4,99]]);
    expect(result.page.transactions[0].orderKey).not.toEqual(result.page.transactions[2].orderKey);
  });
  it('储蓄卡收入定位原图，保留低置信度提示，支出不会混入', async () => {
    const result = await reviewReturnImage({ text:'账户明细\n2025年05月19日\n转账收入 +123.00\n购物 -100.00',
      boxes: [{x:.8,y:.4,w:.1,h:.02,text:'+123.00',score:.6}] },'receipts',[]);
    expect(result.page.transactions).toMatchObject([{ amount:123, review:expect.any(String), region:{top:expect.closeTo(.35),bottom:expect.closeTo(.47)} }]);
  });
});

it('中间编号丢失也按区域恢复位置，不把后一笔的金额拼给前一笔', async () => {
  const text = '预售订单\n已完成 订单编号:2025051900001111PO\n实付款:￥90\n已完成 订单编号:2025051900002222PO\n实付款:￥110';
  const bands = [90, 100, 110];
  const result = await read(text, {
    bands, bandRegions: bands.map((_, i) => ({ top: i/3, bottom: (i+1)/3 })),
    boxes: [.1,.72].map(y => ({ x:.5,y,w:.3,h:.04,text:'订单编号',score:.95 })),
  });
  expect(result.page.transactions.map(t => [t.position,t.amount,t.unitPrice])).toEqual([[1,90,undefined],[2,0,100],[3,110,undefined]]);
});

it('复读超时不丢失日期，未付状态不补零', async () => {
  const result = await reviewReturnImage({text:pending.replace('待付款：￥0','待付款：')},'plans',[],
    async () => { throw new Error('timeout'); });
  expect(result.issues).toContain('retry_failed');
  expect(result.page.transactions).toMatchObject([{amount:0,date:'2025-05-19',review:expect.stringContaining('待付款')}]);
});

describe('预售订单局部实付复读', () => {
  const last = ['已完成', '订单编号：2025051800004321PO', '1000元酒店代金券',
    '￥9,900 ×1', '共1件商品 实付款：￥9900.不', '— END —'].join('\n');
  const box = (y: number) => ({ x:.5, y, w:.3, h:.02, text:'订单编号', score:.96 });
  const local = { label:'实付款', value:'￥9900', y:.9, score:.97 };
  const layout = { boxes:[box(.6)], amounts:[local] };
  const review = (tail: string, extra: Partial<Layout> = {}) => read('预售订单\n' + tail, { ...layout, ...extra });
  const torn = last.replace('￥9,900 ×1','￥9900×|');
  const summary = { ...box(.89), text:'共1件商品 实付款：￥9900.不' };
  const item = { ...box(.8), text:'￥9900×|', score:.84 };
  const price = { label:'单价', value:'￥9900.0', y:.81, score:.98 };
  const missingItem = last.replace('￥9,900 ×1', '');
  const fragment = { label:'实付整数部分', value:'￥9900', y:.9, score:.94 };

  it('同一实付行的整数复读和独立单价一致时仅预填，保留小数位核对提示', async () => {
    const check = async (tail:string, readings=[price, fragment]) =>
      review(tail, {boxes:[box(.6), item, summary], amounts:readings});
    for (const tail of [torn, torn.replace('实付款', '实 付款'), torn.replace('9900.不', '9900.')]) {
      const result = await check(tail);
      expect(result.page.transactions).toMatchObject([{amount:9900, review:expect.stringContaining('小数位')}]);
      expect(result.issues).toEqual(['partial_paid_review','manual_review']);
      expect(result.reviewCount).toBe(1);
      expect(result.page.transactions[0].unitPrice).toBeUndefined();
    }
    for (const readings of [[fragment], [price, {...fragment,score:.83}], [price,{...fragment,y:.79}],
      [price,{...fragment,value:'￥990'}], [price,fragment,local], [price,fragment,fragment],
      [{...price,score:.8},fragment], [{...price,value:'￥9900.05'},fragment]]) {
      expect((await check(torn,readings)).page.transactions[0].amount).toBe(0);
    }
    for (const suffix of ['990.不', '9900.1不', '9900.05不', '9900.万','9900.\n33']) {
      expect((await check(torn.replace('9900.不',suffix))).page.transactions[0].amount).toBe(0);
    }
    for (const extra of ['优惠￥20','运费￥1','共2件商品','×2','实付￥200']) {
      expect((await check(torn.replace('共1件',extra+'\n共1件'))).page.transactions[0].amount).toBe(0);
    }
    for (const fee of ['配送费￥0.10', '服务费 0.20元', '包装费￥0.10', '邮费￥1', '补贴￥1', '另计 +￥0.10']) {
      const result = await check(torn.replace('共1件', fee + '\n共1件'));
      expect(result.page.transactions[0].amount, fee).toBe(0);
      expect(result.page.transactions[0].unitPrice).toBeUndefined();
      expect(result.issues).toContain('settlement_adjustment');
    }
    for (const state of ['已取消','已退款','未支付']) {
      expect((await check(torn.replace('已完成',state))).page.transactions).toEqual([]);
    }
  });

  it('实付标题无法定位时明确记录原因，不能跨行采用金额', async () => {
    const result = await review(torn, {boxes:[box(.6),item], amounts:[price,fragment]});
    expect(result.page.transactions[0].amount).toBe(0);
    expect(result.issues).toContain('unclear_paid_label');
  });

  it('首轮没取到单价时，商品框或独立复读均可核对同一订单的金额', async () => {
    for (const result of [
      await review(torn, {boxes:[box(.6), item, summary]}),
      await review(missingItem, {boxes:[box(.6), summary], amounts:[price, local]}),
      await review(missingItem.replace('9900.不','9900.0↑不'), {amounts:[price, local]}),
    ]) {
      expect(result.first).toBe(0);
      expect(result.page.transactions).toMatchObject([{
        position:1, orderKey:orderKey('2025051800004321PO'), date:'2025-05-18',
        amount:9900, review:expect.stringContaining('请核对'),
      }]);
      expect(result.reviewCount).toBe(1);
      expect(result.issues).toEqual(['manual_review']);
    }
  });

  it('只区分商品图上的宣传语，结算区文字、优惠金额和运费仍会阻止预填', async () => {
    const promo = { ...box(.7), x:.07, w:.15, text:'可叠加官方优惠使用' };
    const text = last.replace('￥9,900', promo.text + '\n￥9,900');
    const boxes = [box(.6), promo, {...item, text:'￥9900.0'}, summary];
    const result = await review(text, {boxes});
    expect(result.first).toBe(0);
    expect(result.page.transactions).toMatchObject([{amount:9900, review:expect.any(String)}]);
    for (const extra of ['已优惠 5 元','运费 +￥5','减免5','×2','实付款￥10','共2件商品']) {
      expect((await review(text.replace('共1件', extra + '\n共1件'), {boxes})).page.transactions[0].amount).toBe(0);
    }
    const misplaced = await review(text, {boxes:[box(.6), {...promo, x:.6}, item, summary]});
    expect(misplaced.page.transactions[0].amount).toBe(0);
    expect(misplaced.issues).toContain('settlement_adjustment');
    const caption = '可叠加官方优惠使';
    const clipped = await review(text.replace(promo.text, caption),
      {boxes:[box(.6), {...promo,text:caption}, item, summary], amounts:[price,fragment]});
    expect(clipped.page.transactions).toMatchObject([{amount:9900,review:expect.stringContaining('小数位')}]);
  });

  it('不借用相邻订单的数字，不把券面值或可疑的局部读数当实付', async () => {
    for (const changed of [{...price, y:.5}, {...price, y:.93}, {...price, score:.7}, {...price, value:'￥1000'}]) {
      const result = await review(missingItem, {boxes:[box(.6), summary], amounts:[local,changed]});
      expect(result.page.transactions[0].amount).toBe(0);
    }
    const conflict = await review(torn, {boxes:[box(.6), item, summary], amounts:[local,{...price,value:'￥990'}]});
    expect(conflict.issues).toContain('amount_conflict');
    expect(conflict.page.transactions[0].amount).toBe(0);
    expect(conflict.page.transactions[0].unitPrice).toBeUndefined();
    const noUnit = await review(missingItem, {boxes:[box(.6),{...item, x:.06, w:.15, text:'￥9900'},summary]});
    expect(noUnit.issues).toContain('missing_unit_price');
    const noPayment = await review(torn, {boxes:[box(.6), item, summary], amounts:[price]});
    expect(noPayment.issues).toContain('missing_paid_read');
    expect(noPayment.page.transactions).toMatchObject([{amount:0, unitPrice:9900, review:expect.any(String)}]);
  });

  it('同一单局部金额、单件价格和可见整数位一致时预填，保留强制核对', async () => {
    const first = '已完成 订单编号:2025051900001234PO\n商品甲\n实付款:￥5940\n';
    const result = await review(first + last, { boxes:[box(.1), box(.6)] });
    expect(result.page.transactions).toMatchObject([
      { position:1, amount:5940, date:'2025-05-19' },
      { position:2, amount:9900, date:'2025-05-18', review:expect.any(String), orderKey:orderKey('2025051800004321PO') },
    ]);
    expect(result.page.transactions[1].unitPrice).toBeUndefined();
    expect(result.reviewCount).toBe(1);
    expect(result.issues).toEqual(['manual_review']);
    expect(result.page.warning).not.toContain('补填');
  });

  it('缺少可信复读、跨订单、重复或读数不同都不填金额', async () => {
    for (const amounts of [[], [{...local, y:.59}], [{...local, score:.79}], [local, local],
      [{...local, value:'￥9900.01'}], [{...local, label:'商品总额'}]]) {
      expect((await review(last, {amounts})).page.transactions).toMatchObject([{amount:0, date:'2025-05-18'}]);
    }
    const repeated = await review(last + '\n' + last, {boxes:[box(.1),box(.6)]});
    expect(repeated.page.transactions).toMatchObject([{amount:0}]);
  });

  it('不从折扣、多件、运费、券面值、残缺整数或被换行的角分推断实付', async () => {
    for (const text of [last.replace('×1','×2'), last.replace('×1','×1\n优惠50元'),
      last.replace('×1','×1\n运费￥10'), last.replace('￥9,900 ×1','9900 ×1'),
      last.replace('9900.不','990.不'), last.replace('9900.不','9900.\n95')]) {
      expect((await review(text)).page.transactions).toMatchObject([{amount:0, date:'2025-05-18'}]);
    }
    for (const text of [last.replace('已完成','已退款'), last.replace('已完成','待支付'),
      last.replace('￥9900.不','\n￥0.00')]) {
      expect((await review(text)).page.transactions).toEqual([]);
    }
  });

  it('单价也缺失时保留本单有效日期，真实支付时间优先，不复制邻单日期', async () => {
    const partial = last.replace('￥9,900 ×1', '');
    expect((await review(partial)).page.transactions).toMatchObject([{amount:0, date:'2025-05-18'}]);
    expect((await review(partial.replace('20250518', '20250230'))).page.transactions[0].date).toBe('');
    expect((await review(partial + '\n支付时间:2025-05-20')).page.transactions[0].date).toBe('2025-05-20');
  });
});

it('支付详情和储蓄卡只返回诊断标记，区分优惠核平、缺失和仅有日号', async () => {
  const text = ['账单详情','测试店>','-98.50','交易成功','订单金额 100.00','示例银行减 -1.50>','金',
    '支付时间 2026-12-25 17:26:08','付款方式 示例银信卡(1234)>'].join('\n');
  const result = await reviewReturnImage({ text }, 'plans', []);
  expect(result.checks).toEqual(['payment_detail', 'merchant_header', 'paid_read', 'gross_read',
    'discount_normalized', 'discount_read', 'payment_balanced', 'tail_read']);
  const noDiscount = await reviewReturnImage({ text: text.replace('示例银行减 -1.50>', '') }, 'plans', []);
  expect(noDiscount.checks).toContain('discount_missing');
  expect(noDiscount.issues).toContain('amount_conflict');
  const plain = await reviewReturnImage({ text: text.replace('订单金额 100.00\n示例银行减 -1.50>\n金\n', '') }, 'plans', []);
  expect(plain.checks).toContain('gross_absent');
  expect(plain.checks).toContain('merchant_header');
  const partial = await reviewReturnImage({ text: '交易明细\n29 他行汇入 +99.00' }, 'receipts', []);
  expect(partial.checks).toContain('day_only');
});

it('工行全部账户：月标题、左列日号与星期校验，卡尾紧接时间及余额，不把支出或余额当到账', async () => {
  const text = [
    '全部账户 筛选 选择时间', '收￥88,000.00', '12月 收支分析', '支￥55,000.00',
    '30 跨行汇款 -40,000.00', '周三 示例', '工银借记卡205617:54:54 余额：3.374.64',
    '消费 -0.51', '商户', '贷记卡570113:44:05',
    '29 他行汇入 +42,720.00', '周二 示例公司', '工银借记卡205610:14:32 余额：43.374.64',
    '27 跨行汇款 -14,000.00', '周日 示例', '工银借记卡205622:46:13 余额：654.64',
    '25 他行汇入 +35,640.00', '周五 示例公司', '工银借记卡205616:28:28 余额：64,654.64',
  ].join('\n');
  const read = (source: string) => reviewReturnImage({ text: source }, 'receipts', []);
  vi.useFakeTimers();
  try {
    for (const now of ['2026-12-31', '2027-01-01']) {
      vi.setSystemTime(new Date(now + 'T08:00:00+08:00'));
      const result = await read(text);
      expect(result.page.transactions).toEqual([
        { date: '2026-12-29', tail: '2056', description: '他行汇入 10:14:32', amount: 42720 },
        { date: '2026-12-25', tail: '2056', description: '他行汇入 16:28:28', amount: 35640 },
      ]);
      expect(result.reviewCount).toBe(0);
      expect(result.checks).toEqual(expect.arrayContaining(['statement_calendar', 'receipt_tail']));
    }
    const mixed = await read(text.replace('205616:28', '123416:28'));
    expect(mixed.page.transactions.map(t => t.tail)).toEqual(['2056','1234']);
    const cropped = await read(text.replace('工银借记卡205610:14:32', ''));
    expect(cropped.page.fields.tail).toBeUndefined();
    expect(cropped.page.transactions[0].tail).toBeUndefined();
    for (const uncertain of [text.replace('周二', '周日'), text.replace('周二', ''), text.replace('12月', '11月')]) {
      expect((await read(uncertain)).page.transactions[0]).toMatchObject({ date: '', dayHint: '29', review: expect.any(String) });
    }
    vi.setSystemTime(new Date('2026-12-28T08:00:00+08:00'));
    expect((await read(text)).page.transactions.map(t => t.date)).toEqual(['','2026-12-25']);
  } finally { vi.useRealTimers(); }
});
