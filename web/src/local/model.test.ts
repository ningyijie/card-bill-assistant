import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { cents, empty, mergeSnapshot, nextBatch, type Change, type Snapshot } from './model';
import { derive, seal, unlock } from './vault';

afterEach(() => vi.unstubAllGlobals());
const row = { amount: 1200, date: '2026-01-01', description: '本机消费', destination: '测试卡' };
const plan = (): Change => ({ uid: crypto.randomUUID(), kind: 'plan',
  data: { ...row, source: '', due: row.date, expected: 1200 } });

it('只接受正数人民币金额，精确到分', () => {
  expect(cents('10.01')).toBe(1001);
  for (const bad of ['0','-0.01','1e2','0.019','21474836.48']) expect(() => cents(bad)).toThrow();
});
it('换设备恢复时能解密原记录，错误口令、损坏密文及未知版本不覆盖', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const book = { ...empty(), pending: [plan()] };
  const secret = await derive('fixture-only');
  const saved = await seal(book, secret);
  expect(saved.raw).not.toContain('本机消费');
  expect((await seal(book, secret)).raw).not.toBe(saved.raw);
  expect((await unlock(saved.raw, 'fixture-only')).book).toEqual(book);
  await expect(unlock(saved.raw, 'wrong')).rejects.toThrow('口令');
  const blob = JSON.parse(saved.raw);
  const content = (blob.content[0] === 'A' ? 'B' : 'A') + blob.content.slice(1);
  await expect(unlock(JSON.stringify({ ...blob, content }), 'fixture-only')).rejects.toThrow('损坏');
  await expect(unlock(JSON.stringify({ ...blob, format: 'v2' }), 'fixture-only')).rejects.toThrow('版本');
});
it('只读刷新保留待同步内容，拒绝串到另一套 NAS', () => {
  const nas: Snapshot = { account: 'a'.repeat(64), time: new Date().toISOString(), bills: [], cards: [],
    plans: [], receipts: [], destinations: [] };
  const book = { ...empty(), pending: [plan()] };
  const pulled = mergeSnapshot(book, nas);
  expect(pulled.pending).toEqual(book.pending);
  expect(() => mergeSnapshot(pulled, { ...nas, account: 'b'.repeat(64) })).toThrow('不一致');
});
it('离线积压超过一批时同一消费和回款一起提交，后续批次无遗漏', () => {
  const queue = Array.from({ length: 202 }, plan);
  const link = { kind: 'receipt' as const, uid: crypto.randomUUID(), data: row, target: queue[0].uid };
  queue.push(link);
  const first = nextBatch(queue);
  expect(first).toHaveLength(100);
  expect(first).toContain(link);
  expect(first).not.toContain(queue[99]);
  const second = nextBatch(queue.filter(c => !first.includes(c)));
  expect(second[0]).toBe(queue[99]);
});

it('卡序原生备份中的同卡多期账单同批上传，不挤掉关联项', () => {
  const card: Change = { kind: 'card', uid: crypto.randomUUID(),
    data: { bankName: '测试银行', cardLast4: '1234', statementDay: 5, dueDay: 25 } };
  const bills = ['01', '02'].map((month): Change => ({
    kind: 'bill', uid: crypto.randomUUID(), label: '测试银行 1234', period: '2026-' + month,
    target: card.uid, data: { date: '2026-' + month + '-05', due: '2026-' + month + '-25', amount: 12345, paid: false },
  }));
  const pending = [card, ...Array.from({ length: 101 }, plan), ...bills];
  const selected = nextBatch(pending);
  expect(selected).toHaveLength(100);
  expect(selected).toEqual(expect.arrayContaining([card, ...bills]));
});
