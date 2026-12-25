import { afterEach, expect, test, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';
import { earnings } from '../src/modules/offers/earnings';
import { dayPlan } from '../src/modules/offers/day-plan';
import { chooseModel } from '../src/modules/offers/ollama';

const mock = vi.hoisted(() => ({
  transactions: vi.fn(), savings: vi.fn(), fees: vi.fn(), monthly: vi.fn(), saveModel: vi.fn(),
}));
vi.mock('../src/lib/prisma', () => ({ prisma: {
  billTransaction: { findMany: mock.transactions }, cardOfferSaving: { findMany: mock.savings },
  appSetting: { findUnique: async () => null, upsert: mock.saveModel, findMany: async () => [] },
  returnPlan: { findMany: async () => [
    { expected: 10000, due: '2026-01-10', allocations: [{ amount: 2500 }] },
    { expected: 10000, due: '2026-01-11', allocations: [{ amount: 10000 }] },
  ] },
  returnReceipt: { count: async () => 1 }, returnAllocation: { aggregate: async () => ({ _sum: { amount: 12500 } }) },
} }));
vi.mock('../src/modules/bills/annual-fee-tracking', () => ({ loadAnnualFeeTracking: mock.fees }));
vi.mock('../src/modules/offers/monthly-benefits', () => ({ loadMonthlyBenefits: mock.monthly }));
vi.mock('../src/modules/offers/channel-points', () => ({ loadChannelPoints: async () => [] }));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const now = fromYmd('2026-01-11');
test('年实省沿用截图和邮件去重，跨年关联不重复，已退年费清零', async () => {
  const card = { id: 1, bankName: '示例', displayLast4: '1234', nickname: null };
  const row = { card, cardId: 1, bankName: card.bankName, cardLast4: '1234', currency: 'CNY',
    transactionDate: now, description: '天天返现', amount: -10 };
  mock.transactions.mockResolvedValue([row, { ...row, screenshot: true }, { ...row, transactionDate: fromYmd('2025-12-31'), amount: -20 }]);
  mock.fees.mockResolvedValue([{ cardId: 1, date: '2026-01-05', remainingAmount: 80, currency: 'CNY', status: 'refunded' }]);
  const { rewardMonths } = await import('../src/modules/bills/transaction-reward-summary');
  const previous = (await rewardMonths('2026-01', '2026-01')).get('2025-12')!;
  mock.savings.mockResolvedValue([{ month: '2026-01', amount: 20, offerId: 1, cardId: 1, card,
    offer: { title: '跨月奖励' }, billRewardKeys: [previous.rewardEntries[0].key] }]);
  const result = await earnings('2026', now);
  expect(result).toHaveLength(1);
  expect(result[0].cardSavings[0].total).toBe(10);
  expect(result[0].fees[0].amount).toBe(0);
});
test('首页区分部分回款与实省，上一自然月达标且已到领取日才显示', async () => {
  const reward = { kind: 'tourism', availableOn: '2026-01-10' };
  const item = { reward, card: { id: 1 }, progress: { estimate: 10, goal: 10 }, claimPending: true };
  mock.monthly.mockResolvedValueOnce({ rows: [], savings: [], spendGoals: [], total: 10 })
    .mockResolvedValueOnce({ rows: [item, { ...item, progress: { ...item.progress, bank: 9 } }, { ...item, claimPending: false }] });
  const plan = await dayPlan(now);
  expect(mock.monthly).toHaveBeenLastCalledWith('2025-12', now);
  expect(plan.returns).toMatchObject({ left: 7500, late: 1, due: 0, received: 12500 });
  expect(plan.total).toBe(10);
  expect(plan.claims).toHaveLength(1);
});
test('只允许选择部署服务列出的本地模型', async () => {
  vi.stubEnv('OFFERS_OLLAMA_URL','http://localhost:11434');
  vi.stubEnv('OFFERS_OLLAMA_MODEL','local');
  vi.stubGlobal('fetch', async () => Response.json({ models: [{ name: 'local' }, { name: 'other:cloud' }] }));
  await expect(chooseModel('other:cloud')).rejects.toThrow();
  await expect(chooseModel('unknown')).rejects.toThrow();
  await chooseModel('local');
  expect(mock.saveModel).toHaveBeenCalledTimes(1);
});
