import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '../generated/prisma/client';
import { ymd } from '../lib/dates';
import { ApiError, asyncHandler, parsePositiveInt } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { allocate, compatibleDestinations, fingerprint, outstanding, planInput, receiptInput, type PlanInput, type ReceiptInput } from '../modules/returns/ledger';
import { requireAuth } from './middleware';
import { registerBillPlans, ruleInput, ruleOrder } from '../modules/returns/rules';

const router = Router();
router.use(requireAuth);

router.get('/', asyncHandler(async (_req, res) => {
  const [plans, receipts, rules] = await prisma.$transaction([
    prisma.returnPlan.findMany({ omit: { fingerprint: true }, include: { billMatch: { select: { planId: true } } }, orderBy: [{ due: 'asc' }, { id: 'asc' }] }),
    prisma.returnReceipt.findMany({ omit: { fingerprint: true }, include: { allocations: true }, orderBy: [{ date: 'desc' }, { id: 'desc' }] }),
    prisma.returnRule.findMany({ orderBy: ruleOrder, omit: { normalized: true } }),
  ]);
  res.json({ plans: plans.map(({ billMatch, ...p }) => ({ ...p, fromBill: !!billMatch })), receipts, rules, today: ymd() });
}));

type Tx = Prisma.TransactionClient;

// 在同一事务内释放旧匹配、重算余额、写入新匹配，防止两台设备同时收齐同一笔。
async function write(fn: (tx: Tx) => Promise<void>) {
  try {
    await prisma.$transaction(fn, { isolationLevel: 'Serializable', timeout: 15000 });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'P2002') throw new ApiError(409, '存在重复记录，本次未保存。若确为不同交易，请在摘要加上时间或流水尾号。');
    if (code === 'P2025' || code === 'P2034' || code === 'P2003') throw new ApiError(409, '记录已变更，请刷新后重新核对');
    throw err;
  }
}

async function savePlan(tx: Tx, row: PlanInput, id?: number) {
  const data = { ...row, fingerprint: fingerprint(row) };
  if (!id) return tx.returnPlan.create({ data });
  const allocations = await tx.returnAllocation.findMany({ where: { planId: id }, include: { receipt: true } });
  if (outstanding({ expected: row.expected, allocations }) < 0 ||
    allocations.some(a => a.receipt.date < row.date || !compatibleDestinations([a.receipt.destination, row.destination]))) {
    throw new ApiError(409, '修改与已匹配回款冲突，请先在到账流水中解除匹配');
  }
  return tx.returnPlan.update({ where: { id }, data });
}

async function saveReceipt(tx: Tx, row: ReceiptInput, id?: number) {
  const { planIds, matchDays: _matchDays, ...fields } = row;
  if (id) await tx.returnAllocation.deleteMany({ where: { receiptId: id } });
  const plans = planIds.length ? await tx.returnPlan.findMany({ where: { id: { in: planIds } }, include: { allocations: true } }) : [];
  const links = allocate(row, plans);
  const data = { ...fields, fingerprint: fingerprint(row) };
  const receipt = id ? await tx.returnReceipt.update({ where: { id }, data }) : await tx.returnReceipt.create({ data });
  if (links.length) await tx.returnAllocation.createMany({ data: links.map(link => ({ ...link, receiptId: receipt.id })) });
}

const saveRule = asyncHandler(async (req, res) => {
  const id = req.params.id == null ? undefined : parsePositiveInt(req.params.id);
  const data = ruleInput.parse(req.body);
  let created = 0;
  await write(async tx => {
    const same = await tx.returnRule.findUnique({ where: { normalized: data.normalized } });
    if (same && same.id !== id) throw new ApiError(409, '已有相同的标题关键词，请修改原规则');
    if (id) await tx.returnRule.update({ where: { id }, data });
    else await tx.returnRule.create({ data });
    if (data.billFrom) created = await registerBillPlans(tx);
  });
  res.json({ created });
});
router.post('/rules', saveRule);
router.put('/rules/:id', saveRule);
router.delete('/rules/:id', asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  await write(async tx => { await tx.returnRule.delete({ where: { id } }); });
  res.json({ ok: true });
}));
router.post('/rules/scan', asyncHandler(async (_req, res) => {
  let created = 0;
  await write(async tx => { created = await registerBillPlans(tx); });
  res.json({ created });
}));

const kind = z.enum(['plans', 'receipts']);
router.post('/:kind', asyncHandler(async (req, res) => {
  if (kind.parse(req.params.kind) === 'plans') {
    const rows = z.array(planInput).min(1).max(100).parse(req.body);
    await write(async tx => { for (const row of rows) await savePlan(tx, row); });
  } else {
    const rows = z.array(receiptInput).min(1).max(100).parse(req.body);
    await write(async tx => { for (const row of rows) await saveReceipt(tx, row); });
  }
  res.status(201).json({ ok: true });
}));

router.put('/:kind/:id', asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  const isPlan = kind.parse(req.params.kind) === 'plans';
  await write(async tx => {
    if (isPlan) await savePlan(tx, planInput.parse(req.body), id);
    else await saveReceipt(tx, receiptInput.parse(req.body), id);
  });
  res.json({ ok: true });
}));

router.delete('/:kind/:id', asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  const isPlan = kind.parse(req.params.kind) === 'plans';
  await write(async tx => {
    if (isPlan) {
      if (await tx.returnAllocation.count({ where: { planId: id } })) throw new ApiError(409, '请先在到账流水中解除匹配');
      await tx.returnPlan.delete({ where: { id } });
    } else await tx.returnReceipt.delete({ where: { id } });
  });
  res.json({ ok: true });
}));

export default router;
