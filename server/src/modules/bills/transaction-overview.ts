import type { Prisma } from '../../generated/prisma/client';
import { addDays, fromYmd, lastDayOfMonth } from '../../lib/dates';
import { prisma } from '../../lib/prisma';
import { estimatedCents } from './card-spend-tracking';
import { screenshotOverlapKey } from './screenshot-reconcile';
import { transactionReward } from './transaction-rewards';

export const visibleTransactionSources = {
  OR: [{ statementMailLogId: null }, { statementMailLog: { bills: { some: {} } } }],
} satisfies Prisma.BillTransactionWhereInput;

const columns = {
  cardId: true, bankName: true, cardLast4: true, currency: true, description: true, transactionDate: true,
  amount: true, screenshot: true, card: { select: { nickname: true, displayLast4: true } },
} satisfies Prisma.BillTransactionSelect;
type TransactionForOverview = Prisma.BillTransactionGetPayload<{ select: typeof columns }>;

function totals() {
  return { transactions: 0, purchaseCount: 0, spending: 0, refunds: 0, cashback: 0, cardCredit: 0 };
}

function toAmounts(total: ReturnType<typeof totals>) {
  const { spending, refunds, cashback, cardCredit } = total;
  return { ...total, spending: spending / 100, refunds: refunds / 100,
    cashback: cashback / 100, cardCredit: cardCredit / 100, net: (spending - refunds - cashback - cardCredit) / 100 };
}

export function summarizeMonthlyTransactions(rows: TransactionForOverview[]) {
  const importedRewards = new Map<string, number>();
  for (const row of rows) {
    if (row.screenshot || row.cardId == null || !transactionReward(row.description, Number(row.amount))) continue;
    const key = screenshotOverlapKey(row);
    importedRewards.set(key, (importedRewards.get(key) ?? 0) + 1);
  }

  const currencies = new Map<string, ReturnType<typeof totals>>();
  const cards = new Map<string, { cardId: number | null; bankName: string; cardLast4: string | null; nickname: string | null;
    currency: string; totals: ReturnType<typeof totals> }>();
  for (const row of rows) {
    const amount = Number(row.amount);
    const reward = transactionReward(row.description, amount);
    if (row.screenshot && row.cardId != null && reward) {
      const key = screenshotOverlapKey(row);
      const duplicates = importedRewards.get(key) ?? 0;
      if (duplicates > 0) {
        importedRewards.set(key, duplicates - 1);
        continue;
      }
    }
    const spend = reward ? 0 : estimatedCents({ amount, description: row.description });
    const currency = currencies.get(row.currency) ?? totals();
    currencies.set(row.currency, currency);
    const key = JSON.stringify([row.cardId ?? [row.bankName, row.cardLast4], row.currency]);
    const card = cards.get(key) ?? { cardId: row.cardId, bankName: row.bankName, cardLast4: row.card?.displayLast4 ?? row.cardLast4,
      nickname: row.card?.nickname ?? null, currency: row.currency, totals: totals() };
    cards.set(key, card);
    for (const sum of [currency, card.totals]) {
      sum.transactions++;
      if (spend > 0) {
        sum.purchaseCount++;
        sum.spending += spend;
      }
      if (spend < 0) sum.refunds -= spend;
      if (reward?.kind === 'cashback') sum.cashback += reward.cents;
      if (reward?.kind === 'card_credit') sum.cardCredit += reward.cents;
    }
  }
  return { currencies: [...currencies].map(([currency, sum]) => ({ currency, ...toAmounts(sum) })),
    cards: [...cards].map(([key, { totals: sum, ...card }]) => ({ key, ...card, ...toAmounts(sum) })) };
}

export function transactionMonthRange(month: string) {
  const [year, monthNumber] = month.split('-').map(Number);
  const last = fromYmd(`${month}-${lastDayOfMonth(year, monthNumber)}`);
  return { gte: fromYmd(`${month}-01`), lt: addDays(last, 1) };
}

export async function loadMonthlyTransactionOverview(month: string) {
  const rows = await prisma.billTransaction.findMany({
    where: { ...visibleTransactionSources, transactionDate: transactionMonthRange(month) },
    select: columns,
  });
  return summarizeMonthlyTransactions(rows);
}
