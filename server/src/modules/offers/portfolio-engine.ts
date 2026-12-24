import { z } from 'zod';
import { isValidYmd, lastDayOfMonth } from '../../lib/dates';
import { pointChannels } from './channel-points';

const day = z.string().refine(isValidYmd);
const positive = z.number().positive().max(100_000_000);
const units = z.enum(['积分', '元', '里程', 'UP金', '次']);
export const personal = z
  .object({
    assets: z.enum(['low', 'mid', 'high']).optional(),
    limit: positive.optional(),
    birthday: z.number().int().min(1).max(12).optional(),
    approved: day.optional(),
    installment: z.boolean().optional(),
    tier: z.enum(['gold', 'white']).optional(),
    alert: z.boolean().default(true),
    warn: z.number().int().min(1).max(100).default(90),
    milesChannel: z.enum(pointChannels).optional(),
    enrolled: day.optional(),
  })
  .strict();
export type Personal = z.output<typeof personal>;
export const extra = z
  .object({
    name: z.string().trim().min(1).max(40),
    unit: units,
    rate: positive.max(10000),
    per: positive.min(1).optional(),
    cap: positive,
    count: z.number().int().min(0).max(10000).default(0),
    minimum: z.number().min(0).max(100000000).default(0),
    channels: z.array(z.enum(pointChannels)).max(11).default([]),
    starts: day,
    ends: day.optional(),
    scope: z.enum(['card', 'owner']).default('card'),
    cycle: z.enum(['month', 'year']).default('month'),
    value: z.number().nonnegative().max(100000).optional(),
    // 各段单独累计，起点以元为单位。
    tiers: z
      .array(z.object({ from: positive, rate: positive.max(10000) }))
      .max(6)
      .default([]),
  })
  .strict()
  .refine(
    (x) => (!x.ends || x.ends >= x.starts) && x.tiers.every((s, i) => !i || s.from > x.tiers[i - 1].from),
    '请检查日期及阶梯起点',
  );
export type Extra = z.output<typeof extra>;
export type Tx = { cents: number; day: string; channel?: string; id: number };
export type Step = { from: number; rate: number };
export function stepped(amount: number, steps: Step[]) {
  return steps.reduce(
    (n, s, i) => n + Math.max(0, Math.min(amount, steps[i + 1]?.from ?? amount) - s.from) * s.rate,
    0,
  );
}
const net = (rows: Tx[]) =>
  Math.max(
    0,
    rows.reduce((a, b) => a + b.cents, 0),
  ) / 100;
const round = (n: number) => Math.round(n * 100) / 100;
export function inNewCustomerPeriod(p: Personal, month: string) {
  const first = p.approved?.slice(0, 7);
  const index = (s: string) => Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7));
  return !!first && index(month) >= index(first) && index(month) - index(first) < 3;
}
export function yue(rows: Tx[], p: Personal, month: string) {
  const fresh = inNewCustomerPeriod(p, month);
  if ((!p.assets && !fresh) || !p.limit || !p.birthday) return null;
  const factor = fresh || p.assets === 'high' ? 4 : p.assets === 'mid' ? 2 : 1;
  const birthday = Number(month.slice(5)) === p.birthday;
  const steps = birthday
    ? [{ from: 0, rate: factor * 2 }]
    : [
        { from: 0, rate: factor },
        { from: 5000, rate: factor * 1.5 },
        { from: 10000, rate: factor * 2 },
      ];
  const amount = net(rows);
  const base = Math.max(
    0,
    rows.reduce((a, b) => a + Math.trunc(b.cents / 100), 0),
  );
  const cap = Math.min(200000, Math.floor(p.limit * 8));
  const earned = Math.min(cap, Math.max(0, Math.floor(stepped(amount, steps)) - base));
  let lo = 0,
    hi = cap + 10000;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (Math.floor(stepped(amount + mid, steps)) - base - mid >= cap) hi = mid;
    else lo = mid + 1;
  }
  const rate = earned === cap ? 1 : steps.filter((s) => s.from <= amount).at(-1)!.rate;
  return { amount, base, earned, cap, total: base + earned, rate, gap: lo, birthday };
}
export function customReward(rows: Tx[], rule: Extra) {
  const eligible = rows.filter(
    (r) =>
      r.day >= rule.starts &&
      (!rule.ends || r.day <= rule.ends) &&
      (!rule.channels.length || rule.channels.some((c) => c === r.channel)),
  );
  const count = eligible.filter((t) => t.cents > 0).length;
  const amount = net(eligible);
  const qualified = count >= rule.count && amount >= rule.minimum;
  return {
    amount,
    count,
    qualified,
    earned: qualified ? cappedReward(amount, rule) : 0,
  };
}
function rawReward(amount: number, rule: Extra) {
  const base = Math.min(amount, rule.tiers[0]?.from ?? amount);
  return base * rule.rate / (rule.per ?? 1) + stepped(amount, rule.tiers);
}
function cappedReward(amount: number, rule: Extra) {
  const total = rawReward(amount, rule);
  return Math.min(rule.cap, rule.unit === '积分' || rule.unit === '里程' ? Math.floor(total) : round(total));
}

// 封顶参考按原始比例反推，不把半分钱的四舍五入当作达标条件。
export function customTarget(rule: Extra) {
  let lo = 0, hi = 100;
  const enough = (cents: number) => cents / 100 >= rule.minimum &&
    rawReward(cents / 100, rule) >= (rule.unit === '积分' || rule.unit === '里程' ? Math.ceil(rule.cap) : rule.cap);
  while (!enough(hi)) {
    hi *= 2;
    if (!Number.isSafeInteger(hi)) return undefined;
  }
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (enough(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo / 100;
}
export function upGroup(cards: { id: number; white: boolean }[], rows: Tx[]) {
  let count = 0;
  let spend = 0;
  let earned = 0;
  const available: { rate: number; remaining: number }[] = [];
  for (const card of cards) {
    const own = rows.filter((t) => t.id === card.id);
    count += own.filter((t) => t.cents > 0).length;
    const paid = own.filter((t) => ['微信', '支付宝', '云闪付'].includes(t.channel ?? ''));
    spend += net(paid);
    const limit = card.white ? 20000 : 10000;
    const rate = card.white ? 1 : 2;
    const accrued = Math.min(limit, Math.max(0, paid.reduce((a, t) => a + Math.trunc(t.cents / (rate * 100)), 0)));
    earned += accrued;
    available.push({ rate, remaining: limit - accrued });
  }
  const cap = Math.min(
    200,
    cards.reduce((a, c) => a + (c.white ? 200 : 100), 0),
  );
  // 先用白金卡的可累计空间，再用金卡，兼顾单卡与客户上限。
  let left = Math.max(0, cap * 100 - earned);
  let gap = 0;
  for (const card of available.sort((a, b) => a.rate - b.rate)) {
    const use = Math.min(left, card.remaining);
    gap += use * card.rate;
    left -= use;
  }
  return { amount: round(spend), count, cap, earned: Math.min(cap, earned / 100), redeem: cap / 2, gap };
}

export const quota = z
  .object({
    name: z.string().trim().min(1).max(36),
    limit: z.number().int().positive().max(100000),
    cycle: z.enum(['month', 'year', 'anniversary', 'once']),
    start: day,
    end: day.optional(),
    choices: z
      .array(z.object({ label: z.string().trim().min(1).max(28), cost: z.number().int().min(1).max(10000) }))
      .min(1)
      .max(8),
  })
  .strict()
  .refine((q) => (!q.end || q.end >= q.start) && q.choices.every((c) => c.cost <= q.limit), '请检查有效期与每次用量');
export type Quota = z.output<typeof quota>;
export function quotaPeriod(q: Quota, date: string) {
  const year = Number(date.slice(0, 4)),
    m = Number(date.slice(5, 7));
  const last = (y: number, n: number) => [y, String(n).padStart(2, '0'), lastDayOfMonth(y, n)].join('-');
  let start = q.start,
    end = q.end ?? '9999-12-31';
  if (q.cycle === 'month') {
    start = date.slice(0, 7) + '-01';
    end = last(year, m);
  }
  if (q.cycle === 'year') {
    start = year + '-01-01';
    end = year + '-12-31';
  }
  if (q.cycle === 'anniversary') {
    const month = Number(q.start.slice(5, 7));
    const anniversary = (y: number) =>
      [
        y,
        q.start.slice(5, 7),
        String(Math.min(lastDayOfMonth(y, month), Number(q.start.slice(8)))).padStart(2, '0'),
      ].join('-');
    const y = year - Number(date < anniversary(year));
    start = anniversary(y);
    const d = new Date(anniversary(y + 1) + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    end = d.toISOString().slice(0, 10);
  }
  return { start: start < q.start ? q.start : start, end: q.end && end > q.end ? q.end : end };
}
export function safari(): Record<string, Quota> {
  const list: [string, string, number][] = [
    ['lounge', '机场 / 高铁贵宾厅', 12],
    ['hotel', '酒店贵宾价（间夜）', 3],
    ['transfer', '境内接送机', 6],
    ['fast', '机场快速安检', 6],
    ['drive', '同城代驾（50公里内）', 6],
    ['health', '健康体检', 1],
  ];
  return Object.fromEntries(
    list.map(([id, name, limit]) => [
      id,
      {
        name,
        limit,
        cycle: 'once',
        start: '2026-01-01',
        end: '2026-12-31',
        choices:
          id === 'lounge'
            ? [
                { label: '机场', cost: 2 },
                { label: '高铁', cost: 1 },
              ]
            : [{ label: name, cost: 1 }],
      },
    ]),
  );
}
