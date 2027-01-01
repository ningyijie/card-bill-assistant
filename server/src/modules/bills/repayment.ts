import type { Bill, Prisma } from '../../generated/prisma/client';
import { ApiError } from '../../lib/errors';
import { reconcileUnfinishedPlaceholderCards } from '../../lib/card-placeholders';
import { recomputePrimary } from '../../lib/card-groups';

export async function markRepayment(
  db: Prisma.TransactionClient,
  bill: Bill,
  input: { action: 'unpaid' | 'partial' | 'full'; paidAmount?: number },
) {
  const { id } = bill;
  const amount = bill.amount != null ? Number(bill.amount) : null;
  const now = new Date();
  let settled = false;

  if (input.action === 'unpaid') {
    await db.bill.update({
      where: { id },
      data: { paidStatus: 'unpaid', paidAt: null, paidAmount: null },
    });
  } else if (input.action === 'full' || (input.paidAmount != null && amount != null && input.paidAmount >= amount)) {
    // full，或 partial 金额 ≥ 应还金额时自动升级为全部结清（金额未知无法比较时按 partial 存）
    await db.bill.update({
      where: { id },
      data: { paidStatus: 'paid', paidAt: now, paidAmount: amount },
    });
    settled = true;
  } else {
    if (input.paidAmount == null) throw new ApiError(400, '部分已还需填写已还金额');
    if (!Number.isFinite(input.paidAmount) || input.paidAmount < 0) throw new ApiError(400, '已还金额须为非负数');
    if (input.paidAmount === 0) {
      await db.bill.update({
        where: { id },
        data: { paidStatus: 'unpaid', paidAt: null, paidAmount: null },
      });
    } else {
      await db.bill.update({
        where: { id },
        data: { paidStatus: 'partial', paidAt: now, paidAmount: input.paidAmount },
      });
    }
  }
  if (settled && typeof db.card?.updateMany === 'function') {
    const ownerCard = await db.card.findUnique({
      where: { id: bill.cardId },
      select: { bankName: true, cardLast4: true, displayLast4: true },
    });
    if (ownerCard && (ownerCard.cardLast4 === '----' || ownerCard.cardLast4 === '0000') && ownerCard.displayLast4 === '----') {
      const reconciled = await reconcileUnfinishedPlaceholderCards(db, { bankNames: [ownerCard.bankName] });
      if (reconciled.hiddenCardIds.length > 0) await recomputePrimary(db);
    }
  }
}
