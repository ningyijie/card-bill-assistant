import { expect, it, vi } from 'vitest';
import { billArchive } from '../src/modules/bills/screenshot-archive';

type Row = { key: string; value: string };
const records = new Map<string, string>();
vi.mock('../src/lib/prisma', () => {
  const appSetting = {
    createMany: ({ data }: { data: Row[] }) => data.forEach(r => records.set(r.key, r.value)),
    findMany: ({ where, orderBy }: { where: { key: { startsWith: string } }; orderBy: { key: string } }) => {
      const keys = [...records.keys()].filter(k => k.startsWith(where.key.startsWith)).sort();
      if (orderBy.key === 'desc') keys.reverse();
      return keys.map(key => ({ key, value: records.get(key) }));
    },
    deleteMany: ({ where }: { where: { key: { in: string[] } } }) => where.key.in.forEach(k => records.delete(k)),
  };
  return { prisma: { appSetting, $transaction: (fn: (tx: unknown) => Promise<void>) => fn({ appSetting }) } };
});

it('不同账号分开保留 50 条完整记录，分段不超出数据库列宽', async () => {
  const event = { batch: 'abcd1111', status: 'ok' as const, purpose: 'plans' as const, time: new Date(0).toISOString(),
    format: undefined, engine: undefined, reason: undefined, issues: undefined,
    checks: ['payment_detail','merchant_header','paid_read','gross_read','discount_normalized','discount_read','payment_balanced'] };
  await billArchive.append(10, event);
  for (let i = 0; i < 52; ++i) await billArchive.append(1, { ...event, time: new Date(i).toISOString(), page: i });
  const rows = (await billArchive.read(1)).map(v => JSON.parse(v));
  expect(rows).toHaveLength(50);
  expect(rows[0]).toMatchObject({ page: 51, checks: event.checks });
  expect(rows.at(-1).page).toBe(2);
  expect(await billArchive.read(10)).toEqual([JSON.stringify(event)]);
  expect([...records.values()].every(value => value.length <= 191)).toBe(true);
});
