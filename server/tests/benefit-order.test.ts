import { expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  appSetting: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock('../src/lib/prisma', () => ({ prisma: db }));

import { benefitOrder, benefitOrderSchema, saveBenefitOrder } from '../src/modules/offers/benefit-order';

it('同一权益按卡片单独排序，原子替换和恢复默认仅影响当前账号', async () => {
  db.$transaction.mockImplementation((operation) => operation(db));
  const order = ['12:4', '9:5', '12:3'];
  await saveBenefitOrder(7, order);
  expect(db.appSetting.deleteMany).toHaveBeenCalledWith({ where: { key: { startsWith: 'offers.progress.7.' } } });
  const { data } = db.appSetting.createMany.mock.calls[0][0];
  db.appSetting.findMany.mockResolvedValue([...data].reverse());
  expect(await benefitOrder(7)).toEqual(order);
  expect(db.appSetting.findMany).toHaveBeenCalledWith({ where: { key: { startsWith: 'offers.progress.7.' } } });
  await saveBenefitOrder(8, []);
  expect(db.appSetting.deleteMany).toHaveBeenLastCalledWith({ where: { key: { startsWith: 'offers.progress.8.' } } });
  expect(db.appSetting.createMany).toHaveBeenCalledTimes(1);
});

it('只允许不重复的权益与卡片编号', () => {
  expect(benefitOrderSchema.safeParse({ order: ['1:1', '1:2'] }).success).toBe(true);
  for (const order of [['1:1', '1:1'], ['0:2'], ['-1:3'], ['../1:2'], ['1:2:3']]) {
    expect(benefitOrderSchema.safeParse({ order }).success).toBe(false);
  }
});
