import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '../generated/prisma/client';
import { isValidYm, isValidYmd, ymd } from '../lib/dates';
import { changeInput, changeMovement, debitRows, importDebit, loadSpending, removeDebit } from '../modules/returns/spending-store';
import { guardOpen, lossDates, lossPrefix, lossQuery } from '../modules/returns/loss';
import { ApiError, asyncHandler, parsePositiveInt } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { allocate, compatibleDestinations, destinationInput, fingerprint, orderFingerprint, storedOrderKey, outstanding, planInput, receiptInput, type PlanInput, type ReceiptInput } from '../modules/returns/ledger';
import { recordReturnSave } from '../modules/bills/screenshot-upload';
import { requireAuth, type AuthedRequest } from './middleware';
import { registerBillPlans, ruleInput, ruleOrder } from '../modules/returns/rules';
import { paymentIndex, paymentQuery, savePayment } from '../modules/returns/payment';
import { changeFunds, funds, setting, forgetBalance } from '../modules/returns/funds';

const router = Router();
router.use(requireAuth);

// 每个简称单独存放，避免超过 AppSetting.value 的 191 字符限制。键中不含卡信息。
const destinationPrefix = (req: AuthedRequest) => `nas.returns.destinations.v1.${req.adminId}.`;
const destinationQuery = (prefix: string) => ({
  where: { key: { startsWith: prefix } }, orderBy: { key: 'asc' }, select: { value: true },
} as const);

router.get('/', asyncHandler(async (req, res) => {
  const [plans, receipts, rules, names, payments, losses] = await prisma.$transaction([
    prisma.returnPlan.findMany({ include: { billMatch: { select: { planId: true } } }, orderBy: [{ due: 'asc' }, { id: 'asc' }] }),
    prisma.returnReceipt.findMany({ omit: { fingerprint: true }, include: { allocations: true }, orderBy: [{ date: 'desc' }, { id: 'desc' }] }),
    prisma.returnRule.findMany({ orderBy: ruleOrder, omit: { normalized: true } }),
    prisma.appSetting.findMany(destinationQuery(destinationPrefix(req))),
    prisma.appSetting.findMany(paymentQuery()),
    prisma.appSetting.findMany(lossQuery),
  ]);
  const closed = lossDates(losses);
  const meta = paymentIndex(payments);
  res.json({
    plans: plans.map(({ billMatch, fingerprint: key, ...p }) => ({ ...p, closed: closed.get(p.id), ...meta.plan.get(p.id), orderKey: storedOrderKey(key), fromBill: !!billMatch })),
    receipts, rules: rules.map(r => ({ ...r, ...meta.rule.get(r.id) })), destinations: names.map(row => row.value), today: ymd(),
  });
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

const monthInput = z.string().refine(isValidYm);
router.get('/funds', asyncHandler(async (req,res)=>{
  res.json(await funds((req as AuthedRequest).adminId!));
}));
router.put('/funds', asyncHandler(async (req,res)=>{
  const input = setting.parse(req.body);
  await write(tx=>changeFunds(tx,(req as AuthedRequest).adminId!,input));
  res.json({ok:true});
}));
router.get('/spending', asyncHandler(async (req, res) => {
  const month = monthInput.parse(req.query.month ?? ymd().slice(0, 7));
  const report = await loadSpending(month,prisma,req.query.year==='1'?12:6);
  res.json(req.query.summary === '1' ? { trend: report.trend, outstanding: report.outstanding } : report);
}));
router.post('/debit', asyncHandler(async (req, res) => {
  const rows = debitRows.parse(req.body);
  let result;
  await write(async tx => { result = await importDebit(tx, rows); });
  res.json(result);
}));
router.delete('/debit/:date/:key', asyncHandler(async (req, res) => {
  const date = z.string().refine(isValidYmd).parse(req.params.date);
  const key = z.string().regex(/^d[a-f0-9]{64}$/).parse(req.params.key);
  await write(async tx => { await removeDebit(tx, key, date); });
  res.json({ ok: true });
}));
router.put('/spending', asyncHandler(async (req, res) => {
  const month = monthInput.parse(req.body.month);
  const input = changeInput.parse(req.body);
  await write(async tx => {
    const report = await loadSpending(month, tx);
    const row = report.rows.find(r => r.key === input.key);
    if (!row) throw new ApiError(409, '流水已变更，请刷新后再试');
    await changeMovement(tx, input, row);
  });
  res.json({ ok: true });
}));
router.put('/loss/:id', asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  const { close, left } = z.object({ close: z.boolean(), left: z.int().nonnegative() }).parse(req.body);
  const key = lossPrefix + id;
  await write(async tx => {
    if (!close) { await tx.appSetting.deleteMany({ where: { key } }); return; }
    const plan = await tx.returnPlan.findUnique({ where: { id }, include: { allocations: true } });
    if (!plan || !left || outstanding(plan) !== left) throw new ApiError(409, '待收金额已变更，请重新核对');
    await guardOpen(tx, [id]);
    await tx.appSetting.create({ data: { key, value: ymd() } });
  });
  res.json({ ok: true });
}));

router.put('/destinations', asyncHandler(async (req, res) => {
  const { destinations, previous } = destinationInput.parse(req.body);
  const prefix = destinationPrefix(req);
  const query = destinationQuery(prefix);
  await write(async tx => {
    const current = await tx.appSetting.findMany(query);
    if (current.length !== previous.length || current.some(({ value }, i) => value !== previous[i])) {
      throw new ApiError(409, '常用收款卡已变更，请刷新后重新核对');
    }
    // 只更新下拉候选，原消费、到账和规则保留当时的简称。
    for (const name of previous) if (!destinations.includes(name)) await forgetBalance(tx,(req as AuthedRequest).adminId!,name);
    await tx.appSetting.deleteMany({ where: query.where });
    if (destinations.length) await tx.appSetting.createMany({
      data: destinations.map((value, i) => ({ key: prefix + String(i).padStart(2, '0'), value })),
    });
  });
  res.json({ destinations });
}));

async function savePlan(tx: Tx, row: PlanInput, id?: number) {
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
    return;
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
}

async function clearLinks(tx: Tx, receiptId: number) {
  const links = await tx.returnAllocation.findMany({ where: { receiptId }, select: { planId: true } });
  await guardOpen(tx, links.map(a => a.planId));
  await tx.returnAllocation.deleteMany({ where: { receiptId } });
}

async function saveReceipt(tx: Tx, row: ReceiptInput, id?: number) {
  const { planIds, planBalances: _balances, unassignedPlanIds: _unassigned, matchDays: _matchDays, captureRef: _ref, ...fields } = row;
  if (id) await clearLinks(tx, id);
  await guardOpen(tx, planIds);
  const plans = planIds.length ? await tx.returnPlan.findMany({ where: { id: { in: planIds } }, include: { allocations: true } }) : [];
  const links = allocate(row, plans);
  const data = { ...fields, fingerprint: fingerprint(row) };
  const receipt = id ? await tx.returnReceipt.update({ where: { id }, data }) : await tx.returnReceipt.create({ data });
  if (links.length) await tx.returnAllocation.createMany({ data: links.map(link => ({ ...link, receiptId: receipt.id })) });
}

const saveRule = asyncHandler(async (req, res) => {
  const id = req.params.id == null ? undefined : parsePositiveInt(req.params.id);
  const { basis, customExpected, ...data } = ruleInput.parse(req.body);
  let created = 0;
  await write(async tx => {
    const same = await tx.returnRule.findUnique({ where: { normalized: data.normalized } });
    if (same && same.id !== id) throw new ApiError(409, '已有相同的标题关键词，请修改原规则');
    const rule = id ? await tx.returnRule.update({ where: { id }, data }) : await tx.returnRule.create({ data });
    if (id || basis) await savePayment(tx, 'rule', id ?? rule.id, basis ? { basis, customExpected } : undefined);
    if (data.billFrom) created = await registerBillPlans(tx);
  });
  res.json({ created });
});
router.post('/rules', saveRule);
router.put('/rules/:id', saveRule);
router.delete('/rules/:id', asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  await write(async tx => {
    await tx.returnRule.delete({ where: { id } });
    await savePayment(tx, 'rule', id);
  });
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
    recordReturnSave((req as AuthedRequest).adminId!, 'plans', rows);
  } else {
    const rows = z.array(receiptInput).min(1).max(100).parse(req.body);
    await write(async tx => { for (const row of rows) await saveReceipt(tx, row); });
    recordReturnSave((req as AuthedRequest).adminId!, 'receipts', rows);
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
      await guardOpen(tx, [id]);
      if (await tx.returnAllocation.count({ where: { planId: id } })) throw new ApiError(409, '请先在到账流水中解除匹配');
      await tx.returnPlan.delete({ where: { id } });
      await savePayment(tx, 'plan', id);
    } else {
      await clearLinks(tx, id);
      await tx.returnReceipt.delete({ where: { id } });
    }
  });
  res.json({ ok: true });
}));

export default router;
