import { expect, it } from 'vitest';
import { spendingReport, type Movement, type Advance } from '../src/modules/returns/spending';
import { parseReturnScreenshot } from '../src/modules/returns/screenshot';

const source = '测试银行（1234） · 文旅卡';
const date = '2025-12-25';
const plan: Advance = { id:1, source, date, description:'爱动', amount:1078477, expected:1078800, received:0 };
function move(key:string, description:string, amount:number, debit = false, day = date): Movement {
  return { key, description, amount, type:debit ? 'debit':'credit', account:debit ? '工行5678':source, date:day };
}
const charge = move('1','支付宝-爱动',plan.amount);
it('刷信用卡、回储蓄卡、还信用卡不重复计消费，红包差额只在收齐时体现一次', () => {
  const rows = [charge, move('2','咖啡店',5000),move('3','地铁',1500,true),move('4','还款',1083477,true),
    move('5','自动还款',-1083477),move('6','本人互转',10000,true),move('7','天天返现',-50),
    move('8','汇入',-1078800,true,'2026-01-02')];
  const result = spendingReport(['2025-12','2026-01'],rows,[{...plan,received:1078800,settled:'2026-01-02'}],new Map());
  expect(result.trend[0]).toMatchObject({ credit:5000, debit:1500, total:6500, advance:1078477, paid:1084977, realized:0, pending:0 });
  expect(result.trend[1]).toMatchObject({ total:0, realized:323, paid:0 });
  expect(result.outstanding).toBe(0);
});
it('部分收款不影响消费，主动结损只记尚未收回的本金，撤销后恢复待收', () => {
  const p = {...plan,source:'工行5678', received:1000000};
  const report = (closed?:string) => spendingReport(['2025-12','2026-01'],[move('1','爱动',plan.amount,true)],[{...p,closed}],new Map());
  expect(report().trend.map(s=>s.total)).toEqual([0,0]);
  expect(report().outstanding).toBe(78800);
  expect(report('2026-01-12').trend.map(s=>s.total)).toEqual([0,78477]);
  expect(report('2026-01-12').outstanding).toBe(0);
});
it('同额冲突不直接剔除，明确关联后只剔除一笔', () => {
  const rows = [charge,{...charge,key:'2'}];
  const r = spendingReport(['2025-12'],rows,[plan],new Map());
  expect(r.trend[0]).toMatchObject({pending:2, advance:0, total:2*plan.amount});
  const manual = spendingReport(['2025-12'],rows,[plan],new Map([['2',{kind:'advance',planId:1}]]));
  expect(manual.trend[0]).toMatchObject({pending:0, advance:plan.amount,total:plan.amount});
  expect(manual.rows[1]).toMatchObject({kind:'advance',manual:true,planId:1});
  const auto = spendingReport(['2025-12'],rows.map(r=>({...r,key:'c'+r.key})),[{...plan,billKey:'2'}],new Map());
  expect(auto.rows[1]).toMatchObject({kind:'advance',planId:1});
  expect(auto.trend[0].advance).toBe(plan.amount);
});
it('跨月部分退款归原月，垫资退款与未知入账不抵减其他消费', () => {
  const rows = [charge,move('2','财付通-地铁',1000),move('3','地铁退款',-200,false,'2026-01-02'),
    move('4','地铁退款',-300,false,'2026-01-03'),move('5','爱动退款',-500,false,'2026-01-04'),move('6','工资',-9999,true)];
  const r = spendingReport(['2025-12','2026-01'],rows,[plan],new Map());
  expect(r.trend[0]).toMatchObject({total:500,refunds:500});
  expect(r.trend[1]).toMatchObject({total:0,pending:1});
  expect(r.rows[0].kind).toBe('ignore');
});
it('只有回款计划而无银行流水时不产生负消费', () => {
  expect(spendingReport(['2025-12'],[],[plan],new Map()).trend[0]).toMatchObject({total:0,paid:plan.amount,advance:plan.amount,creditRows:0,debitRows:0});
});
it('储蓄卡收支导入保留正负方向，原记回款功能仍只识别入账', () => {
  const s = '交易流水\n储蓄卡 5678\n2025-12-25\n超市 -15.20\n汇入 +200.00\n余额 788.12';
  expect(parseReturnScreenshot(s,'debit').transactions.map(r=>r.amount)).toEqual([15.2,-200]);
  expect(parseReturnScreenshot(s,'receipts').transactions.map(r=>r.amount)).toEqual([200]);
});
