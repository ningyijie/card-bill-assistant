import { expect, it } from 'vitest';
import { balances, type Plan, type Receipt } from './ledger';
import { returnTiming } from './returnTiming';

const today = '2027-01-02';
function plan(id: number, due: string, date = '2026-12-30'): Plan {
  return { id, due, date, description: '消费', source: '', destination: '工行', amount: 9900, expected: 10000, notify: true };
}
function receipt(id: number, date: string, allocations: Receipt['allocations']): Receipt {
  return { id, date, description: '回款', destination: '工行', amount: allocations.reduce((n, a) => n + a.amount, 0) || 10000, allocations };
}

it('按预计日汇总今日及以后各笔的待收余额，跳过逾期、收齐和未匹配流水', () => {
  const plans = [plan(1, '2027-01-10'), plan(2, today), plan(3, '2027-01-01'), plan(4, today), plan(5, today)];
  const receipts = [
    receipt(1, today, [{ planId: 2, amount: 3500 }, { planId: 5, amount: 10000 }]),
    receipt(2, today, []),
  ];
  const rows = balances({ today, plans, receipts });
  const timing = returnTiming(rows, receipts, today);
  expect(timing.upcoming).toEqual([
    { date: today, days: 0, amount: 16500, count: 2 },
    { date: '2027-01-10', days: 8, amount: 10000, count: 1 },
  ]);
  expect(timing.next).toEqual(timing.upcoming[0]);
  expect(timing).toMatchObject({ settledCount: 1, avgDays: 3, avgPlannedDays: 4.4 });
  expect(returnTiming(rows.slice(0, 1), receipts, today).next).toEqual(timing.upcoming[1]);
});

it('按筛选后的消费逐笔计算实际收齐用时，合并回款、分批跨月回款和当天收齐均按实际日期计算', () => {
  const plans = [
    plan(1, today), plan(2, today, today), plan(3, today, '2027-01-01'),
    plan(4, '2026-12-31'), plan(5, today, '2026-12-01'),
  ];
  const receipts = [
    receipt(1, today, [{ planId: 1, amount: 6000 }, { planId: 2, amount: 10000 }, { planId: 3, amount: 10000 }]),
    receipt(2, '2026-12-31', [{ planId: 1, amount: 4000 }]),
    receipt(3, today, [{ planId: 4, amount: 9000 }]),
    receipt(4, today, [{ planId: 5, amount: 10000 }]),
  ];
  const rows = balances({ today, plans, receipts }).filter(p => p.id !== 5);
  expect(returnTiming(rows, receipts, today)).toEqual({
    next: null, upcoming: [], settledCount: 3, avgDays: 1.3, avgPlannedDays: 1.3,
  });
  expect(returnTiming(rows.slice(1, 2), receipts, today).avgDays).toBe(0);
});

it('没有收齐的消费时不虚构平均用时，空范围不显示下一笔', () => {
  const rows = balances({ today, plans: [plan(1, '2027-01-01')], receipts: [] });
  expect(returnTiming(rows, [], today)).toEqual({
    next: null, upcoming: [], settledCount: 0, avgDays: null, avgPlannedDays: 2,
  });
  expect(returnTiming([], [], today).avgPlannedDays).toBeNull();
});
