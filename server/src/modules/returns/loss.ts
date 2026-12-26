import type { Prisma } from '../../generated/prisma/client';
import { ApiError } from '../../lib/errors';

export const lossPrefix = 'nas.spend.v1.loss.';
export const lossQuery = { where: { key: { startsWith: lossPrefix } }, select: { key: true, value: true } };
export function lossDates(rows: { key: string; value: string }[]) {
  return new Map(rows.map(r => [Number(r.key.slice(lossPrefix.length)), r.value]));
}
export async function guardOpen(tx: Prisma.TransactionClient, ids: number[]) {
  if (ids.length && (await tx.appSetting.findMany({ where: { key: { in: ids.map(id => lossPrefix + id) } } })).length) {
    throw new ApiError(409, '消费已结损，请先撤销结损再修改消费或到账记录');
  }
}
