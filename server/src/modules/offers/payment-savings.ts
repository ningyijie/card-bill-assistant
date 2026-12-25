import { prisma } from '../../lib/prisma';
import { paymentIndex, paymentQuery } from '../returns/payment';
import { normalize } from '../returns/ledger';

type Card = { id: number; bankName: string; nickname: string | null; displayLast4: string };
export type PaymentSaving = { id: number; date: string; label: string; description: string; cents: number;
  card: Card; saving?: 'auto' | 'include' | 'exclude' };

// 回款消费卡允许自由输入。只采用可唯一定位的卡，别名改动不影响银行与尾号的匹配。
export function paymentCard(source: string, cards: Card[]) {
  const label = normalize(source.split(' · ')[0]);
  const matches = cards.filter(c => {
    if (!/^\d{4}$/.test(c.displayLast4)) return false;
    const bank = normalize(c.bankName);
    return label === bank + '(' + c.displayLast4 + ')' || label === bank + c.displayLast4 || label === '尾号' + c.displayLast4;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export async function paymentSavings(first: string, last: string): Promise<PaymentSaving[]> {
  const { plan } = paymentIndex(await prisma.appSetting.findMany(paymentQuery('plan')));
  const ids = [...plan].filter(([, p]) => p.gross).map(([id]) => id);
  if (!ids.length) return [];
  const [rows, cards] = await Promise.all([
    prisma.returnPlan.findMany({ where: { id: { in: ids }, date: { gte: first + '-01', lte: last + '-31' } },
      select: { id: true, source: true, date: true, amount: true, description: true }, orderBy: { id: 'asc' } }),
    prisma.card.findMany({ select: { id: true, bankName: true, nickname: true, displayLast4: true } }),
  ]);
  return rows.flatMap(({ id, source, date, description, amount }) => {
    const meta = plan.get(id);
    const card = paymentCard(source, cards);
    if (!card || !meta?.gross || meta.gross <= amount) return [];
    return [{ id, date, description, card, label: meta.discountLabel || '支付优惠', cents: meta.gross - amount, saving: meta.saving }];
  });
}
