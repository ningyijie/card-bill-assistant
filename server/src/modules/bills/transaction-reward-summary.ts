import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client';
import { addDays, dayOf, fromYmd, lastDayOfMonth, monthParts, ymd } from '../../lib/dates';
import { prisma } from '../../lib/prisma';
import { screenshotOverlapKey } from './screenshot-reconcile';
import { transactionReward, type TransactionRewardKind } from './transaction-rewards';

export const visibleTransactionSources = {
  OR: [{ statementMailLogId: null }, { statementMailLog: { bills: { some: {} } } }],
} satisfies Prisma.BillTransactionWhereInput;

const columns = {
  cardId: true, bankName: true, cardLast4: true, currency: true, description: true, transactionDate: true,
  amount: true, screenshot: true, card: { select: { nickname: true, displayLast4: true } },
} satisfies Prisma.BillTransactionSelect;
type TransactionRewardRow = Prisma.BillTransactionGetPayload<{ select: typeof columns }>;

export type BillRewardEntry = { key: string; cardKey: string; cardId: number | null; date: string; description: string;
  amount: number; currency: string; kind: TransactionRewardKind };

export function canLinkSaving(entry: BillRewardEntry): entry is BillRewardEntry & { cardId: number } {
  return entry.cardId != null && entry.currency === 'CNY' && entry.amount > 0;
}

function totals() {
  return { cashback: 0, cardCredit: 0 };
}

function toAmounts({ cashback, cardCredit }: ReturnType<typeof totals>) {
  return { cashback: cashback / 100, cardCredit: cardCredit / 100 };
}

function summarizeBillRewards(rows: TransactionRewardRow[]) {
  const importedRewards = new Map<string, number>();
  for (const row of rows) {
    if (row.screenshot || row.cardId == null || !transactionReward(row.description, Number(row.amount))) continue;
    const key = screenshotOverlapKey(row);
    importedRewards.set(key, (importedRewards.get(key) ?? 0) + 1);
  }

  const currencies = new Map<string, ReturnType<typeof totals>>();
  const cards = new Map<string, { cardId: number | null; bankName: string; cardLast4: string | null; nickname: string | null;
    currency: string; totals: ReturnType<typeof totals> }>();
  const rewardEntries: BillRewardEntry[] = [];
  const rewardOccurrences = new Map<string, number>();
  for (const row of rows) {
    const reward = transactionReward(row.description, Number(row.amount));
    if (!reward) continue;
    if (row.screenshot && row.cardId != null) {
      const key = screenshotOverlapKey(row);
      const duplicates = importedRewards.get(key) ?? 0;
      if (duplicates > 0) {
        importedRewards.set(key, duplicates - 1);
        continue;
      }
    }
    const key = JSON.stringify([row.cardId ?? [row.bankName, row.cardLast4], row.currency]);
    if (row.transactionDate) {
      const identity = screenshotOverlapKey(row);
      const occurrence = (rewardOccurrences.get(identity) ?? 0) + 1;
      rewardOccurrences.set(identity, occurrence);
      // 邮件账单替换截图后仍使用同一个关联键，重刷账单无需重新关联。
      const entryKey = createHash('sha256').update(JSON.stringify([identity, occurrence])).digest('hex');
      rewardEntries.push({ key: entryKey, cardKey: key, cardId: row.cardId, date: ymd(row.transactionDate),
        description: row.description, amount: reward.cents / 100, kind: reward.kind, currency: row.currency });
    }
    const currency = currencies.get(row.currency) ?? totals();
    currencies.set(row.currency, currency);
    const card = cards.get(key) ?? { cardId: row.cardId, bankName: row.bankName, cardLast4: row.card?.displayLast4 ?? row.cardLast4,
      nickname: row.card?.nickname ?? null, currency: row.currency, totals: totals() };
    cards.set(key, card);
    for (const sum of [currency, card.totals]) {
      if (reward.kind === 'cashback') sum.cashback += reward.cents;
      else sum.cardCredit += reward.cents;
    }
  }
  return { currencies: [...currencies].map(([currency, sum]) => ({ currency, ...toAmounts(sum) })),
    cards: [...cards].map(([key, { totals: sum, ...card }]) => ({ key, ...card, ...toAmounts(sum) })), rewardEntries };
}

export function transactionMonthRange(month: string) {
  const [year, monthNumber] = month.split('-').map(Number);
  const last = fromYmd(`${month}-${lastDayOfMonth(year, monthNumber)}`);
  return { gte: fromYmd(`${month}-01`), lt: addDays(last, 1) };
}

export async function loadMonthlyBillRewards(month: string) {
  const rows = await prisma.billTransaction.findMany({
    where: { ...visibleTransactionSources, screenshotExcluded: false, transactionDate: transactionMonthRange(month) },
    select: columns,
  });
  return summarizeBillRewards(rows);
}

export async function loadNeighboringBillRewards(month: string, cardIds: number[]) {
  if (!cardIds.length) return [];
  const current = transactionMonthRange(month);
  const previousEnd = addDays(current.gte, -1);
  const next = monthParts(current.lt);
  const rows = await prisma.billTransaction.findMany({
    where: { screenshotExcluded: false, AND: [visibleTransactionSources, { OR: [
      { transactionDate: { gte: addDays(previousEnd, 1 - dayOf(previousEnd)), lt: current.gte } },
      { transactionDate: { gte: current.lt, lt: addDays(current.lt, lastDayOfMonth(next.year, next.month)) } },
    ] }],
      currency: 'CNY', amount: { lt: 0 }, cardId: { in: cardIds } },
    select: columns,
  });
  return summarizeBillRewards(rows).rewardEntries;
}

// 一次读取统计区间和两侧相邻月份，按月复用同一套邮件/截图去重键。
export async function rewardMonths(first: string, last: string) {
  const start = transactionMonthRange(first).gte;
  const next = transactionMonthRange(last).lt;
  const prev = addDays(start, -1);
  const range = { gte: addDays(prev, 1 - dayOf(prev)), lt: transactionMonthRange(ymd(next).slice(0, 7)).lt };
  const rows = await prisma.billTransaction.findMany({
    where: { ...visibleTransactionSources, screenshotExcluded: false, transactionDate: range, currency: 'CNY' },
    select: columns,
  });
  const buckets = new Map<string, TransactionRewardRow[]>();
  for (const row of rows) {
    if (!row.transactionDate) continue;
    const month = ymd(row.transactionDate).slice(0, 7);
    const bucket = buckets.get(month) ?? [];
    bucket.push(row);
    buckets.set(month, bucket);
  }
  return new Map([...buckets].map(([month, items]) => [month, summarizeBillRewards(items)]));
}
