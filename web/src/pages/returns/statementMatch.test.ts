import { expect, it } from 'vitest';
import { blank, dayOffset, preview, type Ledger } from './ledger';
import { matchStatement } from './statementMatch';

const account = '招行1234';
const plan = { ...blank('2026-01-02', account), id: 1, amount: 52000, expected: 50000, due: '2026-01-10', description: '订单甲' };
const ledger: Ledger = { today: '2026-01-31', plans: [plan], receipts: [] };
const payment = { ...blank('2026-01-10'), amount: 50000, description: '跨行转入' };

it('千笔流水只推荐同卡同额且双方日期最近的一笔，不受上传顺序影响', () => {
  const other = Array.from({ length: 1000 }, (_, i) => ({ ...payment, amount: 1000 + i }));
  const late = { ...payment, date: '2026-01-13' };
  for (const rows of [[late, payment], [payment, late]]) {
    const result = matchStatement(ledger, [...other, ...rows, payment], account, 7);
    expect(result).toMatchObject({ unrelated: 1000, duplicates: 1, invalid: 0 });
    expect(result.matches.map(m => m.suggested)).toEqual([1, undefined]);
    expect(result.matches[0].row.date).toBe(plan.due);
  }
  expect(dayOffset('2026-01-01', '2025-12-31')).toBe(1);
});

it('同额多单、同额多条入账，等距都不抢占，错日取最近', () => {
  const data = { ...ledger, plans: [plan, { ...plan, id: 2, due: '2026-01-14' }] };
  const tie = { ...payment, date: '2026-01-12' };
  expect(matchStatement(data, [tie], account, 7).matches[0].reason).toContain('多笔消费');
  expect(matchStatement(data, [payment, { ...payment, date: '2026-01-13' }], account, 7).matches.map(m => m.suggested)).toEqual([2, 1]);
  const early = { ...payment, date: '2026-01-08' };
  expect(matchStatement(ledger, [tie, early], account, 7).matches.every(m => !m.suggested)).toBe(true);
});

it('只按剩余待收，同一流水再次导入不重复。已收齐、不同卡、消费前和时间范围外均跳过', () => {
  const first = { ...payment, date: '2026-01-03', id: 1, destination: account, amount: 20000, allocations: [{ planId: 1, amount: 20000 }] };
  const rest = { ...payment, amount: 30000 };
  const data = { ...ledger, receipts: [first] };
  const rows = [rest, payment, first, { ...rest, destination: '其他卡' }, { ...rest, date: '2026-01-01' }, { ...rest, date: '2026-01-18' }];
  const result = matchStatement(data, rows, account, 7);
  expect(result).toMatchObject({ duplicates: 1, unrelated: 4 });
  expect(result.matches.map(m => m.suggested)).toEqual([1]);
  expect(matchStatement({ ...data, receipts: [...data.receipts, { ...rest, id: 2, allocations: [{ planId: 1, amount: 30000 }] }] },
    [{ ...rest, description: '其他' }], account, 7).matches).toHaveLength(0);
});

it('缺失卡片、异常摘要、日期缺失、收入重复和已保存同额疑似重复要求复核', () => {
  expect(matchStatement(ledger, [payment], '', 7).matches[0].suggested).toBeUndefined();
  expect(matchStatement(ledger, [{ ...payment, destination: '尾号1234' }], account, 0).matches[0].suggested).toBe(1);
  const salary = { ...payment, destination: account, description: '工资代发' };
  expect(matchStatement(ledger, [salary], account, 0).matches[0].reason).toContain('摘要');
  expect(preview(ledger, { kind: 'receipts', draft: salary }, [salary], 10)[0].auto).toBe(false);
  expect(matchStatement(ledger, ['', '2026-02-01', '2025-02-30'].map(date => ({ ...payment, date })), account, 7).invalid).toBe(3);
  const saved = { ...payment, id: 2, destination: account, description: '银行入账', allocations: [] };
  expect(matchStatement({ ...ledger, receipts: [saved] }, [payment], account, 7).matches[0].reason).toContain('重复');
});
