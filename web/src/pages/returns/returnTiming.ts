import { dayOffset, type balances, type Receipt } from './ledger';

type UpcomingDay = { date: string; days: number; amount: number; count: number };
const average = (days: number, count: number) => count ? Math.round(days * 10 / count) / 10 : null;

export function returnTiming(rows: ReturnType<typeof balances>, receipts: Receipt[], today: string) {
  // 到账流水可以跨月且录入顺序不固定，收齐日按最后一笔已匹配流水的实际日期计算。
  const lastReceipt = new Map<number, string>();
  for (const receipt of receipts) {
    for (const { planId } of receipt.allocations) {
      if (receipt.date > (lastReceipt.get(planId) ?? '')) lastReceipt.set(planId, receipt.date);
    }
  }

  const dates = new Map<string, UpcomingDay>();
  let plannedDays = 0;
  let settledDays = 0;
  let settledCount = 0;
  for (const row of rows) {
    plannedDays += dayOffset(row.due, row.date);
    if (row.left === 0 && !row.closed) {
      const date = lastReceipt.get(row.id);
      if (date) {
        settledDays += dayOffset(date, row.date);
        settledCount++;
      }
    } else if (row.left > 0 && row.due >= today) {
      const day = dates.get(row.due) ?? { date: row.due, days: dayOffset(row.due, today), amount: 0, count: 0 };
      day.amount += row.left;
      day.count++;
      dates.set(row.due, day);
    }
  }
  const upcoming = [...dates.values()].sort((a, b) => a.days - b.days);
  return {
    next: upcoming.at(0) ?? null,
    upcoming,
    settledCount,
    avgDays: average(settledDays, settledCount),
    avgPlannedDays: average(plannedDays, rows.length),
  };
}
