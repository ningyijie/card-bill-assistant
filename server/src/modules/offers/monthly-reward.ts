import { addDays, ymd } from '../../lib/dates';
import { estimatedCents } from '../bills/card-spend-tracking';
import { cardProductNameKey } from './card-product-name';
import type { RewardCard } from './compare';
import type { RewardOfferInput } from './rules';

export type RewardTransaction = { amount: number; description: string; day: string; currency?: string };

export function channelText(description: string) {
  return description.normalize('NFKC').trim().replace(/^(?:(?:退款|退货|冲正|撤销|快捷支付|网上支付|网络支付)[\s:—-]*)+/, '');
}

export function paymentChannel(description: string) {
  const text = channelText(description);
  if (/^(财付通|微信支付|微信(?:[-— (]|$))/.test(text)) return 'wechat';
  if (/^支付宝/.test(text)) return 'alipay';
  if (/^(银联)?云闪付/.test(text)) return 'unionpay';
  return null;
}

function channelCents(transactions: RewardTransaction[], channels: string[]) {
  return transactions.flatMap((row) => {
    const channel = paymentChannel(row.description);
    if ((row.currency ?? 'CNY') !== 'CNY' || !channel || !channels.includes(channel)) return [];
    const cents = estimatedCents(row);
    return cents ? [cents] : [];
  });
}

function total(cents: number[]) {
  return Math.max(0, cents.reduce((sum, amount) => sum + amount, 0));
}

export function monthlyCashbackEstimate(rule: RewardOfferInput, transactions: RewardTransaction[]) {
  if (rule.discount.type !== 'cashback' || !rule.estimateByChannel || !rule.channels.length
    || rule.stores.length || rule.cities.length || rule.weekdays.length || rule.startsAt || rule.endsAt || rule.threshold != null) return null;
  const cents = channelCents(transactions.filter(({ day }) => (!rule.startsOn || day >= rule.startsOn)
    && (!rule.endsOn || day <= rule.endsOn)), rule.channels);
  if (!cents.length) return null;
  const spend = total(cents);
  const { rate, cap } = rule.discount;
  const value = Math.round(spend * rate / 100) / 100;
  return { spend: spend / 100, earned: Math.min(value, cap ?? value), cap: cap ?? null, rate,
    headroom: cap == null ? null : Math.max(0, Math.round((cap - value) * 100)) / 100 };
}

// 仅对已收录的对应产品启用，不能把同银行的优享白、县域立减等算进来。
export function rewardProgram({ sourceKey, rule }: { sourceKey: string | null; rule: RewardOfferInput }): 'tourism' | 'up' | null {
  if (sourceKey === 'card-czb-tourism:czb-tourism:cashback' && rule.discount.type === 'cashback'
    && rule.estimateByChannel && rule.discount.cap === 100 && rule.discount.rate === 1) return 'tourism';
  if (sourceKey === 'card-hxb-up:hxb-up:up-gold' && rule.discount.type === 'service') return 'up';
  return null;
}

function upTier(card: RewardCard) {
  for (const value of [card.profile.product, card.nickname]) {
    if (!value) continue;
    const key = cardProductNameKey(card.bankName, value);
    if (/^up卡?白(金)?$/.test(key)) return '白金卡';
    if (/^up卡?金$/.test(key)) return '金卡';
  }
  return null;
}

// 华夏 UP 成长金细则第二、三条。逐笔截位，退货按退还金额冲回，兑换限额与累计限额分开。
// https://creditcard.hxb.com.cn/creditcard/cpzx/cpjs/hxbzxl/gnxz/2026090717190063570/index.shtml
function upEstimate(tier: '白金卡' | '金卡', cents: number[]) {
  const divisor = tier === '白金卡' ? 100 : 200;
  const cap = tier === '白金卡' ? 200 : 100;
  const earned = Math.min(total(cents.map((value) => Math.trunc(value / divisor))), cap * 100);
  return { tier, rate: 100 / divisor, cap, redeemCap: cap / 2, earned: earned / 100,
    // 用剩余成长金反推单笔补足金额，不能把已截掉的不足 0.01 的部分继续累计。
    spendRemaining: (cap * 100 - earned) * divisor / 100 };
}

export function monthlyReward(program: NonNullable<ReturnType<typeof rewardProgram>>, card: RewardCard,
  transactions: RewardTransaction[], cashback: ReturnType<typeof monthlyCashbackEstimate>, lastDate: Date) {
  if (program === 'tourism') {
    const spend = cashback?.spend ?? null;
    // 从封顶消费额中扣减已识别金额，不能把四舍五入后的剩余立减金除以比例。
    const targetCents = cashback?.cap != null ? Math.round(cashback.cap * 10_000 / cashback.rate) : null;
    return { kind: program, availableOn: ymd(addDays(lastDate, 10)), spend,
      spendRemaining: spend === null || targetCents === null ? null : Math.max(0, targetCents - Math.round(spend * 100)) / 100 };
  }
  const cents = channelCents(transactions, ['wechat', 'alipay', 'unionpay']);
  const tier = upTier(card);
  const tiers = tier ? [upEstimate(tier, cents)] : [upEstimate('金卡', cents), upEstimate('白金卡', cents)];
  return { kind: program, availableOn: ymd(addDays(lastDate, 2)), spend: cents.length ? total(cents) / 100 : null, tiers };
}
