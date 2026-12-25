import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client';
import { MAX_INT32 } from '../../lib/errors';

const basis = z.enum(['gross', 'paid', 'custom']).optional();
const amount = z.int().positive().max(MAX_INT32).optional();
export const paymentFields = z.object({
  basis, gross: amount,
  discountLabel: z.string().trim().max(32).regex(/^[^\p{Cc}]*$/u).optional(),
  saving: z.enum(['auto', 'include', 'exclude']).optional(),
});
export const ruleFields = z.object({ basis, customExpected: amount });
export type Payment = z.infer<typeof paymentFields>;
export type ReturnDefault = z.infer<typeof ruleFields>;

// 跟随消费或规则的事务写入，旧版 NAS 无需改表。没有原价时不能从应回差额推断优惠。
const prefix = 'nas.returns.payment.v1.';
type Kind = 'plan' | 'rule';
export const paymentQuery = (kind?: Kind) => ({
  where: { key: { startsWith: prefix + (kind ? kind + '.' : '') } }, select: { key: true, value: true },
});
export function paymentIndex(rows: { key: string; value: string }[]) {
  const plan = new Map<number, Payment>();
  const rule = new Map<number, ReturnDefault>();
  for (const row of rows) {
    if (!row.key.startsWith(prefix)) continue;
    const [kind, id] = row.key.slice(prefix.length).split('.');
    if (!/^[1-9]\d*$/.test(id)) continue;
    const value: unknown = JSON.parse(row.value);
    if (kind === 'plan') plan.set(Number(id), paymentFields.parse(value));
    if (kind === 'rule') rule.set(Number(id), ruleFields.parse(value));
  }
  return { plan, rule };
}

export async function savePayment(tx: Prisma.TransactionClient, kind: Kind, id: number, meta?: Payment | ReturnDefault) {
  const key = prefix + kind + '.' + id;
  if (!meta) return tx.appSetting.deleteMany({ where: { key } });
  const value = JSON.stringify(meta);
  await tx.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}
