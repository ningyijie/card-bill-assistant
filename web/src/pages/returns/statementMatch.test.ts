import { expect, it } from 'vitest';
import { blank, dayOffset, preview, readDrafts, receiptDateChoices, type Ledger } from './ledger';
import { matchStatement } from './statementMatch';

const account = '招行1234';
const plan = { ...blank('2026-01-02', account), id: 1, amount: 52000, expected: 50000, due: '2026-01-10', description: '订单甲' };
const ledger: Ledger = { today: '2026-01-31', plans: [plan], receipts: [] };
const payment = { ...blank('2026-01-10'), amount: 50000, description: '跨行转入' };

it('只提供真实且不晚于今天的当月或上月日期，支持跨年和闰月', () => {
  expect(receiptDateChoices('2027-01-02', '29')).toEqual(['2026-12-29']);
  expect(receiptDateChoices('2026-03-30', '29')).toEqual(['2026-03-29']);
  expect(receiptDateChoices('2028-03-30', '29')).toEqual(['2028-03-29', '2028-02-29']);
  expect(receiptDateChoices('2026-04-30', '00')).toEqual([]);
});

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
const amounts = [1424000,2136000,712000];
const bundle = amounts.map((expected,i) => ({ ...plan, expected, amount:expected, id:i+1,
  description:'训练包 · 订单尾号1234' + i + 'P' }));
const groupData = { ...ledger, plans:bundle };
const incoming = { ...payment, amount:4272000, date:'2026-01-09', description:'他行汇入' };

it('未填收款卡仍可匹配同日同标题整组，排除入账后才消费的同额组', () => {
  const plans = bundle.map(p => ({...p,destination:''}));
  const future = plans.map(p => ({...p,id:p.id+3,date:'2026-01-10',due:'2026-01-15'}));
  const data = {...ledger,plans:[...plans,...future]};
  const result = matchStatement(data,[incoming,{...incoming,amount:3564000}],account,7);
  expect(result.matches.map(m=>m.suggested)).toEqual(['1/2/3']);
  expect(result.matches[0].candidates).toHaveLength(1);
  expect(result.unrelated).toBe(1);
  expect(matchStatement(data,[incoming],'',7).matches).toHaveLength(0);
  expect(matchStatement(data,[incoming],'尾号1234',7).matches[0].suggested).toBeUndefined();
  expect(matchStatement(data,[incoming,{...incoming,date:'2026-01-08'}],account,7).matches.every(m=>!m.suggested)).toBe(true);
  const mixed = (patch:Partial<typeof plan>) => matchStatement({...ledger,plans:[{...plans[0],...patch},...plans.slice(1)]},[incoming],account,7);
  expect(mixed({destination:account}).matches[0].suggested).toBe('1/2/3');
  for (const patch of [{destination:'其他卡'},{description:'其他消费'},{date:'2026-01-01'},{due:'2026-01-11'}]) {
    expect(mixed(patch).matches).toHaveLength(0);
  }
});

it('工行按尾号匹配合并到账，其他入账区分金额、卡片或回款期限不符', () => {
  const data = { today:'2026-12-31', receipts:[], plans:bundle.map(p => ({
    ...p, date:'2026-12-16', due:'2026-12-26', destination:'工行2056',
  })) };
  const {drafts} = readDrafts({status:'ready', pages:[{index:1,fields:{},transactions:[
    {date:'2026-12-29',description:'他行汇入 10:14:32',tail:'2056',amount:42720},
    {date:'2026-12-25',description:'他行汇入 16:28:28',tail:'2056',amount:35640},
  ]}]}, 'receipts', ['工行2056'], '');
  const result = matchStatement(data,drafts,'',7);
  expect(result.matches.map(m=>m.suggested)).toEqual(['1/2/3']);
  expect(result.unmatched.get(1)).toContain('没有同额');
  expect(matchStatement(data,drafts,'',2).unmatched.get(0)).toContain('超出');
  expect(matchStatement(data,[{...drafts[0],destination:'另一张卡'}],'',7).unmatched.get(0)).toContain('收款卡不一致');
  expect(matchStatement(data,[{...drafts[0],date:'2026-12-15'}],'',7).unmatched.get(0)).toContain('早于');
});

it('同卡同日标题合计只给一个候选，三笔结清，部分到账按剩余金额汇总', () => {
  const result = matchStatement(groupData, [incoming], account, 1);
  expect(result.matches[0].suggested).toBe('1/2/3');
  expect(result.matches[0].candidates).toHaveLength(1);
  expect(result.matches[0].candidates[0].plans.map(p=>p.left)).toEqual(amounts);
  const first = {...incoming, id:8, destination:account, amount:100, allocations:[{planId:1,amount:100}]};
  const partial = {...groupData, receipts:[first]};
  expect(matchStatement(partial,[incoming],account,1).matches).toHaveLength(0);
  expect(matchStatement(partial,[{...incoming,amount:4271900}],account,1).matches[0].suggested).toBe('1/2/3');
  const extra = {...plan,id:4,description:'别的消费'};
  expect(matchStatement({...ledger,plans:[extra,...bundle]},[incoming],account,1).matches[0].suggested).toBe('1/2/3');
});

it('没有完整日期只能预览，错卡、结损、日期不符或任意子集不能拼单', () => {
  const missing = matchStatement(groupData,[{...incoming,date:''}],account,1);
  expect(missing.matches).toHaveLength(0);
  expect(missing.hints.get(0)?.[0].plans).toHaveLength(3);
  expect(matchStatement(groupData,[incoming],account,0).matches).toHaveLength(0);
  expect(matchStatement(groupData,[incoming],'',7).matches).toHaveLength(0);
  expect(matchStatement(groupData,[{...incoming,amount:amounts[0]+amounts[1]}],account,7).matches).toHaveLength(0);
  for (const patch of [{destination:'工行2056'},{closed:'2026-01-06'},{date:'2026-01-10'},{due:'2026-01-30'}]) {
    const data = {...ledger,plans:[{...bundle[0],...patch},...bundle.slice(1)]};
    expect(matchStatement(data,[incoming],account,7).matches).toHaveLength(0);
  }
});
it('单笔与合计冲突、同额候选或收入摘要均不预选', () => {
  const alt = {...plan,id:4,expected:incoming.amount,date:'2026-01-03',due:'2026-01-12'};
  const ambiguous = matchStatement({...ledger,plans:[...bundle,alt]},[incoming],account,7);
  expect(ambiguous.matches[0].candidates).toHaveLength(2);
  expect(ambiguous.matches[0].suggested).toBeUndefined();
  const conflict = matchStatement(groupData,[incoming,{...incoming,amount:amounts[1]}],account,7);
  expect(conflict.matches).toHaveLength(2);
  expect(conflict.matches.every(m=>!m.suggested)).toBe(true);
  expect(matchStatement(groupData,[{...incoming,description:'工资代发'}],account,7).matches[0].suggested).toBeUndefined();
});
