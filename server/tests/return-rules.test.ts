import { expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';
import { billCandidates, matchTitle, registerBillPlans, ruleInput } from '../src/modules/returns/rules';
import type { Prisma } from '../src/generated/prisma/client';

vi.mock('../src/lib/prisma', () => ({ prisma: {} }));

const rule = { id: 1, ...ruleInput.parse({ keyword: '星 辰', days: 10, destination: '工行 1234', billFrom: '2025-12-01' }) };
const detail = { id: 2, ...ruleInput.parse({ keyword: '星辰App', days: 15, destination: '招行 4321', billFrom: '2025-12-10' }) };
const row = { transactionDate: fromYmd('2025-12-28'), amount: 20.01, currency: 'CNY', description: '财付通-星辰ＡＰＰ',
  cardId: 2, bankName: '中信银行', cardLast4: '9876', card: { displayLast4: '9876', nickname: '悦卡' },
  screenshot: true, billId: null, statementMailLogId: null };
const bill = { ...row, description: '财付通（星辰app）', screenshot: false, billId: 9 };

it('账单自动登记可按标题设置固定回款，未给原价沿用实付', () => {
  expect(ruleInput.safeParse({ ...rule, basis: 'custom' }).success).toBe(false);
  const fixed = [...billCandidates([bill], [{ ...rule, basis: 'custom', customExpected: 3000 }], '2026-01-02').values()];
  expect(fixed[0]).toMatchObject({ amount: 2001, expected: 3000 });
  const gross = [...billCandidates([bill], [{ ...rule, basis: 'gross' }], '2026-01-02').values()];
  expect(gross[0]).toMatchObject({ amount: 2001, expected: 2001 });
});

it('标题按最长匹配、忽略空格和全半角，自动登记可不填收款卡', () => {
  expect(matchTitle(row.description, [rule, detail])).toBe(detail);
  expect(matchTitle('另一个商户', [rule])).toBeUndefined();
  const noCard = ruleInput.parse({ keyword: ' 星辰 ', days: 10, billFrom: '2025-10-01' });
  expect([...billCandidates([row], [{ id: 3, ...noCard }], '2026-01-02').values()]).toMatchObject([
    { destination: '', due: '2026-01-07', notify: true },
  ]);
  expect(ruleInput.safeParse({ keyword: '   ', days: 5 }).success).toBe(false);
  expect(ruleInput.safeParse({ keyword: '星辰', days: -1 }).success).toBe(false);
});
it('未出账、日度和正式账单不重计，保留同日同额的两笔，按消费日跨年', () => {
  const plans = [...billCandidates([row, { ...row, screenshot: false }, bill, bill], [rule, detail], '2026-01-02').values()];
  expect(plans).toHaveLength(2);
  expect(plans[0]).toMatchObject({ date: '2025-12-28', due: '2026-01-12', amount: 2001, expected: 2001,
    destination: '招行 4321', source: '中信银行（9876） · 悦卡', notify: true });
  expect(plans[1].description).toContain('第2笔');
});
it('排除退款、非消费、无日期、非人民币、早于规则起始日和未开启自动登记的标题', () => {
  const rows = [{ ...row, amount: -3 }, { ...row, currency: 'USD' }, { ...row, transactionDate: null },
    { ...row, transactionDate: fromYmd('2025-12-02') }, { ...row, description: '星辰退款' }, { ...row, description: '星辰手续费' }];
  expect(billCandidates(rows, [rule, detail], '2026-01-02').size).toBe(0);
  expect(billCandidates([row], [rule, { ...detail, billFrom: null }], '2026-01-02').size).toBe(0);
});

it('重复同步、改规则和删除已识别消费后不会重建，已手填或截图录入的同一笔不重复登记', async () => {
  const create = vi.fn();
  const tx = {
    appSetting: { findMany: vi.fn().mockResolvedValue([]) },
    returnRule: { findMany: vi.fn().mockResolvedValue([rule]) },
    billTransaction: { findMany: vi.fn().mockResolvedValue([bill]) },
    returnBillMatch: { findMany: vi.fn().mockResolvedValue([]) },
    returnPlan: { findMany: vi.fn().mockResolvedValue([]), create },
  };
  const scan = () => registerBillPlans(tx as unknown as Prisma.TransactionClient);
  expect(await scan()).toBe(1);
  const { key } = create.mock.calls[0][0].data.billMatch.create;
  tx.returnRule.findMany.mockResolvedValue([{ ...rule, days: 50, destination: '新卡' }]);
  tx.returnBillMatch.findMany.mockResolvedValue([{ key }]);
  expect(await scan()).toBe(0);
  tx.returnBillMatch.findMany.mockResolvedValue([]);
  tx.returnPlan.findMany.mockResolvedValue([{ date: '2025-12-28', amount: 2001, description: row.description, source: '尾号9876' }]);
  expect(await scan()).toBe(0);
  expect(create).toHaveBeenCalledTimes(1);
  tx.returnRule.findMany.mockResolvedValue([]);
  tx.billTransaction.findMany.mockClear();
  expect(await scan()).toBe(0);
  expect(tx.billTransaction.findMany).not.toHaveBeenCalled();
});
