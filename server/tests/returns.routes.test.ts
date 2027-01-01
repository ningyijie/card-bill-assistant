import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import router from '../src/routes/returns.routes';
import type { spendingReport } from '../src/modules/returns/spending';

const db = vi.hoisted(() => ({
  appSetting: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn() },
  returnRule: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  billTransaction: { findMany: vi.fn() },
  returnPlan: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn().mockResolvedValue({ id: 1 }), update: vi.fn(), delete: vi.fn() },
  returnReceipt: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  returnAllocation: { createMany: vi.fn(), count: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
}));
vi.mock('../src/lib/prisma', () => ({
  prisma: { ...db, $transaction: (ops: unknown[] | ((client: typeof db) => Promise<void>)) =>
    Array.isArray(ops) ? Promise.all(ops) : ops(db) },
}));
vi.mock('../src/routes/middleware', () => ({ requireAuth: (req: { adminId: number }, _res: unknown, next: () => void) => {
  req.adminId = 7;
  next();
} }));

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
beforeEach(() => { vi.clearAllMocks(); });
const send = (path: string, payload: unknown, method = 'POST') =>
  fetch(url + path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
const plan = { date: '2025-01-01', amount: 9900, destination: '工行1234', description: '消费', expected: 9800, due: '2025-01-08' };
const receipt = { date: '2025-01-08', amount: 5000, destination: plan.destination, description: '到账', planIds: [1] };

it('储蓄卡幂等导入，同日同额的信用卡正式账单与截图按出现次数去重，分类可更正', async () => {
  const row = { date:plan.date, account:plan.destination, amount:2000, description:'地铁' };
  expect((await send('/debit',[{...row, account:'1234567890123456'}])).status).toBe(400);
  db.appSetting.createMany.mockResolvedValueOnce({count:1});
  expect(await (await send('/debit',[row,row])).json()).toEqual({added:1,skipped:1});
  const {data,skipDuplicates} = db.appSetting.createMany.mock.lastCall![0];
  expect(data).toHaveLength(1);
  expect(skipDuplicates).toBe(true);
  const bill = { bankName:'测试银行', cardId:5, cardLast4:'5555', currency:'CNY', description:'超市',
    transactionDate:new Date('2025-01-01T00:00:00Z'), amount:12.34, billId:3, screenshot:false };
  function seed() {
    db.appSetting.findMany.mockResolvedValueOnce(data);
    db.billTransaction.findMany.mockResolvedValueOnce([bill,bill,{...bill,billId:null,screenshot:true}]);
    db.returnPlan.findMany.mockResolvedValueOnce([]);
  }
  seed();
  const month = '2025-01';
  const report = await (await fetch(url+'/spending?month='+month)).json() as ReturnType<typeof spendingReport>;
  expect(report.trend.at(-1)).toMatchObject({month,credit:2468,debit:2000,total:4468});
  const key = report.rows[0].key;
  seed();
  expect((await send('/spending',{key,month,kind:'transfer'},'PUT')).status).toBe(200);
  const saved = db.appSetting.upsert.mock.lastCall![0].create;
  seed();
  db.appSetting.findMany.mockResolvedValueOnce([saved]);
  const edited = await (await fetch(url+'/spending?month='+month+'&summary=1')).json() as ReturnType<typeof spendingReport>;
  expect(edited.trend.at(-1)?.total).toBe(2468);
  expect(edited.rows).toBeUndefined();
});

it('确认损失校验最新余额，结损后阻止重复登记，支持撤销', async () => {
  const partial = {...plan, allocations:[{amount:5000}]};
  db.returnPlan.findUnique.mockResolvedValueOnce(partial).mockResolvedValueOnce(partial);
  expect((await send('/loss/1',{close:true,left:9800},'PUT')).status).toBe(409);
  expect((await send('/loss/1',{close:true,left:4800},'PUT')).status).toBe(200);
  const saved = db.appSetting.create.mock.lastCall![0].data;
  db.appSetting.findMany.mockResolvedValueOnce([saved]);
  expect((await send('/receipts',[receipt])).status).toBe(409);
  expect((await send('/loss/1',{close:false,left:0},'PUT')).status).toBe(200);
  expect(db.appSetting.deleteMany).toHaveBeenCalledWith({where:{key:saved.key}});
});

it('支付优惠与消费同时保存、读取和删除，拒绝原价与回款方式冲突', async () => {
  const promo = { ...plan, gross: 10223, discountLabel: '红包', basis: 'gross', expected: 10223 };
  expect((await send('/plans', [{ ...promo, gross: 9800 }])).status).toBe(400);
  expect((await send('/plans', [{ ...promo, basis: 'paid' }])).status).toBe(400);
  db.returnPlan.create.mockResolvedValueOnce({ id: 33 });
  expect((await send('/plans', [promo])).status).toBe(201);
  const saved = db.returnPlan.create.mock.lastCall![0].data;
  expect(saved).not.toHaveProperty('gross');
  const meta = db.appSetting.upsert.mock.lastCall![0].create;
  db.returnPlan.findMany.mockResolvedValueOnce([{ ...saved, id: 33 }]);
  db.returnReceipt.findMany.mockResolvedValueOnce([]);
  db.returnRule.findMany.mockResolvedValueOnce([]);
  db.appSetting.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([meta]);
  expect(await (await fetch(url + '/')).json()).toMatchObject({ plans: [promo] });
  expect((await fetch(url + '/plans/33', { method: 'DELETE' })).status).toBe(200);
  expect(db.appSetting.deleteMany).toHaveBeenCalledWith({ where: { key: meta.key } });
});

it('常用收款卡按账号和顺序保存，改名和清空不改写历史记录和规则', async () => {
  const saved = Array.from({ length: 50 }, (_, i) => '示例储蓄卡 ' + String(i).padStart(4, '0'));
  const response = await send('/destinations', { previous: [], destinations: saved.map(s => ' ' + s + ' ') }, 'PUT');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ destinations: saved });
  const prefix = 'nas.returns.destinations.v1.7.';
  const rows = db.appSetting.createMany.mock.lastCall![0].data;
  expect(rows).toEqual(saved.map((value, i) => ({ key: prefix + String(i).padStart(2, '0'), value })));
  db.appSetting.findMany.mockResolvedValueOnce(rows);
  db.returnPlan.findMany.mockResolvedValueOnce([]);
  db.returnReceipt.findMany.mockResolvedValueOnce([]);
  db.returnRule.findMany.mockResolvedValueOnce([]);
  expect(await (await fetch(url + '/')).json()).toMatchObject({ destinations: saved });
  expect(db.appSetting.findMany).toHaveBeenCalledWith({
    where: { key: { startsWith: prefix } }, orderBy: { key: 'asc' }, select: { value: true },
  });
  const updated = ['招行 1234'];
  db.appSetting.findMany.mockResolvedValueOnce(rows);
  expect((await send('/destinations', { previous: saved, destinations: updated }, 'PUT')).status).toBe(200);
  db.appSetting.findMany.mockResolvedValueOnce([{ value: updated[0] }]);
  expect((await send('/destinations', { previous: updated, destinations: [] }, 'PUT')).status).toBe(200);
  expect(db.appSetting.deleteMany).toHaveBeenLastCalledWith({ where: { key: { startsWith: prefix } } });
  expect(db.appSetting.createMany).toHaveBeenCalledTimes(2);
  expect(db.returnPlan.update).not.toHaveBeenCalled();
  expect(db.returnReceipt.update).not.toHaveBeenCalled();
  expect(db.returnRule.update).not.toHaveBeenCalled();
});

it('拒绝重复、空白、过长简称和完整卡号，旧页面不能覆盖新列表', async () => {
  for (const destinations of [[' '], ['工行 Ａ １２３４', '工行a1234'], ['卡'.repeat(81)],
    ['６２２２－００００ ００００ ００００'], ['6222·0000·0000·0000'], Array.from({ length: 51 }, (_, i) => '卡' + i)]) {
    expect((await send('/destinations', { destinations, previous: [] }, 'PUT')).status).toBe(400);
  }
  expect((await send('/destinations', { destinations: [] }, 'PUT')).status).toBe(400);
  db.appSetting.findMany.mockResolvedValueOnce([{ value: '招行 1234' }]);
  expect((await send('/destinations', { previous: ['建行 1234'], destinations: [] }, 'PUT')).status).toBe(409);
  expect(db.appSetting.deleteMany).not.toHaveBeenCalled();
  expect(db.appSetting.createMany).not.toHaveBeenCalled();
});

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

it('储蓄卡流水核销三笔未指定收款卡的消费，不改原计划或写入临时校验字段', async () => {
  const planBalances = [1424000, 2136000, 712000];
  const rows = planBalances.map((expected, i) => ({ ...plan, expected, destination: '', id: i + 1, allocations: [] }));
  const batch = { ...receipt, date: plan.due, amount: 4272000, planIds: [1,2,3], planBalances, matchDays: 7,
    destination: '储蓄卡1234', unassignedPlanIds: [1,2,3] };
  db.returnPlan.findMany.mockResolvedValueOnce([{ ...rows[0], destination: '其他卡' }, ...rows.slice(1)]);
  expect((await send('/receipts', [batch])).status).toBe(409);
  expect(db.returnReceipt.create).not.toHaveBeenCalled();
  db.returnPlan.findMany.mockResolvedValueOnce(rows);
  db.returnReceipt.create.mockResolvedValueOnce({ id: 5 });
  expect((await send('/receipts', [batch])).status).toBe(201);
  const saved = db.returnReceipt.create.mock.lastCall![0].data;
  expect(saved).not.toHaveProperty('unassignedPlanIds');
  expect(saved.destination).toBe(batch.destination);
  expect(db.returnPlan.update).not.toHaveBeenCalled();
  expect(db.returnAllocation.createMany).toHaveBeenCalledWith({ data:
    rows.map(p => ({planId:p.id, receiptId:5, amount:p.expected})) });
});

it('批量登记逐笔校验余额和收款卡，过时返回 409，成功只写入流水和分摊', async () => {
  const rows = [
    { ...plan, id: 1, allocations: [{ amount: 4800 }] },
    { ...plan, id: 2, allocations: [] },
  ];
  const batch = { ...receipt, amount: 14800, planIds: [1, 2], planBalances: [5000, 9800] };
  db.returnPlan.findMany.mockResolvedValue(rows);
  expect((await send('/receipts', [{ ...batch, planBalances: [5001, 9799] }])).status).toBe(409);
  expect((await send('/receipts', [{ ...batch, destination: '招行' }])).status).toBe(409);
  expect((await send('/receipts', [{ ...receipt, amount: 4500, planBalances: [4500] }])).status).toBe(409);
  expect(db.returnReceipt.create).not.toHaveBeenCalled();
  expect(db.returnAllocation.createMany).not.toHaveBeenCalled();
  db.returnReceipt.create.mockResolvedValueOnce({ id: 5 });
  expect((await send('/receipts', [batch])).status).toBe(201);
  expect(db.returnReceipt.create.mock.lastCall![0].data).not.toHaveProperty('planBalances');
  expect(db.returnAllocation.createMany).toHaveBeenCalledWith({ data: [
    { planId: 1, receiptId: 5, amount: 5000 }, { planId: 2, receiptId: 5, amount: 9800 },
  ] });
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
