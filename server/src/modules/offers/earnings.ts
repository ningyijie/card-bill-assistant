import { prisma } from '../../lib/prisma';
import { periodOf, today } from '../../lib/dates';
import { loadAnnualFeeTracking } from '../bills/annual-fee-tracking';
import { rewardMonths } from '../bills/transaction-reward-summary';
import { summarizeMonthlyBenefitSavings } from './monthly-benefit-savings';
import { paymentSavings } from './payment-savings';

export async function earnings(year: string, now = today()) {
  const first = year + '-01';
  const last = year === periodOf(now).slice(0, 4) ? periodOf(now) : year + '-12';
  const [months, records, fees, payments] = await Promise.all([
    rewardMonths(first, last),
    prisma.cardOfferSaving.findMany({ where: { month: { gte: first, lte: last } },
      select: { month: true, offerId: true, cardId: true, amount: true, billRewardKeys: true,
        offer: { select: { title: true } }, card: { select: { id: true, bankName: true, nickname: true, displayLast4: true } } } }),
    loadAnnualFeeTracking(),
    paymentSavings(first, last),
  ]);
  const entries = [...months.values()].flatMap(r => r.rewardEntries);
  return Array.from({ length: Number(last.slice(5)) }, (_, index) => {
    const month = year + '-' + String(index + 1).padStart(2, '0');
    const nearby = entries.filter(entry => {
      const offset = (Number(entry.date.slice(0,4)) - Number(year)) * 12 + Number(entry.date.slice(5,7)) - index - 1;
      return Math.abs(offset) <= 1;
    });
    const { cardSavings } = summarizeMonthlyBenefitSavings(month, [], months.get(month)?.cards ?? [],
      records.filter(row => row.month === month), nearby, payments);
    return { month, cardSavings, fees: fees.filter(f => f.currency === 'CNY' && f.date.startsWith(month))
      .map(f => ({ cardId: f.cardId, amount: f.status === 'refunded' ? 0 : f.remainingAmount })) };
  });
}
