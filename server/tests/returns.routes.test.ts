import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import router from '../src/routes/returns.routes';

const db = vi.hoisted(() => ({
  returnRule: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  billTransaction: { findMany: vi.fn() },
  returnPlan: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  returnReceipt: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  returnAllocation: { createMany: vi.fn(), count: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
}));
vi.mock('../src/lib/prisma', () => ({
  prisma: { ...db, $transaction: (ops: unknown[] | ((client: typeof db) => Promise<void>)) =>
    Array.isArray(ops) ? Promise.all(ops) : ops(db) },
}));
vi.mock('../src/routes/middleware', () => ({ requireAuth: (_req: unknown, _res: unknown, next: () => void) => next() }));

const app = express();
app.use(express.json(), router);
app.use((e: { status?: number; issues?: unknown }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.sendStatus(e.status || (e.issues ? 400 : 500));
});
let server: ReturnType<typeof app.listen>;
let url: string;
beforeAll(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});
afterAll(() => { server.close(); });
const send = (path: string, payload: unknown, method = 'POST') =>
  fetch(url + path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
const plan = { date: '2025-01-01', amount: 9900, destination: '工行1234', description: '消费', expected: 9800, due: '2025-01-08' };
const receipt = { date: '2025-01-08', amount: 5000, destination: plan.destination, description: '到账', planIds: [1] };

it('回款规则按规范化的标题去重，开启自动登记后才扫描账单', async () => {
  const rule = { keyword: '星辰 Ａ', days: 15 };
  const saved = { ...rule, id: 1, normalized: '星辰a' };
  expect((await send('/rules', rule)).status).toBe(200);
  expect(db.returnRule.create).toHaveBeenCalledWith({ data: { ...rule, normalized: saved.normalized, destination: '', billFrom: null } });
  db.returnRule.findUnique.mockResolvedValue(saved);
  expect((await send('/rules', { keyword: '星辰a', days: 9 })).status).toBe(409);
  expect((await send('/rules/1', { ...rule, billFrom: '2025-02-30' }, 'PUT')).status).toBe(400);
  expect(db.billTransaction.findMany).not.toHaveBeenCalled();
  const auto = { ...saved, billFrom: plan.date, destination: plan.destination };
  db.returnRule.findMany.mockResolvedValue([auto]);
  db.billTransaction.findMany.mockResolvedValue([]);
  expect(await (await send('/rules/1', auto, 'PUT')).json()).toEqual({ created: 0 });
  expect(db.billTransaction.findMany).toHaveBeenCalledTimes(1);
  expect(await (await send('/rules/scan', {})).json()).toEqual({ created: 0 });
  expect(db.billTransaction.findMany).toHaveBeenCalledTimes(2);
  db.returnRule.findMany.mockResolvedValue([{ ...auto, destination: '' }]);
  expect((await send('/rules/1', { ...rule, billFrom: plan.date }, 'PUT')).status).toBe(200);
  expect(db.returnRule.update).toHaveBeenLastCalledWith({ where: { id: 1 }, data: expect.objectContaining({ destination: '' }) });
  expect((await fetch(url + '/rules/1', { method: 'DELETE' })).status).toBe(200);
  expect(db.returnRule.delete).toHaveBeenCalledWith({ where: { id: 1 } });
  expect(db.returnPlan.delete).not.toHaveBeenCalled();
});

it('计划保存及重传冲突', async () => {
  expect((await send('/plans', [plan])).status).toBe(201);
  expect(db.returnPlan.create).toHaveBeenCalledWith({ data: expect.objectContaining({ ...plan, notify: true, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) }) });
  db.returnPlan.create.mockRejectedValueOnce({ code: 'P2002' });
  expect((await send('/plans', [plan])).status).toBe(409);
  expect((await send('/plans', [{ ...plan, due: '2025-02-30' }])).status).toBe(400);
});

it('写入、解除关联、保护已核销的消费', async () => {
  db.returnPlan.findMany.mockResolvedValue([{ ...plan, id: 1, allocations: [] }]);
  db.returnReceipt.create.mockResolvedValue({ id: 4 });
  expect((await send('/receipts', [receipt])).status).toBe(201);
  expect(db.returnAllocation.createMany).toHaveBeenCalledWith({ data: [{ planId: 1, receiptId: 4, amount: 5000 }] });
  db.returnAllocation.findMany.mockResolvedValue([{ receipt, amount: 5000 }]);
  expect((await send('/plans/1', { ...plan, expected: 4999 }, 'PUT')).status).toBe(409);
  db.returnAllocation.count.mockResolvedValue(1);
  expect((await fetch(url + '/plans/1', { method: 'DELETE' })).status).toBe(409);
  expect(db.returnPlan.delete).not.toHaveBeenCalled();
  db.returnReceipt.update.mockResolvedValue({ id: 4 });
  expect((await send('/receipts/4', { ...receipt, planIds: [] }, 'PUT')).status).toBe(200);
  expect(db.returnAllocation.deleteMany).toHaveBeenCalledWith({ where: { receiptId: 4 } });
  expect(db.returnAllocation.createMany).toHaveBeenCalledTimes(1);
});


it('消费订单只持久化独立指纹，编辑保留指纹，兼容旧明细判重', async () => {
  const orderKey = '0' + 'd'.repeat(63);
  const captureRef = { id: 'e3558af6-4cba-4c65-8150-0f7e73726c45', page: 1, row: 1 };
  expect((await send('/plans', [{ ...plan, orderKey, captureRef }])).status).toBe(201);
  const saved = db.returnPlan.create.mock.lastCall![0].data;
  expect(saved.fingerprint).toMatch(/^o[a-z0-9]{63}$/);
  expect(saved).not.toHaveProperty('captureRef');
  expect(saved).not.toHaveProperty('orderKey');
  db.returnPlan.findMany.mockResolvedValueOnce([{ ...saved, id: 3 }]);
  const { plans } = await (await fetch(url + '/')).json() as { plans: { orderKey?: string }[] };
  expect(plans[0].orderKey).toBe(orderKey);
  expect(plans[0]).not.toHaveProperty('fingerprint');
  db.returnPlan.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({id: 3});
  expect((await send('/plans', [{ ...plan, description:'不同标题', orderKey }])).status).toBe(409);
  db.returnPlan.findUnique.mockResolvedValueOnce({id: 4});
  expect((await send('/plans', [{ ...plan, orderKey }])).status).toBe(409);
  db.returnAllocation.findMany.mockResolvedValueOnce([]);
  db.returnPlan.findUnique.mockResolvedValueOnce(saved);
  expect((await send('/plans/3', { ...plan, description: '已更正' }, 'PUT')).status).toBe(200);
  expect(db.returnPlan.update.mock.lastCall![0].data.fingerprint).toBe(saved.fingerprint);
});
