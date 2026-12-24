import { createHash } from 'node:crypto';
import { z } from 'zod';
import { addDays, fromYmd, lastDayOfMonth, periodOf, today, ymd } from '../../lib/dates';
import { ApiError } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { estimatedCents } from '../bills/card-spend-tracking';
import { unbilledScreenshotFilter } from '../bills/screenshot-reconcile';
import { cardIssuerKey } from './card-product-name';
import { findCardProduct } from './card-product-sources';
import { channelText, paymentChannel } from '../bills/payment-channel';
import { readCardProfile } from './rules';

const huaxiaChannels = ['微信', '支付宝', '美团', '京东', '苏宁易购', '抖音', '拼多多', '唯品会', '携程', '华彩生活'] as const;
export const pointChannels = [...huaxiaChannels, '云闪付'] as const;
type Channel = typeof pointChannels[number];
const settingsPrefix = 'offers.channelPoints.';
const pointRule = z.object({
  limit: z.number().int().min(1).max(100_000_000),
  rate: z.number().min(0.01).max(100).multipleOf(0.01),
  warnAt: z.number().int().min(1).max(100),
  notify: z.boolean(),
}).strict();
export const pointRuleInput = z.object({ cardId: z.number().int().positive(), channel: z.enum(pointChannels),
  rule: pointRule.nullable() }).strict();
type Rule = z.infer<typeof pointRule>;

function defaultRule(bank: string, channel: Channel): Rule | undefined {
  // 华夏通用交易积分按持卡人、渠道分别累计。建行微信为个人参考值，可在用卡页调整。
  const limit = bank === '华夏银行' && channel !== '云闪付' ? 20_000
    : bank === '建设银行' && channel === '微信' ? 10_000 : null;
  if (limit) return { limit, rate: 1, warnAt: 90, notify: true };
}

export function pointChannel(description: string): Channel | undefined {
  // 只读渠道前缀。支付宝-京东、财付通-美团等不重复累计到商户平台。
  const payment = paymentChannel(description);
  if (payment) return { wechat: '微信', alipay: '支付宝', unionpay: '云闪付' }[payment] as Channel;
  const text = channelText(description);
  if (/^华彩生活.*(?:积分商城|掌上商城)/.test(text)) return;
  const platform = text.match(/^(美团|京东|苏宁易购|抖音|拼多多|唯品会?|携程|华彩生活)(?=支付|快捷|APP|[-— (:]|$)/i)?.[1];
  return platform === '唯品' ? '唯品会' : platform as Channel | undefined;
}

type Member = { id: number; bankName: string; nickname: string | null; displayLast4: string };
type Group = { key: string; bank: string; cards: Member[] };

async function heldGroups() {
  const cards = await prisma.card.findMany({
    where: { hidden: false, status: 'active' }, orderBy: { id: 'asc' },
    select: { id: true, bankName: true, nickname: true, displayLast4: true, holderName: true, rewardProfile: true },
  });
  const groups = new Map<string, Group>();
  for (const { holderName, rewardProfile, ...card } of cards) {
    const bank = cardIssuerKey(card.bankName);
    const product = readCardProfile(rewardProfile).product || card.nickname;
    if (bank === '华夏银行' && findCardProduct(bank, product)?.id === 'hxb-up') continue;
    // 无持卡人时按单卡统计，避免把家庭成员的积分相加。姓名不出现在接口或通知日志中。
    const owner = holderName?.normalize('NFKC').trim().replace(/\s+/g, '').toUpperCase();
    const key = createHash('sha256').update(JSON.stringify([bank, owner || card.id])).digest('hex').slice(0, 24);
    const group = groups.get(key) ?? { key, bank, cards: [] as Member[] };
    group.cards.push(card);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export async function savePointRule({ cardId, channel, rule }: z.infer<typeof pointRuleInput>) {
  const group = (await heldGroups()).find(({ cards }) => cards.some(({ id }) => id === cardId));
  if (!group) throw new ApiError(400, '请选择可累计渠道积分的在用卡片');
  const key = settingsPrefix + group.key + '.' + channel;
  if (rule === null) await prisma.appSetting.deleteMany({ where: { key } });
  else {
    const value = JSON.stringify(rule);
    await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  }
}

function readRule(raw?: string) {
  if (!raw) return;
  try { return pointRule.safeParse(JSON.parse(raw)).data; } catch { return; }
}

// 按笔换算。退款按同一口径扣回，未知渠道、年费、还款等不占用渠道积分。
function estimate(bank: string, rule: Rule, cents: number[]) {
  const rate = Math.round(rule.rate * 100);
  let total = 0;
  let hasSpend = false;
  for (const value of cents) {
    const points = Math.abs(value) * rate / 10_000;
    total += Math.sign(value) * (bank === '建设银行' ? Math.round(points) : Math.floor(points));
    if (value > 0) hasSpend = true;
  }
  const earned = hasSpend ? Math.max(0, Math.min(rule.limit, total)) : null;
  const remaining = earned === null ? null : rule.limit - earned;
  const stage = earned === null ? null : earned >= rule.limit ? 'full' : earned * 100 >= rule.limit * rule.warnAt ? 'near' : 'open';
  const amount = hasSpend ? Math.max(0, cents.reduce((sum, n) => sum + n, 0)) / 100 : null;
  const gap = remaining === null ? null : Math.ceil(remaining * 100 / rate);
  return { earned, remaining, stage, amount, gap };
}

export async function loadPointRules() {
  const [groups, saved] = await Promise.all([heldGroups(),
    prisma.appSetting.findMany({ where: { key: { startsWith: settingsPrefix } }, select: { key: true, value: true } })]);
  const overrides = new Map(saved.map(({ key, value }) => [key, value]));
  return groups.map((group) => ({
    ...group, rules: pointChannels.flatMap((channel) => {
      const custom = readRule(overrides.get(settingsPrefix + group.key + '.' + channel));
      const preset = defaultRule(group.bank, channel);
      const rule = custom ?? preset;
      return rule ? [{ channel, ...rule, custom: !!custom, preset: !!preset }] : [];
    }),
  }));
}

export async function loadChannelPoints(month: string, now = today()) {
  const configured = await loadPointRules();
  const byCard = new Map<number, string>();
  for (const group of configured) if (group.rules.length) for (const card of group.cards) byCard.set(card.id, group.key);
  const [y, m] = month.split('-').map(Number);
  const last = month === periodOf(now) ? ymd(now) : month + '-' + lastDayOfMonth(y, m);
  const entries = byCard.size ? await prisma.billTransaction.findMany({
    where: { cardId: { in: [...byCard.keys()] }, currency: 'CNY',
      transactionDate: { gte: fromYmd(month + '-01'), lt: addDays(fromYmd(last), 1) },
      screenshotExcluded: false,
      OR: [{ billId: { not: null } }, { statementMailLog: { bills: { some: {} } } }, unbilledScreenshotFilter] },
    select: { cardId: true, description: true, amount: true },
  }) : [];
  const byChannel = new Map<string, number[]>();
  for (const { cardId, description, amount } of entries) {
    const owner = cardId && byCard.get(cardId);
    const channel = pointChannel(description);
    if (!owner || !channel) continue;
    const cents = estimatedCents({ description, amount: Number(amount) });
    if (!cents) continue;
    const key = owner + channel;
    const values = byChannel.get(key) ?? [];
    values.push(cents);
    byChannel.set(key, values);
  }
  return configured.map(({ key, bank, cards, rules }) => ({ key, bank, cards,
    channels: rules.map((rule) => ({ ...rule, ...estimate(bank, rule, byChannel.get(key + rule.channel) ?? []) })),
  }));
}

export async function collectPointReminders(now = today()) {
  const month = periodOf(now);
  const groups = await loadChannelPoints(month, now);
  return groups.flatMap(({ key, bank, channels, cards }) => channels.flatMap((row) => {
    if (!row.notify || row.earned === null || (row.stage !== 'near' && row.stage !== 'full')) return [];
    const full = row.stage === 'full';
    const label = cards.length > 1 ? `（${cards.length} 张卡合计）` : cards[0].nickname ? ' · ' + cards[0].nickname : '';
    return [{
      type: `cap_points_${key}_${row.channel}_${row.stage}`, refId: 0, cardId: cards[0].id, fireDate: fromYmd(month + '-01'), channelType: 'bark' as const,
      title: `${bank}${label} · ${row.channel}积分${full ? '预计已封顶' : '接近上限'}`,
      body: `${Number(month.slice(5))}月账单估算 ${row.earned} / ${row.limit} 分（${Math.floor(row.earned * 100 / row.limit)}%）\n` + (full
        ? '本月该渠道后续消费可能不再累积此项积分，可换其他银行或支付渠道。同组换卡不重置上限。'
        : `距上限还差 ${row.remaining} 分，约合 ¥${row.gap} 渠道消费，下次支付前请核对银行积分。`),
    }];
  }));
}
