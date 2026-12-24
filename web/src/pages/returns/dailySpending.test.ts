import { expect, it } from 'vitest';
import { groupSpending } from './dailySpending';
import { balances, type Plan } from './ledger';

function plan(id: number, description: string, amount: number, changes?: Partial<Plan>): Plan {
  return {
    id, description, amount, expected: amount, date: '2026-12-22', due: '2027-01-01',
    source: '卡 A', destination: '工行', notify: true, ...changes,
  };
}

it('按消费日倒序，同日标题按消费额排序，保留多卡原单和跨月、部分到账的金额', () => {
  const rows = balances({
    today: '2027-01-02',
    plans: [
      plan(1, '餐饮', 1500, { due: '2027-01-02' }),
      plan(2, '旅行礼品券5000元 · 订单尾号22-263', 495100, { expected: 495000 }),
      plan(3, '旅行礼品券 ５０００元 · 订单尾号AB0123', 494999, { source: '卡 B', destination: '招行' }),
      plan(4, '旅行礼品券5000元', 495100, { date: '2027-01-01', due: '2027-01-11' }),
    ],
    receipts: [
      { id: 1, date: '2027-01-01', amount: 300000, description: '首笔', destination: '工行',
        allocations: [{ planId: 2, amount: 300000 }] },
      { id: 2, date: '2027-01-02', amount: 494999, description: '全额', destination: '招行',
        allocations: [{ planId: 3, amount: 494999 }] },
    ],
  });
  const original = structuredClone(rows);
  const [latest, day] = groupSpending(rows);
  expect(latest).toMatchObject({ date: '2027-01-01', count: 1, sum: { spent: 495100, received: 0 } });
  expect(day).toMatchObject({ date: '2026-12-22', count: 3, sum: {
    spent: 991599, expected: 991499, received: 794999, left: 196500, due: 1500, overdue: 195000,
  } });
  expect(day.titles.map(t => t.title)).toEqual(['旅行礼品券5000元', '餐饮']);
  expect(day.titles[0].sum).toMatchObject({ spent: 990099, expected: 989999, received: 794999, left: 195000 });
  expect(day.titles[0].rows).toEqual([rows[1], rows[2]]);
  expect(rows).toEqual(original);
});

it('仅忽略系统追加的尾号和序号，区分券面额、时间和手填数字', () => {
  const rows = balances({ today: '2026-12-22', receipts: [], plans: [
    plan(1, 'Ａ店100元券 · 订单尾号000001', 100),
    plan(2, 'a 店 100元券', 100),
    plan(3, 'A店100元券 · 第2笔', 100, { fromBill: true }),
    plan(4, '预售订单 · 原图第1笔', 100),
    plan(5, '预售订单 · 原图第12笔', 100),
    plan(6, 'A店500元券', 100),
    plan(7, 'A店100元券 · 12:30', 100),
    plan(8, 'A店100元券 · 第2笔', 100),
    plan(9, 'A店100元券 · 订单尾号1234567', 100),
  ] });
  const [day] = groupSpending(rows);
  expect(day.titles.map(t => t.rows.map(p => p.id))).toEqual([[1, 2, 3], [4, 5], [6], [7], [8], [9]]);
});

it('同日超过一页不截断，按传入范围统计，不去重同名同额消费', () => {
  const rows = balances({ today: '2026-12-22', receipts: [], plans:
    Array.from({ length: 17 }, (_, i) => plan(i + 1, '酒店券', 990001, { destination: i < 15 ? '工行' : '招行' })),
  });
  const [day] = groupSpending(rows.filter(p => p.destination === '工行'));
  expect(day.count).toBe(15);
  expect(day.titles).toHaveLength(1);
  expect(day.titles[0].rows).toHaveLength(15);
  expect(day.sum.spent).toBe(15 * 990001);
  expect(day.titles[0].sum).toEqual(day.sum);
  expect(groupSpending([])).toEqual([]);
});

it('按预计回款日合并跨月消费，收款卡分组含未指定，待收日期优先', () => {
  const rows = balances({ today: '2027-01-01', plans: [
    plan(1, '酒店', 10000, { due: '2026-12-31' }),
    plan(2, '酒店', 20000, { destination: '卡A', expected: 19500 }),
    plan(3, '出行', 30000, { destination: '卡 Ａ', date: '2027-01-01' }),
    plan(4, '酒店', 40000, { destination: '' }),
    plan(5, '酒店', 50000, { due: '2027-01-03' }),
    plan(6, '餐饮', 60000, { due: '2026-12-30' }),
  ], receipts: [
    { id: 1, date: '2026-12-28', amount: 10000, description: '收齐', destination: '工行', allocations: [{ planId: 1, amount: 10000 }] },
    { id: 2, date: '2026-12-31', amount: 10000, description: '部分', destination: '卡A', allocations: [{ planId: 2, amount: 10000 }] },
  ] });
  const groups = groupSpending(rows, true);
  expect(groups.map(d => d.date)).toEqual(['2026-12-30', '2027-01-01', '2027-01-03', '2026-12-31']);
  expect(groups[1].sum).toMatchObject({ expected: 89500, received: 10000, left: 79500, due: 79500 });
  expect(groups[1].titles.map(t => t.title)).toEqual(['未指定收款卡', '卡A']);
  expect(groups[1].titles[1].sum).toMatchObject({ expected: 49500, received: 10000, left: 39500 });
  expect(groups[1].titles[1].rows.map(p => p.id)).toEqual([2, 3]);
});
