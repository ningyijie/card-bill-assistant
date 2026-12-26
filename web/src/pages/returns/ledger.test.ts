import { expect, it } from 'vitest';
import { balances, blank, entryInput, groupPurchases, paymentStats, preview, readDrafts, totals, type Editor, type Ledger } from './ledger';

it('已结损的垫资保留实收，不再列入待收、逾期或到账推荐', () => {
  const data: Ledger = { today:'2026-12-25', receipts:[], plans:[{id:1,date:'2026-12-01',due:'2026-12-19',source:'储蓄卡',
    amount:9000,expected:10000,destination:'工行',description:'订单',notify:true,closed:'2026-12-24'}] };
  const row = {...blank(data.today,'工行'),amount:10000,description:'转入'};
  const editor: Editor = {kind:'receipts', draft:row};
  expect(balances(data)[0]).toMatchObject({left:0,overdue:false,received:0,status:'已结损'});
  expect(preview(data,editor,[row],10)[0].candidates).toHaveLength(0);
  delete data.plans[0].closed;
  expect(preview(data,editor,[row],10)[0].candidates).toHaveLength(1);
});

it('支付截图换算为分，按单笔、整批、标题、自动的优先级计算应回', () => {
  const { drafts } = readDrafts({ status: 'ready', pages: [{ index: 1, fields: { tail: '1234' },
    transactions: [{ date: '2026-12-25', amount: 10784.77, description: '门店', gross: 10788, discountLabel: '支付红包' }] }] },
    'plans', ['测试银行（1234）'], '');
  const ledger: Ledger = { today: '2026-12-25', receipts: [], plans: [] };
  const editor: Editor = { kind: 'plans', draft: drafts[0] };
  const first = preview(ledger, editor, drafts, 10)[0];
  expect(entryInput('plans', first.value)).toMatchObject({ amount: 1078477, expected: 1078800, gross: 1078800, basis: 'gross',
    discountLabel: '支付红包', source: '测试银行（1234）' });
  ledger.rules = [{ id: 1, keyword: '门店', days: 5, billFrom: null, destination: '', basis: 'paid' }];
  expect(preview(ledger, editor, drafts, 10)[0].value.expected).toBe(1078477);
  expect(preview(ledger, editor, drafts, 10, undefined, { basis: 'custom', customExpected: 777 })[0].value.expected).toBe(777);
  expect(preview(ledger, editor, [{ ...drafts[0], basis: 'paid' }], 10, undefined, { basis: 'gross' })[0].value.expected).toBe(1078477);
  expect(preview(ledger, editor, [{ ...drafts[0], gross: 1 }], 10)[0].error).toContain('原价');
});

it('按应回匹配，跨月收齐后确认收益，历史差额与负收益不计入红包', () => {
  const promo = { ...plan, amount: 1078477, gross: 1078800, expected: 1078800, due: '2027-01-02' };
  const ledger: Ledger = { today: '2027-01-03', plans: [promo], receipts: [] };
  const draft = { ...blank('2027-01-02', promo.destination), description: '到账', amount: promo.expected };
  expect(preview(ledger, { kind: 'receipts', draft }, [draft], 10)[0].value.planIds).toEqual([1]);
  ledger.receipts = [{ ...draft, id: 3, amount: 100, allocations: [{ planId: 1, amount: 100 }] }];
  expect(paymentStats(balances(ledger))).toMatchObject({ estimated: 323, realized: 0, discount: 323 });
  ledger.receipts.push({ ...draft, id: 4, amount: promo.expected - 100, allocations: [{ planId: 1, amount: promo.expected - 100 }] });
  expect(paymentStats(balances(ledger)).months).toEqual([['2026-12', { estimated: 323, realized: 323, discount: 323 }]]);
  ledger.plans.push({ ...plan, id: 9 });
  expect(paymentStats(balances(ledger))).toMatchObject({ estimated: -677, realized: 323, discount: 323 });
});

it('本批天数或指定日期优先于标题，按字段保留单图和单笔例外，允许明确清空卡和当天回款', () => {
  const draft = { ...blank('2026-12-09', '筛选卡'), description: '礼品券', amount: 100 };
  const edit: Editor = { kind: 'plans', draft };
  const ledger = { ...data, rules: [{ id: 1, keyword: '礼品券', days: 7, destination: '规则卡', billFrom: null }] };
  const shared = { destination: '单图卡' };
  const drafts = [draft, { ...draft, shared }, { ...draft, shared, destinationEdited: true, destination: '', due: '2026-12-30' },
    { ...draft, shared: { due: '2026-12-24' } }];
  const batch = { days: 0, destination: '整批卡' };
  const fixed = { ...batch, due: '2027-01-03' };
  expect(preview(ledger, edit, drafts, 10, fixed).map(r => [r.value.destination, r.value.due])).toEqual([
    ['整批卡', fixed.due], ['单图卡', fixed.due], ['', '2026-12-30'], ['整批卡', '2026-12-24'],
  ]);
  expect(preview(ledger, edit, [draft], 10, { ...batch, destination: '' })[0].value).toMatchObject({ due: draft.date, destination: '' });
  expect(preview(ledger, edit, [draft], 10, { ...fixed, due: '2026-12-08' })[0].error).toContain('日期');
  expect(preview(ledger, { ...edit, id: 8 }, [draft], 10, fixed)[0].value).toMatchObject({ destination: '筛选卡', due: '2026-12-16' });
  expect(preview(ledger, { ...edit, kind: 'receipts' }, [draft], 10, fixed)[0].value.destination).toBe('筛选卡');
});

it('按本批生效后的收款卡判重，切换收款卡可重新判定', () => {
  const draft = { ...blank(plan.date), description: plan.description, amount: plan.amount };
  const edit: Editor = { kind: 'plans', draft };
  expect(preview(data, edit, [draft], 10, { days: 2, destination: plan.destination })[0].duplicate).toBe(true);
  expect(preview(data, edit, [draft], 10, { days: 2, destination: '另一张卡' })[0].duplicate).toBe(false);
});

it('上传前选择的卡和回款日可用于单笔和多笔截图，恢复自动后重新匹配标题规则', () => {
  const draft = { ...blank('2026-12-10', '预选卡'), due: '2026-12-28', destinationEdited: true };
  const ledger = { ...data, rules: [{ id: 1, keyword: '示例', days: 4, destination: '规则卡', billFrom: null }] };
  const rows = groupPurchases([1, 1, 2].map((screenshot, i) => ({
    ...blank('2026-12-09'), description: '示例' + i, amount: 200, screenshot,
  })), 2, draft);
  const show = () => preview(ledger, { kind: 'plans', draft }, rows, 10).map(r => [r.value.destination, r.value.due]);
  expect(rows.map(r => r.screenshot)).toEqual([3, 3, 4]);
  expect(show()).toEqual(Array(3).fill(['预选卡', '2026-12-28']));
  for (const row of rows) if (row.shared) row.shared = {};
  expect(show()).toEqual([['规则卡', '2026-12-13'], ['规则卡', '2026-12-13'], ['预选卡', '2026-12-28']]);
});

it('一张截图多条交易按标题分别套用天数和收款卡，保留单笔手改，回款流水不套用', () => {
  const rules = [
    { id: 1, keyword: '星辰', days: 5, destination: '收款卡甲', billFrom: null },
    { id: 2, keyword: '星辰 App', days: 15, destination: '收款卡乙', billFrom: null },
  ];
  const draft = { ...blank('2026-12-10'), amount: 300, description: '星辰消费' };
  const rows = preview({ ...data, rules }, { kind: 'plans', draft }, [
    draft, { ...draft, description: '支付 星辰ＡＰＰ' }, { ...draft, description: '其他商户' },
    { ...draft, due: '2026-12-11', destination: '自定义卡' },
  ], 10);
  expect(rows.map(r => r.value.due)).toEqual(['2026-12-15', '2026-12-25', '2026-12-20', '2026-12-11']);
  expect(rows.map(r => r.value.destination)).toEqual(['收款卡甲', '收款卡乙', '', '自定义卡']);
  expect(preview({ ...data, rules }, editor, [draft], 10)[0].value.destination).toBe('');
});

const plan = { ...blank('2026-12-01', '工行1234'), id: 1, amount: 50000, expected: 49000, description: '甲', due: '2026-12-10' };
const data: Ledger = { today: '2026-12-15', plans: [plan, { ...plan, id: 2, destination: '建行' }],
  receipts: [{ id: 1, date: '2026-12-12', amount: 20000, destination: plan.destination, description: '首笔', allocations: [{ planId: 1, amount: 20000 }] }] };
const row = { ...blank('2026-12-15', '工行 1234'), description: '尾款', amount: 29000 };
const editor: Editor = { kind: 'receipts', draft: row };

it('统计区分消费、应回、部分到账、今日到期和逾期', () => {
  const rows = balances(data);
  expect(rows[0].status).toBe('逾期 5 天');
  expect(totals(rows)).toEqual({ spent: 100000, expected: 98000, left: 78000, received: 20000, overdue: 78000, due: 0 });
  expect(totals(balances({ ...data, today: plan.due })).due).toBe(78000);
});
it('仅自动建议唯一同卡同额，批内不重复占用，编辑时释放自己', () => {
  const rows = preview(data, editor, [row, row], 7);
  expect(rows[0].value.planIds).toEqual([1]);
  expect(rows[1].duplicate).toBe(true);
  expect(preview(data, editor, [row, { ...row, description: '另一笔' }], 7).every(r => !r.auto)).toBe(true);
  expect(preview(data, { ...editor, id: 1 }, [{ ...row, amount: 49000 }], 7)[0].auto).toBe(true);
  expect(preview({ ...data, plans: [...data.plans, { ...plan, id: 3, expected: 29000 }] }, editor, [row], 7)[0].auto).toBe(false);
  expect(preview(data, editor, [{ ...row, date: '2026-11-30' }], 7)[0].auto).toBe(false);
});
it('按天跨年推算，支持手动覆盖', () => {
  const draft = { ...row, date: '2026-12-30' };
  const rows = preview(data, { kind: 'plans', draft }, [draft, { ...draft, due: '2027-01-12', expected: 5000 }], 7);
  expect(rows[0].value).toMatchObject({ due: '2027-01-06', expected: row.amount });
  expect(rows[1].value).toMatchObject({ due: '2027-01-12', expected: 5000 });
});
it('截图卡尾优先，未知日期保留待核对，不拿今天代填', () => {
  const result = readDrafts({ status: 'ready', pages: [{ index: 1, fields: { tail: '1234' },
    transactions: [{ date: '12-10', description: '截图', amount: 0.29 }] }] }, 'receipts', ['工行1234'], '另一张卡');
  expect(result.drafts[0]).toMatchObject({ date: '', destination: '工行1234', amount: 29 });
});

it('订单尾号不作为消费卡，按标题规则计算回款日并保留识别核对提示', () => {
  const result = readDrafts({ status: 'ready', pages: [
    { index: 1, fields: {}, warning: '请核对实际付款日期', transactions: [
      { date: '2026-12-10', description: '训练包 · 订单尾号001234', amount: 20 },
      { date: '2026-12-10', description: '训练包 · 订单尾号005678', amount: 20 },
    ] },
    { index: 2, fields: {}, warning: '未识别到有明确实付款的已完成订单', transactions: [] },
  ] }, 'plans', ['银行1234'], '');
  const rules = [{ id: 1, keyword: '训练包', days: 7, destination: '收款卡', billFrom: null }];
  const rows = preview({ ...data, rules }, { kind: 'plans', draft: blank(data.today) }, result.drafts, 10);
  expect(rows).toHaveLength(2);
  for (const current of rows) expect(current).toMatchObject({ duplicate: false, error: '',
    value: { source: '', destination: '收款卡', amount: 2000, expected: 2000, due: '2026-12-17' } });
  expect(result.warnings).toEqual(['第 1 张 · 请核对实际付款日期', '第 2 张 · 未识别到有明确实付款的已完成订单']);
});

it('手动清空规则收款卡后可保存，编辑旧记录也保留空卡', () => {
  const rules = [{ id: 1, keyword: '训练', days: 5, destination: '储蓄卡 1234', billFrom: null }];
  const draft = { ...blank('2026-12-10'), amount: 300, description: '训练课' };
  const create: Editor = { kind: 'plans', draft };
  const [auto] = preview({ ...data, rules }, create, [draft], 10);
  expect(auto.value.destination).toBe('储蓄卡 1234');
  for (const r of [
    preview({ ...data, rules }, create, [{ ...draft, destinationEdited: true }], 10)[0],
    preview({ ...data, rules }, { ...create, id: 3 }, [draft], 10)[0],
  ]) expect(r).toMatchObject({ error: '', value: { destination: '', due: '2026-12-15' } });
});

it('收款卡未指定时必须手选关联，明确指定不同卡的计划不可合并', () => {
  const income = { ...row, destination: '' };
  const [pending] = preview(data, editor, [income], 10);
  expect(pending).toMatchObject({ error: '', auto: false, value: { planIds: [] } });
  expect(pending.candidates).toHaveLength(2);
  expect(preview(data, editor, [{ ...income, planIds: [1] }], 10)[0].error).toBe('');
  expect(preview(data, editor, [{ ...income, planIds: [1, 2], amount: 78000 }], 10)[0].error).toContain('收款卡不同');
  const unknown = { ...data, plans: [{ ...plan, destination: '' }] };
  expect(preview(unknown, editor, [row], 10)[0].auto).toBe(false);
  expect(preview(unknown, editor, [{ ...row, planIds: [1] }], 10)[0].error).toBe('');
});

it('订单指纹区分同日同价同摘要的不同订单，同号改标题仍判重，金额冲突整组核对', () => {
  const one = 'a'.repeat(64);
  const two = 'b'.repeat(64);
  const first = { ...plan, orderKey: one };
  const plus = { ...plan, orderKey: two };
  const changed = { ...first, description: '不同的识别摘要' };
  const diff = { ...first, amount: first.amount + 1 };
  const create: Editor = { kind: 'plans', draft: first };
  const empty = { ...data, plans: [] };
  const prior = { ...data, plans: [first] };
  expect(preview(empty, create, [first, plus, changed], 10).map(r => r.duplicate)).toEqual([false, false, true]);
  expect(preview(prior, create, [changed, plus], 10).map(r => r.duplicate)).toEqual([true, false]);
  expect(preview(prior, create, [diff], 10)[0]).toMatchObject({ conflict: true, duplicate: false });
  expect(preview(empty, create, [diff, first], 10).every(r => r.conflict && r.error)).toBe(true);
  expect(preview(data, create, [first], 10)[0].duplicate).toBe(true);
  expect(preview(prior, create, [plan], 10)[0].duplicate).toBe(true);
});

it('对照原图确认前不自动匹配或预占到账，补日期时不拿今天替代无效日期', () => {
  const review = { ...row, review: '请核对收支方向' };
  expect(preview(data, editor, [review], 10)[0].auto).toBe(false);
  expect(preview(data, editor, [{ ...review, confirmed: true }], 10)[0].auto).toBe(true);
  const result = readDrafts({ status: 'ready', pages: [{ index: 1, fields: {}, transactions: [
    { date: '2026-02-31', description: '候选', amount: 0, position: 7, review: '请核对原图' },
  ] }] }, 'plans', [], '');
  expect(result.drafts[0]).toMatchObject({ date: '', position: 7, review: '请核对原图' });
});
