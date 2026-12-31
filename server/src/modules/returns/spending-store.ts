import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client';
import { prisma } from '../../lib/prisma';
import { fromYmd, ymd, isValidYmd, addDays, monthParts } from '../../lib/dates';
import { ApiError, MAX_INT32 } from '../../lib/errors';
import { visibleTransactionSources, transactionMonthRange } from '../bills/transaction-reward-summary';
import { billIdentity, billKey } from './rules';
import { account, normalize } from './ledger';
import { lossDates, lossQuery } from './loss';
import { digest, kinds, spendingReport, type Movement, type Correction } from './spending';

const debit = 'nas.spend.v1.debit.';
const correction = 'nas.spend.v1.change.';
const safe = (s: string) => !/[\p{Cc}\\"]|\d{12,}/u.test(s.normalize('NFKC').replace(/[\s-]/g, ''));
export const debitRows = z.array(z.object({
  date: z.string().refine(d => isValidYmd(d) && d <= ymd(), '请核对流水日期'),
  account: account.refine(s => !!s && safe(s), '请使用储蓄卡简称与尾号'),
  description: z.string().trim().min(1).max(80).refine(safe, '请勿填写完整卡号或流水号'),
  amount: z.int().min(-MAX_INT32).max(MAX_INT32).refine(n => n !== 0),
})).min(1).max(2000);
type Debit = z.infer<typeof debitRows>[number];
const encode = (r: Debit) => JSON.stringify([r.account, r.description, r.amount]);
const identity = (r: Debit) => digest([r.date, normalize(r.account), normalize(r.description), r.amount]);

// 每条流水独立保存。短字段总长限制在 AppSetting 的 191 字符内，不保留上传文件。
export async function importDebit(tx: Prisma.TransactionClient, rows: Debit[]) {
  const unique = new Map(rows.map(r => [debit + r.date + '.' + identity(r), encode(r)]));
  const data = Array.from(unique, ([key, value]) => ({ key, value }));
  const result = await tx.appSetting.createMany({ data, skipDuplicates: true });
  return { added: result.count, skipped: rows.length - result.count };
}
export const changeInput = z.object({
  key: z.string().regex(/^[cd][a-f0-9]{64}$/),
  kind: z.enum(kinds).nullable(), planId: z.int().positive().optional(),
  category: z.string().trim().min(1).max(16).optional(),
}).refine(r => !r.planId || r.kind === 'advance');

export async function changeMovement(tx: Prisma.TransactionClient, input: z.infer<typeof changeInput>, row: ReturnType<typeof spendingReport>['rows'][number]) {
  const { kind, planId, category } = input;
  const key = correction + input.key;
  if (!kind) return tx.appSetting.deleteMany({ where: { key } });
  if ((['income', 'refund'].includes(kind) && row.amount > 0) || (['advance', 'spend'].includes(kind) && row.amount < 0)) {
    throw new ApiError(400, '分类不符合收支方向');
  }
  if (planId) {
    if (!row.candidates.includes(planId)) throw new ApiError(409, '请核对垫资日期和实付金额');
    const others = await tx.appSetting.findMany({ where: { key: { startsWith: correction } } });
    if (others.some(r => r.key !== key && JSON.parse(r.value).planId === planId)) throw new ApiError(409, '该消费已关联其他流水，请先取消原关联');
  }
  const value = JSON.stringify({ kind, planId, category });
  await tx.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export async function removeDebit(tx: Prisma.TransactionClient, key: string, date: string) {
  const result = await tx.appSetting.deleteMany({ where: { key: debit + date + '.' + key.slice(1) } });
  if (!result.count) throw new ApiError(409, '流水已变化，请刷新');
  await tx.appSetting.deleteMany({ where: { key: correction + key } });
}

export async function loadSpending(month: string, db: Prisma.TransactionClient = prisma, count: 6 | 12 = 6) {
  const last = fromYmd(month + '-01');
  const months = Array.from({ length: count }, (_, i) => {
    const part = monthParts(last, i - count + 1);
    return part.year + '-' + String(part.month).padStart(2, '0');
  });
  const start = addDays(fromYmd(months[0] + '-01'), -93);
  const end = addDays(transactionMonthRange(month).lt, 93);
  const [bills, entries, overrides, plans, losses] = await Promise.all([
    db.billTransaction.findMany({
      where: { ...visibleTransactionSources, currency: 'CNY', screenshotExcluded: false, transactionDate: { gte: start, lt: end } },
      select: { bankName: true, cardId: true, cardLast4: true, currency: true, amount: true, description: true,
        transactionDate: true, billId: true, statementMailLogId: true, screenshot: true, card: { select: { displayLast4: true, nickname: true } } },
      orderBy: [{ screenshot: 'asc' }, { id: 'asc' }],
    }),
    db.appSetting.findMany({ where: { key: { gte: debit + ymd(start), lt: debit + ymd(end) } } }),
    db.appSetting.findMany({ where: { key: { startsWith: correction } } }),
    db.returnPlan.findMany({ select: { id: true, source: true, date: true, description: true, amount: true, expected: true,
      billMatch: { select: { key: true } }, allocations: { select: { amount: true, receipt: { select: { date: true } } } } } }),
    db.appSetting.findMany(lossQuery),
  ]);
  const rows: Movement[] = entries.map(({ key, value }) => {
    const [account, description, amount] = JSON.parse(value);
    return { key: 'd' + key.slice(-64), type: 'debit', account, description, amount, date: key.slice(debit.length, debit.length + 10) };
  });
  const seen = new Set<string>();
  const occurrences = new Map<string, number>();
  for (const bill of bills) {
    if (!bill.transactionDate || !Number(bill.amount)) continue;
    const last4 = bill.card?.displayLast4 || bill.cardLast4 || '----';
    const name = bill.bankName + '（' + last4 + '）';
    const fingerprint = billIdentity(bill);
    const origin = (bill.billId != null || bill.statementMailLogId != null ? 'bill' : bill.screenshot ? 'screen' : 'daily') + fingerprint;
    const n = (occurrences.get(origin) ?? 0) + 1;
    occurrences.set(origin, n);
    const key = 'c' + billKey(fingerprint, n);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ key, type: 'credit', account: name + (bill.card?.nickname ? ' · ' + bill.card.nickname : ''),
      description: bill.description, amount: Math.round(Number(bill.amount) * 100), date: ymd(bill.transactionDate) });
  }
  const corrections = new Map<string, Correction>(overrides.map(r => [r.key.slice(correction.length), JSON.parse(r.value)]));
  const closed = lossDates(losses);
  return spendingReport(months, rows, plans.map(({ allocations, billMatch, ...plan }) => {
    const received = allocations.reduce((n, a) => n + a.amount, 0);
    return { ...plan, received, closed: closed.get(plan.id), billKey: billMatch?.key,
      settled: received === plan.expected ? allocations.map(a => a.receipt.date).sort().pop() : undefined };
  }), corrections);
}
