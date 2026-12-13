import { periodOf, ymd } from '../../lib/dates';
import { buildAnnualFeeSpendEligibility, readAnnualFeeSpendConfig, type buildSpendProgress, type SpendRule } from './card-spend-tracking';

type Track = ReturnType<typeof buildSpendProgress>[number];

export function monthlyRuleSettings(rule: SpendRule, policy: unknown) {
  const config = readAnnualFeeSpendConfig(policy);
  const annual = config?.annualFeeSpendRuleId === rule.id;
  const enabled = !annual || config?.charge !== 'free';
  const reminder = enabled && (annual ? config?.monthlySpendReminder !== false : rule.monthlyReminder !== false);
  return { annual, enabled, reminder };
}

export function spendPeriodForMonth(track: Track, month: string, now: Date) {
  const day = ymd(now);
  if (track.rule.basis === 'date_range') {
    return track.periods.find((period) => period.startsOn.slice(0, 7) <= month && period.endsOn.slice(0, 7) >= month
      && period.startsOn <= day);
  }
  // 当前看正在进行的账期，往月按出账月份回看。
  const current = month === periodOf(now);
  return track.periods.find((period) => current
    ? period.startsOn <= day && day <= period.endsOn : period.label === month);
}

export function monthlySpendGoal(track: Track, policy: unknown, month: string, now: Date) {
  const { rule } = track;
  const { annual, enabled, reminder } = monthlyRuleSettings(rule, policy);
  if (!enabled || rule.basis === 'date_range') return null;
  const period = spendPeriodForMonth(track, month, now);
  if (!period) return null;
  const current = month === periodOf(now);
  const eligibility = annual && current ? buildAnnualFeeSpendEligibility(policy, [track], now) : null;
  const annualStatus = !eligibility ? null : eligibility.spend?.met ? '连续消费已确认达标'
    : eligibility.points?.met ? '积分已足够抵扣' : track.estimatedStreak >= rule.consecutive ? '连续消费估算已达标' : null;
  const bank = period.bankCount ?? period.bankAmount;
  const estimate = period.estimatedCount ?? period.estimatedAmount;
  const value = bank ?? estimate;
  const ceiling = rule.ceiling;
  const cap = ceiling && rule.metric !== 'count' ? Math.round(rule.amount * 100) : null;
  const cents = value == null ? null : Math.round(value * 100);
  const balance = cap != null && cents !== null && !period.needsReview ? (cap - cents) / 100 : null;
  const stage = !ceiling || balance == null || cents == null || cap == null ? null : balance <= 0 ? 'full' as const
    : ceiling.warnAt != null && cents * 100 >= cap * ceiling.warnAt ? 'near' as const : 'open' as const;
  return {
    ceiling, balance, stage, lastTransactionOn: period.lastTransactionOn,
    confirmedOn: period.confirmedOn, needsReview: period.needsReview,
    ruleId: rule.id, name: rule.name, annual, annualStatus, reminder,
    label: period.label, basis: rule.basis, currency: rule.currency, startsOn: period.startsOn, endsOn: period.endsOn,
    byCount: rule.metric === 'count', goal: rule.metric === 'count' ? rule.count : rule.amount,
    bank, estimate,
    remaining: period.remaining,
    priority: !ceiling && current && !annualStatus && period.remaining !== null && period.remaining > 0,
  };
}
