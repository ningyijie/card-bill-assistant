import { z } from 'zod';
import { prisma } from '../../lib/prisma';

export const benefitOrderSchema = z.object({
  order: z.array(z.string().regex(/^(?:[1-9]\d{0,9}|g[a-f0-9]{24}|greward-[1-9]\d{0,9}):[1-9]\d{0,9}$/)).max(2000)
    .refine((items) => new Set(items).size === items.length, '排序中有重复权益'),
}).strict();

// 每项占一个设置，避免单个设置的长度限制。按账号隔离，跨月份沿用。
const prefixOf = (adminId: number) => `offers.progress.${adminId}.`;

export async function benefitOrder(adminId: number) {
  const prefix = prefixOf(adminId);
  const settings = await prisma.appSetting.findMany({ where: { key: { startsWith: prefix } } });
  return settings.sort((a, b) => Number(a.value) - Number(b.value)).map(({ key }) => key.slice(prefix.length));
}

export async function saveBenefitOrder(adminId: number, order: string[]) {
  const prefix = prefixOf(adminId);
  await prisma.$transaction(async (tx) => {
    await tx.appSetting.deleteMany({ where: { key: { startsWith: prefix } } });
    if (order.length) await tx.appSetting.createMany({
      data: order.map((key, index) => ({ key: prefix + key, value: String(index) })),
    });
  });
}
