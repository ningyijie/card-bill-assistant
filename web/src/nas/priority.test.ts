import { expect, test } from 'vitest';
import { recommendations, type LinkedReward } from './priority';
import { incomeReport } from './Earnings';
import type { SpendGoal } from '../pages/offers/MonthlyGoals';
import type { CardSaving } from '../pages/offers/MonthlySavings';

const goal = { card: { id: 1 }, currency: 'CNY', startsOn: '2026-01-01', endsOn: '2026-01-31', remaining: 1 } as SpendGoal;
const today = '2026-01-20';
test('同一规则仅匹配本卡，达标且有返现空间与封顶分开，已过期及待核对不催刷', () => {
  const rewards = [{ card: { id: 1 }, linkedGoalId: 'a', reward: { kind: 'tourism', spendRemaining: 30 } }] as LinkedReward[];
  const rows = recommendations([
    { ...goal, ruleId: 'a', remaining: 0, card: { ...goal.card, id: 2 } },
    { ...goal, ruleId: 'unknown', remaining: null },
    { ...goal, ruleId: 'a', remaining: 0 },
    { ...goal, ruleId: 'due', annual: true },
    { ...goal, ruleId: 'ended', endsOn: '2026-01-19' },
    { ...goal, ruleId: 'later' },
    { ...goal, ruleId: 'first', endsOn: '2026-01-21' },
  ], rewards, today);
  expect(rows.map(r => r.priority)).toEqual([0,2,3,3,4,5,5]);
  expect(rows[1].reason).toContain('30.00');
  expect(rows[2].goal.ruleId).toBe('first');
  expect(recommendations([{ ...goal, ruleId: 'a' }], [{ ...rewards[0], available: false }], today)[0].priority).toBe(5);
});
test('年度趋势按分累加，按卡过滤年费，外币不折算', () => {
  const months = [{ month: '2026-01', fees: [{ cardId: 2, amount: 1.2 }], cardSavings: [
    { currency: 'CNY', bankName: 'A', cardId: 1, total: 0.1 },
    { currency: 'CNY', bankName: 'A', cardId: 2, total: 0.2 },
    { currency: 'USD', bankName: 'B', cardId: 1, total: 20 },
  ] as CardSaving[] }];
  expect(incomeReport(months)).toMatchObject({ cost: 120, total: 30, ranking: [['A',30]] });
  expect(incomeReport(months).perCard.map(r => r.net)).toEqual([10,-100]);
  expect(incomeReport(months,1)).toMatchObject({ cost: 0, total: 10 });
});
