import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, ReturnRule } from '../../generated/prisma/client';
import { addDays, fromYmd, isValidYmd, today, ymd } from '../../lib/dates';
import { prisma } from '../../lib/prisma';
import { estimatedCents } from '../bills/card-spend-tracking';
import { screenshotOverlapKey, unbilledScreenshotFilter } from '../bills/screenshot-reconcile';
import { account, fingerprint, normalize, planInput } from './ledger';
import { paymentIndex, paymentQuery, ruleFields, type ReturnDefault } from './payment';

type PaymentRule = ReturnRule & ReturnDefault;

export const ruleInput = z.object({
  ...ruleFields.shape,
  keyword: z.string().trim().min(1, '请填写标题关键词').max(80)
    .refine(s => normalize(s).length <= 320 && /[\p{L}\p{N}]/u.test(normalize(s)), '请填写有效商户名或交易关键词'),
  days: z.int().min(0).max(3650),
  destination: account.default(''),
  billFrom: z.string().refine(isValidYmd, '请填写有效的开始日期').nullable().default(null),
}).refine(r => (r.basis === 'custom') === !!r.customExpected, '请核对自定义回款金额')
  .transform(rule => ({ ...rule, normalized: normalize(rule.keyword) }));

export const ruleOrder = { id: 'asc' } as const;

export function matchTitle(title: string, rules: PaymentRule[]) {
  const text = normalize(title);
  let best: PaymentRule | undefined;
  for (const rule of rules) {
    if (text.includes(rule.normalized) && (!best || rule.normalized.length > best.normalized.length)) best = rule;
  }
  return best;
}

type Transaction = {
  transactionDate: Date | null; description: string; currency: string; amount: number | Prisma.Decimal;
  cardId: number | null; bankName: string; cardLast4: string | null;
  card: { displayLast4: string; nickname: string | null } | null;
  billId: number | null; statementMailLogId: number | null; screenshot: boolean;
};

export function billIdentity(row: Transaction) {
  const tail = row.card?.displayLast4 || row.cardLast4 || '----';
  const description = normalize(row.description);
  return JSON.stringify([row.bankName, row.cardId ?? tail, screenshotOverlapKey({ ...row, description })]);
}
export const billKey = (identity: string, n: number) => createHash('sha256').update(identity + ':' + n).digest('hex');

// 账单、日账单和已核对截图可能描述同一笔。各来源按出现次序取并集，保留真实同日同额的多笔。
export function billCandidates(rows: Transaction[], rules: PaymentRule[], day: string) {
  const occurrences = new Map<string, number>();
  const candidates = new Map<string, z.infer<typeof planInput>>();
  for (const row of rows) {
    if (!row.transactionDate || row.currency !== 'CNY') continue;
    const text = normalize(row.description);
    const rule = matchTitle(text, rules);
    if (!rule?.billFrom || /退款|退货|撤销|冲正|退回|退费|入账返还/.test(text)) continue;
    const amount = estimatedCents({ description: text, amount: Number(row.amount) });
    if (amount <= 0) continue;
    const date = ymd(row.transactionDate);
    if (date < rule.billFrom || date > day) continue;
    const tail = row.card?.displayLast4 || row.cardLast4 || '----';
    const source = row.bankName + '（' + tail + '）' + (row.card?.nickname ? ' · ' + row.card.nickname.trim() : '');
    const identity = billIdentity(row);
    const origin = row.billId != null || row.statementMailLogId != null ? 'bill' : row.screenshot ? 'screen' : 'daily';
    const n = (occurrences.get(origin + identity) ?? 0) + 1;
    occurrences.set(origin + identity, n);
    const key = billKey(identity, n);
    if (candidates.has(key)) continue;
    const suffix = n > 1 ? ' · 第' + n + '笔' : '';
    const description = row.description.trim().replace(/(?:\d[ -]?){12,}/g, s => '尾号' + s.replace(/\D/g, '').slice(-4));
    const plan = planInput.safeParse({
      description: description.slice(0, 120 - suffix.length) + suffix,
      date, amount, expected: rule.basis === 'custom' ? rule.customExpected : amount,
      source: source.slice(0, 80), destination: rule.destination,
      due: ymd(addDays(row.transactionDate, rule.days)), notify: true,
    });
    if (plan.success) candidates.set(key, plan.data);
  }
  return candidates;
}

export async function registerBillPlans(tx: Prisma.TransactionClient) {
  const rules = await tx.returnRule.findMany({ orderBy: ruleOrder });
  const start = rules.flatMap(r => r.billFrom ? [r.billFrom] : []).sort()[0];
  const now = today();
  if (!start || start > ymd(now)) return 0;
  const transactions = await tx.billTransaction.findMany({
    where: { currency: 'CNY', amount: { gt: 0 }, transactionDate: { gte: fromYmd(start), lt: addDays(now, 1) },
      OR: [{ billId: { not: null } }, { statementMailLog: { bills: { some: {} } } },
        { dailyMailLogId: { not: null } }, unbilledScreenshotFilter] },
    select: { bankName: true, cardId: true, cardLast4: true, transactionDate: true, currency: true,
      amount: true, description: true, screenshot: true, billId: true, statementMailLogId: true,
      card: { select: { displayLast4: true, nickname: true } } },
    orderBy: [{ transactionDate: 'asc' }, { id: 'asc' }],
  });
  if (!transactions.length) return 0;
  const meta = paymentIndex(await tx.appSetting.findMany(paymentQuery('rule')));
  const candidates = billCandidates(transactions, rules.map(r => ({ ...r, ...meta.rule.get(r.id) })), ymd(now));
  if (!candidates.size) return 0;
  const matched = await tx.returnBillMatch.findMany({ where: { key: { in: [...candidates.keys()] } }, select: { key: true } });
  for (const { key } of matched) candidates.delete(key);
  if (!candidates.size) return 0;

  // 手填或截图已先登记时保留原金额、收款卡和日期，不重复创建。
  const existing = await tx.returnPlan.findMany({
    where: { date: { gte: start } },
    select: { date: true, amount: true, description: true, source: true },
  });
  const signature = (p: typeof existing[number]) => screenshotOverlapKey({
    cardId: null, currency: 'CNY', transactionDate: fromYmd(p.date),
    description: normalize(p.description), amount: p.amount / 100,
  });
  const sources = new Map<string, string[]>();
  for (const plan of existing) {
    const key = signature(plan);
    sources.set(key, [...(sources.get(key) ?? []), normalize(plan.source.split(' · ')[0])]);
  }
  let created = 0;
  for (const [key, plan] of candidates) {
    const prior = sources.get(signature(plan));
    const source = normalize(plan.source.split(' · ')[0]);
    if (prior?.some(s => !s || source === s || (/^尾号\d{4}$/.test(s) && source.endsWith('(' + s.slice(-4) + ')')))) continue;
    await tx.returnPlan.create({ data: { ...plan, fingerprint: fingerprint(plan), billMatch: { create: { key } } } });
    sources.set(signature(plan), [...(prior ?? []), source]);
    created++;
  }
  return created;
}

export async function syncReturnBills() {
  try {
    await prisma.$transaction(registerBillPlans, { isolationLevel: 'Serializable', timeout: 15000 });
  } catch {
    console.error('[job] 账单回款识别失败，下次同步时重试');
  }
}
