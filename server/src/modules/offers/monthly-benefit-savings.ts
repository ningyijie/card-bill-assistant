import type { Prisma } from '../../generated/prisma/client';
import { canLinkSaving, type BillRewardEntry, type loadMonthlyBillRewards } from '../bills/transaction-reward-summary';
import { rewardOverlapDescription } from '../bills/transaction-rewards';

type Card = { id: number; bankName: string; nickname: string | null; displayLast4: string };
type Saving = { offerId: number; cardId: number; card: Card; offer: { title: string };
  amount: Prisma.Decimal; billRewardKeys: Prisma.JsonValue };
type BillCredits = Awaited<ReturnType<typeof loadMonthlyBillRewards>>['cards'];
type CardSavings = Pick<BillCredits[number], 'key' | 'cardId' | 'bankName' | 'nickname' | 'cardLast4' | 'currency' | 'cashback' | 'cardCredit'>
  & { manual: number; pending: number };

const cents = (amount: number) => Math.round(amount * 100);
const cardSavingsKey = (cardId: number) => JSON.stringify([cardId, 'CNY']);
const savingTitleKey = (saving: Saving) => JSON.stringify([saving.cardId, rewardOverlapDescription(saving.offer.title)]);

function reconcileSaving(month: string, saving: Saving, billRewards: BillRewardEntry[], uniqueTitle: boolean) {
  const amount = cents(Number(saving.amount));
  const keys = Array.isArray(saving.billRewardKeys) ? saving.billRewardKeys.filter((key): key is string => typeof key === 'string') : null;
  const billByKey = new Map(billRewards.map((entry) => [entry.key, entry]));
  let covered = 0;
  let needsReview = false;
  if (keys !== null) {
    const linked = [...new Set(keys)].map((key) => billByKey.get(key));
    covered = linked.reduce((total, entry) => total + cents(entry?.amount ?? 0), 0);
    needsReview = covered < amount && linked.some((entry) => entry === undefined);
  } else if (amount > 0) {
    const title = rewardOverlapDescription(saving.offer.title);
    const exact = billRewards.filter((entry) => cents(entry.amount) === amount && rewardOverlapDescription(entry.description) === title);
    if (uniqueTitle && exact.length === 1 && exact[0].date.startsWith(month)) covered = amount;
    else needsReview = billRewards.some((entry) => entry.date.startsWith(month) || cents(entry.amount) === amount);
  }
  const remaining = Math.max(0, amount - covered);
  return { amount: amount / 100, billRewardKeys: keys, countedAmount: needsReview ? 0 : remaining / 100,
    matchedAmount: (amount - remaining) / 100, pendingAmount: needsReview ? remaining / 100 : 0 };
}

export function summarizeMonthlyBenefitSavings(month: string, cards: Card[], billCredits: BillCredits, records: Saving[],
  billRewards: BillRewardEntry[]) {
  const totals = new Map<string, CardSavings>();
  const addCard = (card: Card) => {
    const key = cardSavingsKey(card.id);
    if (!totals.has(key)) totals.set(key, { key, cardId: card.id, bankName: card.bankName, nickname: card.nickname,
      cardLast4: card.displayLast4, currency: 'CNY', cashback: 0, cardCredit: 0, manual: 0, pending: 0 });
    return totals.get(key)!;
  };
  for (const credit of billCredits) {
    const { key, cardId, bankName, nickname, cardLast4, currency, cashback, cardCredit } = credit;
    totals.set(key, { key, cardId, bankName, nickname, cardLast4, currency, cashback, cardCredit, manual: 0, pending: 0 });
  }
  for (const card of cards) addCard(card);

  const rewardsByCard = new Map<number, BillRewardEntry[]>();
  for (const reward of billRewards) {
    if (!canLinkSaving(reward)) continue;
    const group = rewardsByCard.get(reward.cardId) ?? [];
    group.push(reward);
    rewardsByCard.set(reward.cardId, group);
  }
  const titleCounts = new Map<string, number>();
  for (const row of records) {
    const key = savingTitleKey(row);
    titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
  }
  const savings = records.map((row) => {
    const saving = { ...row, ...reconcileSaving(month, row, rewardsByCard.get(row.cardId) ?? [], titleCounts.get(savingTitleKey(row)) === 1) };
    const card = addCard(row.card);
    card.manual += cents(saving.countedAmount);
    card.pending += cents(saving.pendingAmount);
    return saving;
  });
  const cardSavings = [...totals.values()].map(({ manual, pending, ...row }) => ({
    ...row, manual: manual / 100, pending: pending / 100, total: (cents(row.cashback) + cents(row.cardCredit) + manual) / 100,
  })).sort((first, second) => second.total - first.total || first.bankName.localeCompare(second.bankName, 'zh-CN'));
  // 月末提醒与页面使用同一份逐卡净额，外币单列，不折算成人民币。
  const total = cardSavings.reduce((sum, row) => row.currency === 'CNY' ? sum + cents(row.total) : sum, 0) / 100;
  return { savings, cardSavings, total };
}
