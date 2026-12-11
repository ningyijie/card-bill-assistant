import { parseDocument } from 'htmlparser2';
import { beforeEach, expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';

const db = vi.hoisted(() => ({
  cardOfferSaving: { findMany: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
  billTransaction: { findMany: vi.fn() }, rewardOffer: { findUnique: vi.fn() }, $executeRaw: vi.fn(),
}));
const service = vi.hoisted(() => ({ offerCatalog: vi.fn(), rewardCards: vi.fn() }));
const loadCardSpendProgress = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/prisma', () => ({ prisma: db }));
vi.mock('../src/modules/offers/service', () => service);
vi.mock('../src/modules/bills/card-spend-service', () => ({ loadCardSpendProgress }));

import { cardProductSources, parseCardProductPage } from '../src/modules/offers/card-product-sources';
import { collectMonthlyBenefitReminder, loadMonthlyBenefits, monthlyCashbackEstimate,
  saveMonthlyBenefitSaving } from '../src/modules/offers/monthly-benefits';

const source = cardProductSources.find(({ key }) => key === 'card-czb-tourism')!;
const offers = parseCardProductPage(source, parseDocument(`<h2>诗画浙江文旅联名信用卡（白金）</h2>
  <p>新客户享价值199元文旅惠民卡。微信、支付宝渠道消费返1%立减金，每月累计上限为100元，办理分期达标当月累计上限为200元；每月享20元县域金融活动商户立减权益。</p>`));
const cashback = offers[0].rule;
const card = { id: 12, bankName: '浙商银行', nickname: '文旅卡', displayLast4: '1234', profile: { product: cashback.product } };
const day = '2026-12-27';

beforeEach(() => {
  vi.resetAllMocks();
  service.offerCatalog.mockResolvedValue({ cards: [card], offers: offers.map((item, id) => ({ ...item, id: id + 1,
    sourceKey: item.key, applicableCardIds: [12], records: [] })) });
  service.rewardCards.mockResolvedValue([card]);
  loadCardSpendProgress.mockResolvedValue({ tracks: [{ rule: { basis: 'calendar_month', metric: 'count', count: 10,
    cashback: { rate: 1, cap: 100 } }, periods: [{ label: '2026-12', estimatedCount: 8 }] }] });
  db.cardOfferSaving.findMany.mockResolvedValue([{ offerId: 2, cardId: 12, offer: { title: '县域商户立减' }, card, amount: 20 }]);
  db.billTransaction.findMany.mockResolvedValue([{ cardId: 12, amount: 5000, description: '财付通-商户', transactionDate: fromYmd(day) }]);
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

it('使用卡片已有的自然月门槛，实省统计仅累计已经记录的金额', async () => {
  const summary = await loadMonthlyBenefits('2026-12', fromYmd(day));
  expect(summary.total).toBe(20);
  expect(summary.rows).toHaveLength(2);
  expect(summary.rows[0]).toMatchObject({ offerId: 1, recommend: false, cashback: { earned: 50 },
    progress: { goal: 10, estimate: 8, bank: null } });
  const estimate = db.billTransaction.findMany.mock.calls.find(([query]) => query.where.cardId)?.[0];
  expect(estimate?.where.transactionDate).toEqual({
    gte: fromYmd('2026-12-01'), lt: fromYmd('2026-12-28'),
  });
  expect(await collectMonthlyBenefitReminder(fromYmd(day))).toEqual([]);
  const [reminder] = await collectMonthlyBenefitReminder(fromYmd('2026-12-28'));
  expect(reminder).toMatchObject({ fireDate: fromYmd('2026-12-31'), channelType: 'bark' });
  expect(reminder.body).toContain('距离门槛还差 2 笔');
  expect(reminder.body).toContain('本月已记录实省 ¥20.00');
});

it('同月同卡同优惠更新累计金额，其他卡不可写入', async () => {
  db.rewardOffer.findUnique.mockResolvedValue({ review: 'ready', rule: cashback });
  await expect(saveMonthlyBenefitSaving(1, 99, '2026-12', 50)).rejects.toThrow('请选择这项优惠的适用卡片');
  expect(db.$executeRaw).not.toHaveBeenCalled();
  await saveMonthlyBenefitSaving(1, 12, '2026-12', 50);
  expect(db.$executeRaw).toHaveBeenCalledWith(expect.anything(), 1, 12, '2026-12', 50, 50);
});
