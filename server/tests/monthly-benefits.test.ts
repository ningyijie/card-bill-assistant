import { parseDocument } from 'htmlparser2';
import { beforeEach, expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';

const db = vi.hoisted(() => ({
  appSetting: { findMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
  card: { findFirst: vi.fn(), findMany: vi.fn() }, bill: { findFirst: vi.fn() },
  returnPlan: { findMany: vi.fn() },
  cardOfferSaving: { findMany: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
  billTransaction: { findMany: vi.fn() }, rewardOffer: { findUnique: vi.fn() }, $executeRaw: vi.fn(),
}));
const service = vi.hoisted(() => ({ offerCatalog: vi.fn(), rewardCards: vi.fn() }));
const loadMonthlySpendTracks = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/prisma', () => ({ prisma: db }));
vi.mock('../src/modules/offers/service', () => service);
vi.mock('../src/modules/bills/card-spend-service', () => ({ loadMonthlySpendTracks }));

import { cardProductSources, findCardProduct, parseCardProductPage } from '../src/modules/offers/card-product-sources';
import { benefitOrderSchema } from '../src/modules/offers/benefit-order';
import { collectMonthlyBenefitReminder, loadMonthlyBenefits, monthlyCashbackEstimate,
  saveMonthlyBenefitSaving, setClaimReminder } from '../src/modules/offers/monthly-benefits';

const source = cardProductSources.find(({ key }) => key === 'card-czb-tourism')!;
const offers = parseCardProductPage(source, parseDocument(`<h2>诗画浙江文旅联名信用卡（白金）</h2>
  <p>新客户享价值199元文旅惠民卡。微信、支付宝渠道消费返1%立减金，每月累计上限为100元，办理分期达标当月累计上限为200元；每月享20元县域金融活动商户立减权益。</p>`));
const cashback = offers[0].rule;
const card = { id: 12, bankName: '浙商银行', nickname: '文旅卡', displayLast4: '1234', profile: { product: cashback.product } };
const day = '2026-12-27';

beforeEach(() => {
  vi.resetAllMocks();
  db.appSetting.findMany.mockResolvedValue([]);
  service.offerCatalog.mockResolvedValue({ cards: [card], offers: offers.map((item, id) => ({ ...item, id: id + 1,
    sourceKey: item.key, applicableCardIds: [12], records: [] })) });
  service.rewardCards.mockResolvedValue([card]);
  loadMonthlySpendTracks.mockResolvedValue([{ cardId: card.id, tracks: [{ rule: { id: 'tourism',
    basis: 'calendar_month', metric: 'count', count: 10, cashback: { rate: 1, cap: 100 } },
    periods: [{ label: '2026-12', startsOn: '2026-12-01', endsOn: '2026-12-31', estimatedCount: 8, remaining: 2 }] }] }]);
  db.cardOfferSaving.findMany.mockResolvedValue([{ offerId: 2, cardId: 12, offer: { title: '县域商户立减' }, card, amount: 20 }]);
  db.billTransaction.findMany.mockResolvedValue([{ cardId: 12, amount: 5000, description: '财付通-商户', transactionDate: fromYmd(day) }]);
});

it('月度实省只取回款中的支付优惠，历史应回差额不计入，删除后随查询移除', async () => {
  db.appSetting.findMany.mockResolvedValue([{ key: 'nas.returns.payment.v1.plan.61', value: JSON.stringify({
    gross: 1078800, discountLabel: '测试立减金', basis: 'gross',
  }) }]);
  db.card.findMany.mockResolvedValue([card]);
  db.returnPlan.findMany.mockResolvedValueOnce([{ id: 61, date: day, amount: 1078477, source: '浙商银行（1234）', description: '商户' },
    { id: 62, date: day, amount: 20, expected: 30, source: '浙商银行（1234）', description: '旧记录' }]).mockResolvedValueOnce([]);
  const result = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(result.cardSavings[0]).toMatchObject({ cardId: 12, discount: 3.23, manual: 20, total: 23.23 });
  expect((await loadMonthlyBenefits('2026-12', fromYmd(day))).total).toBe(20);
});

it('从文旅卡官网分别收录立减金、县域权益和一次性新客礼', () => {
  expect(offers.map(({ rule }) => ({ cycle: rule.cycle, value: rule.faceValue, type: rule.discount.type }))).toEqual([
    { cycle: 'month', value: undefined, type: 'cashback' },
    { cycle: 'month', value: 20, type: 'service' },
    { cycle: 'once', value: 199, type: 'service' },
  ]);
});

it('只按可识别渠道计算1%，扣减退款并限制在标准月上限内', () => {
  const retail = [
    { amount: 5000, description: '财付通-商户', day },
    { amount: 600, description: '支付宝（商户）', day },
    { amount: -100, description: '支付宝（商户）退款', day },
    { amount: 9000, description: '渠道未知', day },
    { amount: 100, description: '财付通还款', day },
  ];
  expect(monthlyCashbackEstimate(cashback, retail)).toMatchObject({ spend: 5500, earned: 55, cap: 100, headroom: 45 });
  expect(monthlyCashbackEstimate(cashback, [{ amount: 15_000, description: '支付宝-商户', day }]))
    .toMatchObject({ earned: 100, headroom: 0 });
  expect(monthlyCashbackEstimate(cashback, [retail[3]])).toBeNull();
});

it('渠道负数按原符号累加，保留部分退款，不把其他入账当作退款', () => {
  const entries = [
    { amount: 4, description: '财付通-充电桩', day },
    { amount: -2.50, description: '财付通-充电桩', day },
    { amount: 120, description: '支付宝（便利店）', day },
    { amount: -10, description: '支付宝（便利店）', day },
    { amount: -50, description: '微信支付-信用卡还款', day },
    { amount: -6, description: '微信支付-刷卡金', day },
    { amount: -2, description: '财付通-立减金', day },
    { amount: -3, description: '支付宝-现金返还', day },
    { amount: -40, description: '支付宝-转账', day },
  ];
  expect(monthlyCashbackEstimate(cashback, entries)).toMatchObject({ spend: 111.50, earned: 1.12 });
});

it('使用卡片已有的自然月门槛，实省统计仅累计已经记录的金额', async () => {
  const summary = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(summary.total).toBe(20);
  expect(summary.rows).toHaveLength(2);
  expect(summary.rows[0]).toMatchObject({ offerId: 1, recommend: false, cashback: { earned: 50 },
    progress: { goal: 10, estimate: 8, bank: null } });
  const estimate = db.billTransaction.findMany.mock.calls.find(([query]) => query.where.transactionDate?.lt?.getTime() === fromYmd('2026-12-28').getTime())?.[0];
  expect(estimate?.where.transactionDate).toEqual({
    gte: fromYmd('2026-12-01'), lt: fromYmd('2026-12-28'),
  });
  expect(await collectMonthlyBenefitReminder(fromYmd(day))).toEqual([]);
  const [reminder] = await collectMonthlyBenefitReminder(fromYmd('2026-12-28'));
  expect(reminder).toMatchObject({ fireDate: fromYmd('2026-12-31'), channelType: 'bark' });
  expect(summary.spendGoals).toMatchObject([{ ruleId: 'tourism', remaining: 2, priority: true }]);
  expect(summary.rows[0].spendPriority).toBe(true);
  expect(reminder.body).not.toContain('距离门槛还差'); // 独立的达标提醒负责推送差额
  expect(reminder.body).toContain('估算已累计 ¥50.00');
  expect(reminder.body).toContain('本月已记录实省 ¥20.00');
});

function transactions(rows: [number, string, string?][]) {
  db.billTransaction.findMany.mockImplementation(async ({ where }) => where.cardId
    ? rows.map(([amount, description, currency = 'CNY']) => ({
      cardId: 12, amount, description, currency, transactionDate: fromYmd(day),
    })) : []);
}

it('文旅卡把笔数和渠道消费分开，银行核对笔数优先，跨年按下月10号领', async () => {
  loadMonthlySpendTracks.mockResolvedValue([{ cardId: 12, tracks: [{
    rule: { id: 'count', metric: 'count', count: 10, basis: 'calendar_month' },
    periods: [{ label: '2026-12', startsOn: '2026-12-01', endsOn: '2026-12-31', bankCount: 9, estimatedCount: 10, remaining: 1 }],
  }] }]);
  transactions([[600, '财付通-超市'], [-27.21, '退款-微信支付'], [5000, '云闪付'], [9000, '线下消费'], [10, '支付宝', 'USD']]);
  const summary = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(summary.spendGoals).toHaveLength(1);
  expect(summary.rows[0]).toMatchObject({ linkedGoalId: 'count', recommend: false, progress: { bank: 9, estimate: 10 },
    cashback: { spend: 572.79, earned: 5.73, headroom: 94.27 },
    reward: { kind: 'tourism', availableOn: '2027-01-10', spend: 572.79, spendRemaining: 9427.21 } });
  expect(summary.rows[1].reward).toBeNull();
  expect(await collectMonthlyBenefitReminder(fromYmd('2027-01-10'))).toEqual([]);
  expect(summary.total).toBe(20);
});

it('未建规则也展示十笔，返现封顶和笔数达标相互独立，不把无流水当作零消费', async () => {
  loadMonthlySpendTracks.mockResolvedValue([]);
  transactions([[12000, '支付宝-消费'], [888, '超市'], [25, '财付通-分期手续费']]);
  const summary = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(summary.rows.find((row) => row.reward)).toMatchObject({ cashback: { earned: 100 }, reward: { spendRemaining: 0 }, recommend: false });
  expect(summary.spendGoals).toMatchObject([{ automatic: true, goal: 10, remaining: 8, estimate: 2 }]);
  expect(benefitOrderSchema.safeParse({ order: ['g' + summary.spendGoals[0].ruleId + ':12'] }).success).toBe(true);
  transactions([]);
  const empty = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(empty.spendGoals[0].estimate).toBeNull();
  expect(empty.rows[0].reward).toMatchObject({ spend: null, spendRemaining: null });
});

it('同卡多个十笔目标时优先关联返现规则，消费差额不受立减金四舍五入影响', async () => {
  loadMonthlySpendTracks.mockResolvedValue([{ cardId: 12, tracks: ['other', 'tourism'].map((id) => ({
    rule: { id, metric: 'count', count: 10, basis: 'calendar_month',
      cashback: id === 'tourism' ? { rate: 1, cap: 100 } : undefined },
    periods: [{ label: '2026-12', startsOn: '2026-12-01', endsOn: '2026-12-31', estimatedCount: 10, remaining: 0 }],
  })) }]);
  transactions([[9999.99, '支付宝-商场']]);
  const result = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(result.spendGoals).toHaveLength(2);
  expect(result.rows[0]).toMatchObject({ linkedGoalId: 'tourism', reward: { spendRemaining: 0.01 } });
});

function upCatalog(product: string) {
  expect(findCardProduct('华夏银行', product)?.id).toBe('hxb-up');
  const source = cardProductSources.find(({ key }) => key === 'card-hxb-up')!;
  const [up] = parseCardProductPage(source, parseDocument('<p>华夏UP信用卡每个自然月任意交易满10笔，次月可使用UP成长金</p>'));
  const upCard = { ...card, nickname: 'UP卡', bankName: '华夏银行', profile: { product, upGold: 50 } };
  service.offerCatalog.mockResolvedValue({ cards: [upCard], offers: [
    { ...up, id: 20, sourceKey: up.key, applicableCardIds: [12], records: [] },
  ] });
  db.cardOfferSaving.findMany.mockResolvedValue([]);
  loadMonthlySpendTracks.mockResolvedValue([]);
}

it('文旅卡只在次月10号按上月交易提醒领取，开关按卡片生效', async () => {
  loadMonthlySpendTracks.mockResolvedValue([]);
  transactions(Array.from({ length: 10 }, () => [1500, '微信支付']));
  const claimDay = fromYmd('2027-01-10');
  expect(await collectMonthlyBenefitReminder(fromYmd('2027-01-02'))).toEqual([]);
  expect(await collectMonthlyBenefitReminder(claimDay)).toMatchObject([{ type: 'reward_claim_tourism',
    channelType: 'bark', refId: 12, fireDate: claimDay, body: expect.stringContaining('预计立减金 ¥100.00') }]);
  expect(db.billTransaction.findMany.mock.calls.some(([{ where }]) =>
    where.transactionDate?.gte?.getTime() === fromYmd('2026-12-01').getTime()
    && where.transactionDate.lt.getTime() === fromYmd('2027-01-01').getTime())).toBe(true);
  db.card.findFirst.mockResolvedValue({ id: 12 });
  await setClaimReminder(12, false);
  const { key } = db.appSetting.upsert.mock.calls[0][0].create;
  db.appSetting.findMany.mockResolvedValue([{ key }]);
  expect(await collectMonthlyBenefitReminder(claimDay)).toEqual([]);
  await setClaimReminder(12, true);
  expect(db.appSetting.deleteMany).toHaveBeenCalledWith({ where: { key } });
});

it('上个月的已领取、已使用和零剩余不阻断新一轮，本月已领则跳过', async () => {
  upCatalog('华夏 UP 白金卡');
  const catalog = await service.offerCatalog();
  const claimDay = fromYmd('2027-01-02');
  transactions(Array.from({ length: 10 }, () => [100, '微信支付']));
  const record = { cardId: 12, updatedAt: fromYmd('2026-12-02'), state: { status: 'used', remaining: 0 } };
  catalog.offers[0].records = [record];
  expect(await collectMonthlyBenefitReminder(claimDay)).toHaveLength(1);
  record.updatedAt = claimDay;
  expect(await collectMonthlyBenefitReminder(claimDay)).toEqual([]);
  record.state = { status: 'claimed', remaining: 1 };
  expect(await collectMonthlyBenefitReminder(claimDay)).toEqual([]);
});

it('UP 卡次月2日才提醒，未收齐明细只提示核对，不臆测金额，已知不足10笔不推', async () => {
  upCatalog('华夏 UP 白金卡');
  const claimDay = fromYmd('2027-01-02');
  transactions(Array.from({ length: 10 }, () => [100, '支付宝']));
  expect(await collectMonthlyBenefitReminder(claimDay)).toMatchObject([{ type: 'reward_claim_up', refId: 12,
    channelType: 'bark', fireDate: claimDay, body: expect.stringContaining('白金卡 10.00 UP 金') }]);
  expect(await collectMonthlyBenefitReminder(fromYmd('2027-01-10'))).toEqual([]);
  transactions([[100, '支付宝']]);
  const [event] = await collectMonthlyBenefitReminder(claimDay);
  expect(event.title).toContain('资格待核对');
  expect(event.body).not.toContain('预计累计');
  db.bill.findFirst.mockResolvedValue({ id: 19 });
  expect(await collectMonthlyBenefitReminder(claimDay)).toEqual([]);
});

it('UP 卡任意消费计笔，指定渠道逐笔截位、撤销扣回，累计数不含历史余额或实省', async () => {
  upCatalog('华夏 UP 白金卡');
  transactions([[100.99, '支付宝-超市'], [100.99, '财付通-商户'], [100.99, '云闪付'], [-20, '支付宝退款'],
    [1200, '其他支付'], [800, '微信支付-还款'], [300, '取现'], [12, '微信支付', 'USD']]);
  const summary = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(summary.total).toBe(0);
  expect(summary.spendGoals).toMatchObject([{ goal: 10, remaining: 5, estimate: 5 }]);
  expect(summary.rows[0]).toMatchObject({ cashback: null, reward: { kind: 'up', availableOn: '2027-01-02', spend: 282.97,
    tiers: [{ tier: '白金卡', rate: 1, earned: 2.8, cap: 200, redeemCap: 100, spendRemaining: 19720 }] } });
});

it('UP 卡未填等级展示两档，金卡封顶后不再累计，不错配优享白', async () => {
  expect(findCardProduct('华夏银行', '优享白')?.id).not.toBe('hxb-up');
  upCatalog('华夏UP信用卡');
  transactions([[101.99, '微信支付']]);
  const summary = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(summary.rows[0].reward).toMatchObject({ tiers: [
    { tier: '金卡', earned: 0.5, spendRemaining: 19900 }, { tier: '白金卡', earned: 1.01, spendRemaining: 19899 },
  ] });
  upCatalog('华夏 UP 金卡');
  transactions(Array.from({ length: 10 }, () => [2200, '微信支付']));
  const capped = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(capped.spendGoals[0].remaining).toBe(0);
  expect(capped.rows[0].reward).toMatchObject({ tiers: [{ tier: '金卡', rate: 0.5, earned: 100, redeemCap: 50, spendRemaining: 0 }] });
});

it('优先用和月末提醒排除已用、次数耗尽、过期和资格不足的权益', async () => {
  const states = [{ status: 'tracked' }, { status: 'used' }, { remaining: 0 },
    { voucherEndsOn: '2026-12-26' }, { eligible: false }];
  service.offerCatalog.mockResolvedValue({ cards: [card], offers: states.map((state, id) => ({
    ...offers[0], id: id + 1, sourceKey: offers[0].key, applicableCardIds: [12], records: [{ cardId: 12, state }],
  })) });
  loadMonthlySpendTracks.mockResolvedValue([{ cardId: card.id, tracks: [{ rule: { id: 'tourism',
    basis: 'calendar_month', metric: 'count', count: 10, cashback: { rate: 1, cap: 100 } },
    periods: [{ label: '2026-12', startsOn: '2026-12-01', endsOn: '2026-12-31', estimatedCount: 10, remaining: 0 }] }] }]);
  const summary = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(summary.rows).toHaveLength(5);
  expect(summary.rows.filter((row) => row.recommend).map((row) => row.offerId)).toEqual([1]);
  expect(summary.rows.filter((row) => row.reminder).map((row) => row.offerId)).toEqual([1]);
});

it('同月同卡同优惠更新累计金额，其他卡不可写入', async () => {
  db.rewardOffer.findUnique.mockResolvedValue({ review: 'ready', rule: cashback });
  await expect(saveMonthlyBenefitSaving(1, 99, '2026-12', 50)).rejects.toThrow('请选择这项优惠的适用卡片');
  expect(db.$executeRaw).not.toHaveBeenCalled();
  await saveMonthlyBenefitSaving(1, 12, '2026-12', 50);
  expect(db.$executeRaw).toHaveBeenCalledWith(expect.anything(), 1, 12, '2026-12', 50, null, 50, false, null);
});

it('逐卡合计返现、刷卡金和独立优惠，保留待核对记录且不合并不同币种', async () => {
  const bill = { cardId: 12, bankName: card.bankName, cardLast4: card.displayLast4, card,
    currency: 'CNY', transactionDate: fromYmd(day), screenshot: false };
  db.billTransaction.findMany.mockImplementation(async ({ where }) => where.cardId ? [] : [
    { ...bill, description: '天天返现', amount: -0.3 },
    { ...bill, description: '11月-30元刷卡金', amount: -30 },
    { ...bill, description: '11月-30元刷卡...', amount: -30, screenshot: true },
    { ...bill, description: '天天返现冲正', amount: 0.1 },
    { ...bill, description: '年费返现', amount: -20 },
    { ...bill, description: '超市退款', amount: -10 },
    { ...bill, description: '现金返还', amount: -3, currency: 'USD' },
  ]);
  const record = { cardId: 12, card };
  db.cardOfferSaving.findMany.mockResolvedValue([
    { ...record, offerId: 1, amount: 30, offer: { title: '11月-30元刷卡金' }, billRewardKeys: null },
    { ...record, offerId: 2, amount: 8, offer: { title: '商户券' }, billRewardKeys: [] },
    { ...record, offerId: 3, amount: 10, offer: { title: '旧优惠' }, billRewardKeys: null },
  ]);
  const summary = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(summary.cardSavings).toMatchObject([
    { cardId: 12, currency: 'CNY', total: 38.2, cashback: 0.2, cardCredit: 30, manual: 8, pending: 10 },
    { cardId: 12, currency: 'USD', total: 3, cashback: 3, cardCredit: 0, manual: 0, pending: 0 },
  ]);
  expect(summary.total).toBe(38.2);
  const [reminder] = await collectMonthlyBenefitReminder(fromYmd('2026-12-28'));
  expect(reminder.body).toContain('本月已记录实省 ¥38.20');
  expect(reminder.body).toContain('USD 返现 3.00');
  const [cny, usd] = summary.cardSavings;
  expect(summary.billRewardEntries).toMatchObject([
    { cardKey: cny.key, kind: 'cashback', amount: 0.3 },
    { cardKey: cny.key, kind: 'card_credit', amount: 30 },
    { cardKey: cny.key, kind: 'cashback', amount: -0.1 },
    { cardKey: usd.key, kind: 'cashback', amount: 3, currency: 'USD' },
  ]);
  db.cardOfferSaving.findUnique.mockResolvedValue({ offerId: 1 });
  for (const row of summary.billRewardEntries.slice(2)) {
    await expect(saveMonthlyBenefitSaving(1, 12, '2026-12', 30, [row.key])).rejects.toThrow('账单入账记录已变化');
  }
  expect(summary.savings).toMatchObject([
    { countedAmount: 0, matchedAmount: 30, pendingAmount: 0 },
    { countedAmount: 8, matchedAmount: 0, pendingAmount: 0 },
    { countedAmount: 0, matchedAmount: 0, pendingAmount: 10 },
  ]);
});

it('可核对下月入账的部分金额，换成邮件账单后沿用关联并拒绝其他卡的入账', async () => {
  const bill = { cardId: 12, bankName: card.bankName, cardLast4: card.displayLast4, card, currency: 'CNY',
    transactionDate: fromYmd('2027-01-02'), screenshot: true, description: '11月-30元刷卡...', amount: -30 };
  db.billTransaction.findMany.mockImplementation(async ({ where }) => where.AND ? [bill] : []);
  const entry = (await loadMonthlyBenefits('2026-12', fromYmd(day))).billRewardEntries[0];
  expect(entry).toMatchObject({ amount: 30, date: '2027-01-02' });
  db.rewardOffer.findUnique.mockResolvedValue({ review: 'ready', rule: cashback });
  await saveMonthlyBenefitSaving(1, 12, '2026-12', 35, [entry.key]);
  expect(db.$executeRaw).toHaveBeenLastCalledWith(expect.anything(), 1, 12, '2026-12', 35,
    JSON.stringify([entry.key]), 35, true, JSON.stringify([entry.key]));

  db.cardOfferSaving.findMany.mockResolvedValue([{ offerId: 1, cardId: 12, card, amount: 35,
    offer: { title: '旧优惠' }, billRewardKeys: [entry.key] }]);
  bill.screenshot = false;
  bill.description = '11月-30元刷卡金';
  const summary = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(summary.cardSavings).toMatchObject([{ cardId: 12, total: 5, manual: 5, pending: 0 }]);
  expect(summary.savings).toMatchObject([{ countedAmount: 5, matchedAmount: 30 }]);

  bill.cardId = 13;
  await expect(saveMonthlyBenefitSaving(1, 12, '2026-12', 35, [entry.key])).rejects.toThrow('账单入账记录已变化');
  const missing = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(missing.savings).toMatchObject([{ countedAmount: 0, pendingAmount: 35 }]);
});

it('不依赖优惠库，优先列出临近截止的账单月和自然月，缺明细与已满足年费条件不催消费', async () => {
  const second = { ...card, id: 15, nickname: '另一张卡' };
  service.offerCatalog.mockResolvedValue({ cards: [card, second], offers: [] });
  const base = { basis: 'calendar_month', name: '消费条件', currency: 'CNY', amount: 5000, consecutive: 2 };
  const december = { label: '2026-12', startsOn: '2026-12-01', endsOn: '2026-12-31',
    estimatedAmount: 4500, bankAmount: null, remaining: 500 };
  const fee = 'f'.repeat(24);
  loadMonthlySpendTracks.mockResolvedValue([
    { cardId: card.id, policy: { waiver: 'spend', annualFeeSpendRuleId: fee }, tracks: [
      { rule: { ...base, id: fee }, periods: [december], estimatedStreak: 2, bankStreak: 0, billEstimateStreak: 2 },
      { rule: { ...base, id: 'calendar' }, periods: [december] },
      { rule: { ...base, id: 'unknown' }, periods: [{ ...december, remaining: null, estimatedAmount: null }] },
    ] },
    { cardId: second.id, tracks: [{ rule: { ...base, basis: 'statement_month', id: 'statement' },
      periods: [{ ...december, startsOn: '2026-11-30', endsOn: '2026-12-29', bankAmount: 4800, remaining: 200 }] }] },
  ]);
  const { rows, spendGoals } = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(rows).toEqual([]);
  expect(spendGoals).toMatchObject([
    { card: { id: 15 }, priority: true, remaining: 200, bank: 4800, endsOn: '2026-12-29' },
    { card: { id: 12 }, priority: true, ruleId: 'calendar', remaining: 500 },
    { priority: false, remaining: null },
    { priority: false, annualStatus: '连续消费估算已达标' },
  ]);
});

it('文旅卡历史截图能核对漏录、近似重叠和部分退款，排除可疑项后按净额封顶', async () => {
  const entry = (id: number, amount: number, description: string, screenshotExcluded = false) => ({
    id, amount, description, cardId: 12, transactionDate: fromYmd(day), screenshot: true, currency: 'CNY', screenshotExcluded,
  });
  const rows = [entry(1, 4, '财付通-示例商户充电桩'), entry(2, -2.5, '财付通-示例商户充电桩'),
    entry(3, 4, '财付通-示例商户充电桌'), entry(4, -2.5, '财付通-示例商户充电核'),
    entry(5, 9896, '财付通-其他消费'), entry(6, -100, '银联信用卡还款')];
  db.billTransaction.findMany.mockResolvedValue(rows);
  const before = (await loadMonthlyBenefits('2026-12', fromYmd(day))).rows[0];
  expect(before.reward).toMatchObject({ spend: 9899, spendRemaining: 101 });
  expect(before.review?.suspects.sort()).toEqual([1, 2, 3, 4]);
  rows[2].screenshotExcluded = rows[3].screenshotExcluded = true;
  rows.push(entry(7, 9900, '支付宝-测试商户'));
  const after = (await loadMonthlyBenefits('2026-12', fromYmd(day))).rows[0];
  expect(after.review).toMatchObject({ purchases: 19800, refunds: 2.5, suspects: [] });
  expect(after.review?.rows.filter(r => r.counted)).toHaveLength(4);
  expect(after.reward).toMatchObject({ spend: 19797.5, spendRemaining: 0 });
  expect(after.cashback?.earned).toBe(100);
});
