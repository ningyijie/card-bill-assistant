import { paymentChannel } from '../bills/payment-channel';
import { rewardCents, type RewardTransaction } from './monthly-reward';
import type { RewardOfferInput } from './rules';

export type ReviewEntry = RewardTransaction & { id: number; provisional: boolean; excluded: boolean };

// 同一张卡按日和有符号金额分组。商户名仅差一字时标记双方，不能据此删除真实消费。
export function rewardReview(entries: ReviewEntry[], program: 'tourism' | 'up', rule: RewardOfferInput) {
  const groups = new Map<string, { name: string; id: number }[]>();
  const suspects = new Set<number>();
  let purchases = 0;
  let refunds = 0;
  const rows = entries.map(row => {
    const { id, day, amount, description, currency, provisional, excluded } = row;
    const cents = excluded ? 0 : rewardCents(row, program === 'up' ? undefined : rule);
    if (cents > 0) purchases += cents;
    if (cents < 0) refunds -= cents;
    if (provisional && cents) {
      const name = description.normalize('NFKC').replace(/^(财付通|微信支付|支付宝|云闪付)/, '').replace(/[\s()—-]/g, '');
      if (name.length >= 5) {
        const key = [day, cents, paymentChannel(description), name.length].join('/');
        const group = groups.get(key) ?? [];
        for (const other of group) {
          let diff = 0;
          for (let i = 0; i < name.length && diff < 2; i++) if (name[i] !== other.name[i]) diff++;
          if (diff === 1) { suspects.add(id); suspects.add(other.id); }
        }
        group.push({ id, name });
        groups.set(key, group);
      }
    }
    return { id, day, amount, description, currency, provisional, excluded, counted: !!cents };
  }).sort((a, b) => b.day.localeCompare(a.day) || b.id - a.id);
  return { purchases: purchases / 100, refunds: refunds / 100, suspects: [...suspects], rows };
}
