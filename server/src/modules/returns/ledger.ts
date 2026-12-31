import { createHash } from 'node:crypto';
import { z } from 'zod';
import { daysBetween, fromYmd, isValidYmd, today, ymd } from '../../lib/dates';
import { ApiError, MAX_INT32 } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { paymentFields } from './payment';
import { lossDates, lossQuery } from './loss';

const money = z.int().positive().max(MAX_INT32);
const date = z.string().refine(isValidYmd, '请填写有效日期');
const cardLabel = z.string().trim().max(80, '卡片简称最多 80 个字符');
export const account = cardLabel
  .refine(s => !/\d{12,}/.test(s.normalize('NFKC').replace(/[\s-]/g, '')), '请使用卡片简称和尾号，无需完整卡号');
const base = z.object({
  captureRef: z.object({ id: z.uuid(), page: z.int().min(1).max(10), row: z.int().min(1).max(800) }).optional(),
  date: date.refine(d => d <= ymd(), '请填写已发生的交易日期'),
  amount: money,
  destination: account.default(''),
  description: z.string().trim().min(1).max(120),
});
export const planInput = base.extend({
  ...paymentFields.shape,
  orderKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  source: account.default(''), expected: money, due: date, notify: z.boolean().default(true),
}).refine(p => p.due >= p.date, '回款日不能早于消费日')
  .refine(p => (p.gross ?? p.amount) >= p.amount, '订单原价不能低于实际支付')
  .refine(p => p.basis !== 'gross' || p.expected === (p.gross ?? p.amount), '按原价回款时应回金额须等于订单原价')
  .refine(p => p.basis !== 'paid' || p.expected === p.amount, '按实付回款时应回金额须等于实际支付');
export const receiptInput = base.extend({
  planIds: z.array(z.int().positive().max(MAX_INT32)).max(100).default([]),
  planBalances: z.array(money).min(1).max(100).optional(),
  unassignedPlanIds: z.array(z.int().positive().max(MAX_INT32)).min(1).max(100).optional(),
  matchDays: z.int().min(0).max(30).optional(),
});
export type PlanInput = z.infer<typeof planInput>;
export type ReceiptInput = z.infer<typeof receiptInput>;
type Link = { amount: number };
type Balance = Pick<PlanInput, 'date' | 'destination' | 'expected'> & { id: number; allocations: Link[]; due?: string };

export const normalize = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase();
const destinationName = cardLabel.min(1, '请填写收款卡简称')
  .refine(s => s.normalize('NFKC').replace(/\D/g, '').length < 12, '常用收款卡只需填写简称和尾号');
const destinationNames = z.array(destinationName).max(50, '最多保存 50 张常用收款卡')
  .refine(names => new Set(names.map(normalize)).size === names.length, '收款卡简称不能重复');
export const destinationInput = z.object({ destinations: destinationNames, previous: destinationNames }).strict();

// 未指定收款卡时允许手动关联，已明确指定的卡片必须一致。
export function compatibleDestinations(values: string[]) {
  return new Set(values.map(normalize).filter(Boolean)).size <= 1;
}

// Old row fingerprints are all hexadecimal. Reserve a non-hex namespace for
// order identity, using the same unique CHAR(64) column on existing NAS installs.
export function orderFingerprint(key: string) {
  return 'o' + BigInt('0x' + key).toString(36).padStart(63, '0');
}
export function storedOrderKey(value: string) {
  if (!/^o[0-9a-z]{63}$/.test(value)) return;
  let n = 0n;
  for (const digit of value.slice(1)) n = n * 36n + BigInt(parseInt(digit, 36));
  return n.toString(16).padStart(64, '0');
}

export function fingerprint(row: PlanInput | ReceiptInput) {
  // 修改预计金额、期限或关联关系不会生成另一笔流水。
  return createHash('sha256').update(JSON.stringify([
    row.date, row.amount, normalize(row.destination), normalize(row.description),
    'source' in row ? normalize(row.source) : '',
  ])).digest('hex');
}

export function outstanding(p: Pick<Balance, 'expected' | 'allocations'>) {
  return p.expected - p.allocations.reduce((sum, a) => sum + a.amount, 0);
}

export function allocate(row: ReceiptInput, plans: Balance[]) {
  const unassigned = new Set(row.unassignedPlanIds);
  if (row.unassignedPlanIds && (row.matchDays === undefined || row.planIds.length < 2 ||
    unassigned.size !== row.unassignedPlanIds.length || row.unassignedPlanIds.some(id => !row.planIds.includes(id)))) {
    throw new ApiError(400, '请核对合并流水中未指定收款卡的消费');
  }
  if (row.matchDays !== undefined && row.planIds.length !== 1 &&
    (!row.planIds.length || !row.planBalances || !row.destination.trim())) {
    throw new ApiError(400, '合并匹配需明确收款卡和每笔待收余额');
  }
  if (row.planBalances && row.planBalances.length !== row.planIds.length) throw new ApiError(400, '请逐笔核对所选消费的待收金额');
  if (!row.planIds.length) return [];
  if (new Set(row.planIds).size !== row.planIds.length) throw new ApiError(400, '同一笔消费不能重复选择');
  if (!row.planBalances && !compatibleDestinations([row.destination, ...plans.map(p => p.destination)])) {
    throw new ApiError(400, '收款卡不同，不能合并匹配');
  }
  const byId = new Map(plans.map(p => [p.id, p]));
  const splits = row.planIds.map((planId, index) => {
    const plan = byId.get(planId);
    if (row.planBalances && !plan) throw new ApiError(409, '所选消费已删除，请刷新后重新核对');
    if (!plan || plan.date > row.date) {
      throw new ApiError(400, '请核对收款卡和消费日期');
    }
    const left = outstanding(plan);
    // 批量登记按预览逐笔核销。同卡合计即使不变，余额或收款卡也可能已被另一台设备修改。
    const previewCard = unassigned.has(planId) ? '' : normalize(row.destination);
    if (row.planBalances && (normalize(plan.destination) !== previewCard || left !== row.planBalances[index])) {
      throw new ApiError(409, '所选消费的待收金额或收款卡已变更，请刷新后重新核对');
    }
    if (left <= 0) throw new ApiError(409, '所选消费已收齐，请重新核对');
    if (unassigned.size && (plan.date !== plans[0].date || plan.due !== plans[0].due || plan.allocations.length)) {
      throw new ApiError(409, '未指定收款卡的合并消费日期或到账状态已变化，请重新匹配');
    }
    if (row.matchDays !== undefined && (!plan.due || (row.planIds.length === 1 && left !== row.amount) ||
      Math.abs(daysBetween(fromYmd(plan.due), fromYmd(row.date))) > row.matchDays)) {
      throw new ApiError(409, '待收金额或日期已变化，请刷新后重新匹配');
    }
    return { planId, amount: !row.planBalances && row.planIds.length === 1 ? Math.min(row.amount, left) : left };
  });
  if (splits.reduce((n, a) => n + a.amount, 0) !== row.amount) {
    throw new ApiError(409, '回款金额超出未收金额，或合并到账金额与所选待收合计不符');
  }
  return splits;
}

export function returnEvents(plans: (Balance & Pick<PlanInput, 'notify' | 'due' | 'description'>)[], now: Date) {
  const day = ymd(now);
  return plans.flatMap(plan => {
    const left = outstanding(plan);
    if (!plan.notify || plan.due > day || left <= 0) return [];
    const targetDate = fromYmd(plan.due);
    const days = daysBetween(targetDate, now);
    return [{
      type: 'return_due', refId: plan.id, fireDate: now, targetDate,
      title: (days ? '回款逾期 ' + days + ' 天' : '今天应回款') + ' · 待收 ¥' + (left / 100).toFixed(2),
      body: plan.date + ' ' + plan.description.slice(0, 32) + (plan.destination ? ' · ' + plan.destination : '') +
        '\n应回 ¥' + (plan.expected / 100).toFixed(2) + '，已匹配 ¥' + ((plan.expected - left) / 100).toFixed(2) + '，请核对到账。',
    }];
  });
}

export async function collectReturnReminders(now = today()) {
  const plans = await prisma.returnPlan.findMany({
    where: { notify: true, due: { lte: ymd(now) } }, include: { allocations: true },
  });
  const closed = lossDates(await prisma.appSetting.findMany(lossQuery));
  return returnEvents(plans.filter(p => !closed.has(p.id)), now);
}
