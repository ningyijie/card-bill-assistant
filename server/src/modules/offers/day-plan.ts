import { prisma } from '../../lib/prisma';
import { addDays, dayOf, periodOf, today, ymd } from '../../lib/dates';
import { outstanding } from '../returns/ledger';
import { lossDates, lossQuery } from '../returns/loss';
import { loadMonthlyBenefits } from './monthly-benefits';
import { loadChannelPoints } from './channel-points';

// 首页只返回汇总和决策所需的字段，不回传流水、账号或文章正文。
export async function dayPlan(now = today()) {
  const month = periodOf(now);
  const date = ymd(now);
  const last = periodOf(addDays(now, -dayOf(now)));
  const [summary, previous, points, plans, pending, received, losses] = await Promise.all([
    loadMonthlyBenefits(month, now),
    dayOf(now) >= 2 ? loadMonthlyBenefits(last, now) : null,
    loadChannelPoints(month, now),
    prisma.returnPlan.findMany({ select: { id: true, expected: true, due: true, allocations: { select: { amount: true } } } }),
    prisma.returnReceipt.count({ where: { allocations: { none: {} } } }),
    prisma.returnAllocation.aggregate({ where: { receipt: { date: { gte: month + '-01', lte: date } } }, _sum: { amount: true } }),
    prisma.appSetting.findMany(lossQuery),
  ]);
  const closed = lossDates(losses);
  const returns = plans.reduce((sum, plan) => {
    if (closed.has(plan.id)) return sum;
    const left = outstanding(plan);
    if (left > 0) {
      sum.left += left;
      if (plan.due < date) sum.late++;
      if (plan.due === date) sum.due++;
    }
    return sum;
  }, { left: 0, late: 0, due: 0, pending, received: received._sum.amount ?? 0 });
  const claims = (previous?.rows ?? []).flatMap(({ reward, progress, card, claimPending }) => {
    if (!claimPending || !reward || reward.availableOn > date || !progress ||
      (progress.bank ?? progress.estimate ?? 0) < progress.goal) return [];
    return [{ cardId: card.id, bank: card.bankName, tail: card.displayLast4, kind: reward.kind, month: last }];
  });
  return { date, returns, claims, total: summary.total, pending: summary.savings.filter(s => s.pendingAmount > 0).length,
    goals: summary.spendGoals, rewards: summary.rows.filter(b => b.linkedGoalId)
      .map(({ reward, card, linkedGoalId, available }) => ({ reward, card: { id: card.id }, linkedGoalId, available })),
    full: points.reduce((n,g) => n + g.channels.filter(c => c.stage === 'full').length, 0) };
}
