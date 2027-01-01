import type { Prisma } from '../../generated/prisma/client';
import { ApiError } from '../../lib/errors';
import { allocate, compatibleDestinations, fingerprint, orderFingerprint, storedOrderKey, outstanding, type PlanInput, type ReceiptInput } from './ledger';
import { guardOpen } from './loss';
import { savePayment } from './payment';

type Tx = Prisma.TransactionClient;

export async function savePlan(tx: Tx, row: PlanInput, id?: number) {
  const { captureRef: _ref, orderKey, basis, gross, discountLabel, saving, ...fields } = row;
  const meta = gross || basis ? { basis, gross, discountLabel, saving } : undefined;
  const original = fingerprint(row);
  const data = { ...fields, fingerprint: original };
  if (!id) {
    if (orderKey) {
      if (await tx.returnPlan.findUnique({ where: { fingerprint: original }, select: { id: true } })) {
        throw new ApiError(409, '已有相同的消费记录，请核对后再保存');
      }
      data.fingerprint = orderFingerprint(orderKey);
      if (await tx.returnPlan.findUnique({ where: { fingerprint: data.fingerprint }, select: { id: true } })) {
        throw new ApiError(409, '该订单已登记，请刷新并核对原消费记录');
      }
    }
    const created = await tx.returnPlan.create({ data });
    if (meta) await savePayment(tx, 'plan', created.id, meta);
    return created.id;
  }
  await guardOpen(tx, [id]);
  const allocations = await tx.returnAllocation.findMany({ where: { planId: id }, include: { receipt: true } });
  if (outstanding({ expected: row.expected, allocations }) < 0 ||
    allocations.some(a => a.receipt.date < row.date || !compatibleDestinations([a.receipt.destination, row.destination]))) {
    throw new ApiError(409, '修改与已匹配回款冲突，请先在到账流水中解除匹配');
  }
  const prior = await tx.returnPlan.findUnique({ where: { id }, select: { fingerprint: true } });
  if (prior && storedOrderKey(prior.fingerprint)) data.fingerprint = prior.fingerprint;
  await tx.returnPlan.update({ where: { id }, data });
  await savePayment(tx, 'plan', id, meta);
  return id;
}

export async function clearLinks(tx: Tx, receiptId: number) {
  const links = await tx.returnAllocation.findMany({ where: { receiptId }, select: { planId: true } });
  await guardOpen(tx, links.map(a => a.planId));
  await tx.returnAllocation.deleteMany({ where: { receiptId } });
}

export async function saveReceipt(tx: Tx, row: ReceiptInput, id?: number) {
  const { planIds, planBalances: _balances, unassignedPlanIds: _unassigned, matchDays: _matchDays, captureRef: _ref, ...fields } = row;
  if (id) await clearLinks(tx, id);
  await guardOpen(tx, planIds);
  const plans = planIds.length ? await tx.returnPlan.findMany({ where: { id: { in: planIds } }, include: { allocations: true } }) : [];
  const links = allocate(row, plans);
  const data = { ...fields, fingerprint: fingerprint(row) };
  const receipt = id ? await tx.returnReceipt.update({ where: { id }, data }) : await tx.returnReceipt.create({ data });
  if (links.length) await tx.returnAllocation.createMany({ data: links.map(link => ({ ...link, receiptId: receipt.id })) });
}
