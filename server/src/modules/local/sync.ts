import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, ReturnPlan } from '../../generated/prisma/client';
import { prisma } from '../../lib/prisma';
import { ApiError, MAX_INT32 } from '../../lib/errors';
import { reconcileUnfinishedPlaceholderCards } from '../../lib/card-placeholders';
import { recomputePrimary } from '../../lib/card-groups';
import { fromYmd, isValidYmd, ymd } from '../../lib/dates';
import { loadLedgerData } from '../bills/ledger-data';
import { markRepayment } from '../bills/repayment';
import { outstanding, planInput, receiptInput } from '../returns/ledger';
import { lossDates, lossQuery } from '../returns/loss';
import { savePlan, saveReceipt } from '../returns/write';

type Tx = Prisma.TransactionClient;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const version = z.string().regex(/^[a-f0-9]{64}$/);
const remote = z.object({ id: z.int().positive().max(MAX_INT32), version }).strict();
const day = z.int().min(1).max(31);
const cardData = z.object({
  bankName: z.string().trim().min(1).max(60).refine(name => !/\d{12,}/.test(name.replace(/[\s-]/g, ''))),
  cardLast4: z.string().regex(/^\d{4}$/), statementDay: day, dueDay: day,
}).strict();
const billData = z.object({
  date: z.string().refine(isValidYmd), due: z.string().refine(isValidYmd),
  amount: z.int().positive().max(MAX_INT32), paid: z.boolean(),
}).strict().refine(b => b.due >= b.date, '还款日不能早于出账日');
const cardVersion = (c: { id: number; updatedAt: Date }) => digest(['card', c.id, c.updatedAt]);
const change = z.discriminatedUnion('kind', [
  z.object({ uid: z.uuid(), kind: z.literal('card'), data: cardData }).strict(),
  z.object({ uid: z.uuid(), kind: z.literal('bill'), data: billData, target: z.union([remote, z.uuid()]) }).strict(),
  z.object({ uid: z.uuid(), kind: z.literal('plan'), data: planInput }).strict(),
  z.object({
    uid: z.uuid(), kind: z.literal('receipt'),
    data: receiptInput.pick({ date: true, description: true, amount: true, destination: true }).strict(),
    target: z.union([remote, z.uuid()]).optional(),
  }).strict(),
  z.object({ uid: z.uuid(), kind: z.literal('paid'), target: remote }).strict(),
]);
export const syncInput = z.object({ account: version, changes: z.array(change).min(1).max(100) }).strict();

async function accountKey(db: Tx, adminId: number) {
  const install = await db.appSetting.findUnique({ where: { key: 'installedAt' } });
  if (!install?.value) throw new ApiError(503, '无法确认当前安装，请稍后再试');
  return digest([install.value, adminId]);
}

type Plan = ReturnPlan & { allocations: { amount: number; receiptId: number }[] };
const allocations = { select: { amount: true, receiptId: true }, orderBy: { receiptId: 'asc' } } as const;
function planVersion(p: Plan) {
  return digest([p.id, p.fingerprint, p.date, p.description, p.source, p.destination, p.amount,
    p.expected, p.due, p.allocations.map(a => [a.receiptId, a.amount])]);
}

// 只向设备发送日常核对所需的显示字段。完整卡号、密文、持卡人、邮箱、通知和设置均不出库。
export async function snapshot(adminId: number) {
  const account = await accountKey(prisma, adminId);
  const ledger = await loadLedgerData();
  const [plans, receipts, losses, names] = await prisma.$transaction([
    prisma.returnPlan.findMany({ include: { allocations }, orderBy: [{ due: 'asc' }, { id: 'asc' }] }),
    prisma.returnReceipt.findMany({ select: { id: true, date: true, amount: true, description: true, destination: true },
      orderBy: [{ date: 'desc' }, { id: 'desc' }] }),
    prisma.appSetting.findMany(lossQuery),
    prisma.appSetting.findMany({ where: { key: { startsWith: 'nas.returns.destinations.v1.' + adminId + '.' } },
      select: { value: true }, orderBy: { key: 'asc' } }),
  ]);
  const closed = lossDates(losses);
  const versions = new Map(ledger.bills.map(b => [b.id, digest([b.id, b.updatedAt])]));
  return {
    mobileVersion: 2, account, time: new Date().toISOString(), destinations: names.map(n => n.value),
    cards: ledger.scopeCards.map(c => ({ id: c.id, name: c.bankName + ' ' + (c.displayLast4 || c.cardLast4),
      statementDay: c.statementDay, status: c.status, version: cardVersion(c), dueDay: c.dueDay,
      canBill: c.status === 'active' && c.businessPrimaryId == null })),
    bills: ledger.rows.flatMap(b => b.id == null || b.source === 'auto-none' ? [] : [{
      id: b.id, version: versions.get(b.id), name: b.bankName + ' ' + b.cardTails.join('、'), period: b.period,
      due: ymd(b.dueDate), currency: b.currency, paid: b.paidStatus === 'paid',
      left: b.remainingAmount == null ? null : Math.round(b.remainingAmount * 100),
      amount: b.amount == null ? null : Math.round(b.amount * 100),
    }]),
    plans: plans.map(p => ({
      id: p.id, version: planVersion(p), date: p.date, due: p.due, source: p.source, destination: p.destination,
      description: p.description, amount: p.amount, expected: p.expected, left: outstanding(p), closed: closed.has(p.id),
    })),
    receipts,
  };
}

// 一次确认对应一次事务。请求返回途中断网，重试或恢复旧备份都沿用原操作编号。
export async function applyChanges(tx: Tx, adminId: number, input: z.infer<typeof syncInput>) {
  if (input.account !== await accountKey(tx, adminId)) throw new ApiError(409, 'NAS 或账号已变更，未写入任何数据');
  const created = new Map<string, number>();
  const newCards = new Map<string, number>();
  const banks = new Set<string>();
  let applied = 0;
  for (const [index, op] of input.changes.entries()) {
    const key = 'nas.local.v1.' + adminId + '.' + op.uid;
    const value = digest(op);
    const prior = await tx.appSetting.findUnique({ where: { key } });
    if (prior) {
      if (prior.value !== value) throw new ApiError(409, '第 ' + (index + 1) + ' 笔已经同步过，内容不同，请核对 NAS 记录');
      continue;
    }
    try {
      if (op.kind === 'card') {
        const { bankName, cardLast4, statementDay, dueDay } = op.data;
        const existing = await tx.card.findUnique({ where: { bankName_cardLast4: { bankName, cardLast4 } } });
        if (existing) throw new ApiError(409, '同银行同尾号的卡片已存在，请改用现有卡片');
        const row = await tx.card.create({ data: {
          bankName, cardLast4, displayLast4: cardLast4, statementDay, dueRule: 'fixed', dueDay,
          dueOffsetDays: null, remindDaysBefore: [3, 1, 0], source: 'manual', currency: 'CNY',
        } });
        newCards.set(op.uid, row.id);
        banks.add(bankName);
      } else if (op.kind === 'bill') {
        const cardId = typeof op.target === 'string' ? newCards.get(op.target) : op.target.id;
        if (!cardId) throw new ApiError(409, '未找到本批关联的卡片，请重新选择');
        const card = await tx.card.findUnique({ where: { id: cardId } });
        if (!card || card.hidden || card.status !== 'active' || card.businessPrimaryId != null ||
          (typeof op.target !== 'string' && cardVersion(card) !== op.target.version)) {
          throw new ApiError(409, '付款卡已变更或不支持独立出账，请重新核对');
        }
        const { date, due, amount, paid } = op.data;
        const period = date.slice(0, 7);
        const same = await tx.bill.findFirst({ where: { period, currency: 'CNY',
          OR: [{ cardId }, { cards: { some: { cardId } } }] } });
        if (same) throw new ApiError(409, '该卡本期已有人民币账单，请核对后移除本机重复登记');
        await tx.bill.create({ data: { cardId, period, statementDate: fromYmd(date), dueDate: fromYmd(due),
          currency: 'CNY', source: 'manual', amount: amount / 100,
          paidStatus: paid ? 'paid' : 'unpaid', paidAmount: paid ? amount / 100 : null, paidAt: paid ? new Date() : null } });
      } else if (op.kind === 'plan') {
        created.set(op.uid, await savePlan(tx, op.data));
      } else if (op.kind === 'receipt') {
        const target = op.target;
        let planId: number | undefined;
        if (typeof target === 'string') {
          planId = created.get(target);
          if (!planId) throw new ApiError(409, '关联消费不在本次新增记录中，请重新选择');
        } else if (target) {
          const current = await tx.returnPlan.findUnique({ where: { id: target.id }, include: { allocations } });
          if (!current || planVersion(current) !== target.version) throw new ApiError(409, '消费或待收金额已变化，请重新核对');
          planId = target.id;
        }
        await saveReceipt(tx, { ...op.data, planIds: planId ? [planId] : [] });
      } else {
        const bill = await tx.bill.findUnique({ where: { id: op.target.id } });
        if (!bill || bill.paidStatus === 'paid' || bill.amount == null || Number(bill.amount) <= 0 ||
          digest([bill.id, bill.updatedAt]) !== op.target.version) {
          throw new ApiError(409, '账单已变更或结清，请重新核对');
        }
        await markRepayment(tx, bill, { action: 'full' });
      }
      await tx.appSetting.create({ data: { key, value } });
      applied++;
    } catch (error) {
      const code = (error as { code?: string }).code;
      const prefix = '第 ' + (index + 1) + ' 笔：';
      if (error instanceof ApiError) throw new ApiError(error.status, prefix + error.message);
      if (code === 'P2002') throw new ApiError(409, prefix + '疑似重复，请核对 NAS 记录');
      throw error;
    }
  }
  if (banks.size) {
    await reconcileUnfinishedPlaceholderCards(tx, { bankNames: [...banks] });
    await recomputePrimary(tx);
  }
  return { applied, skipped: input.changes.length - applied, account: input.account };
}
