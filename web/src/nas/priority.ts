import type { Benefit } from '../pages/offers/MonthlyProgress';
import type { SpendGoal } from '../pages/offers/MonthlyGoals';
import { formatMoney } from '../lib/money';
import { ceilingLabel } from '../pages/offers/RewardCeiling';

export type LinkedReward = Pick<Benefit, 'linkedGoalId' | 'reward' | 'available'> & { card: { id: number } };

// 只调整本期展示顺序，退款或进入新周期后重新按进度分组。
export function goalRank(goal: SpendGoal, benefits: LinkedReward[]) {
  if (goal.annualStatus || goal.stage === 'full') return 2;
  if (goal.remaining !== 0) return 0;
  // 笔数达标后仍有返现或 UP 金空间，排在完全达标的项目之前。
  const hasRoom = benefits.some(({ card, linkedGoalId, reward }) =>
    card.id === goal.card.id && linkedGoalId === goal.ruleId && reward &&
    (reward.kind === 'tourism' ? (reward.spendRemaining ?? 0) > 0
      : reward.tiers.some(tier => tier.spendRemaining > 0)));
  return hasRoom ? 1 : 2;
}

export function recommendations(goals: SpendGoal[], benefits: LinkedReward[], today: string) {
  return goals.map(goal => {
    const linked = benefits.filter(b => b.card.id === goal.card.id && b.linkedGoalId === goal.ruleId);
    const reward = linked.find(b => b.reward)?.reward;
    const room = reward?.kind === 'tourism' ? reward.spendRemaining :
      reward?.tiers.length === 1 ? reward.tiers[0].spendRemaining : null;
    const rank = goalRank(goal, benefits);
    const unavailable = linked.length > 0 && linked.every(b => b.available === false);
    const ended = goal.endsOn < today || goal.startsOn > today || unavailable;
    const unknown = goal.remaining == null || goal.needsReview || (goal.ceiling && goal.balance == null);
    const done = rank === 2 && (!reward || room === 0 || goal.annualStatus || goal.stage === 'full');
    const priority = ended || done ? 5 : unknown || (reward && goal.remaining === 0 && room == null) ? 4 :
      goal.annual ? 0 : linked.length && rank === 0 ? 1 : reward || goal.ceiling ? 2 : 3;
    const reason = unavailable ? '当前权益不可用' : ended ? '不在本期范围' : goal.annualStatus || (goal.ceiling ? ceilingLabel(goal) :
      priority === 4 ? '先核对交易和权益规则' : done ? reward ? '预计已封顶' : '本期已达标' :
      rank === 1 && room != null ? '距奖励封顶还差 ' + formatMoney(room) :
      '还差 ' + (goal.byCount ? goal.remaining + ' 笔' : formatMoney(goal.remaining!, goal.currency)));
    return { goal, priority, reason };
  }).sort((a,b) => a.priority - b.priority || a.goal.endsOn.localeCompare(b.goal.endsOn));
}
