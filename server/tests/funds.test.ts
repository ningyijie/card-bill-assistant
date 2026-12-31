import { expect, it, vi } from 'vitest';
import { changeFunds, forecast, funds, setting } from '../src/modules/returns/funds';
import { balanceHint } from '../src/modules/returns/balance-hint';
import { dailyBrief } from '../src/modules/returns/brief';
import { fromYmd } from '../src/lib/dates';
import { prisma } from '../src/lib/prisma';

const db=vi.hoisted(()=>({
  appSetting:{findFirst:vi.fn(),findMany:vi.fn(),upsert:vi.fn()},
  customReminderOccurrence:{findMany:vi.fn().mockResolvedValue([])},
  returnReceipt:{count:vi.fn().mockResolvedValue(0)},
  returnPlan:{findMany:vi.fn().mockResolvedValue([])},
}));
vi.mock('../src/lib/prisma',()=>({prisma:db}));
vi.mock('../src/modules/offers/day-plan',()=>({dayPlan:async()=>({claims:[],full:0})}));
vi.mock('../src/modules/bills/ledger-data',()=>({loadLedgerData:async()=>({scopeCards:[],rows:[
  {cardId:1,cardTails:['1234','5678'],bankName:'测试',paidStatus:'partial',amount:120,remainingAmount:80.12,currency:'CNY',dueDate:fromYmd('2026-12-31')},
  {cardId:2,cardTails:[],paidStatus:'paid',remainingAmount:30,currency:'CNY',dueDate:fromYmd('2026-12-31')},
  {cardId:3,cardTails:[],paidStatus:'open',remainingAmount:40,currency:'USD',dueDate:fromYmd('2027-01-01')},
]})}));
const now=fromYmd('2026-12-31');
it('逾期待还并入今天，逾期待收不进入预计资金，跨年、零值和未校准分别计算',()=>{
  const bills=[{date:'2026-12-30',amount:200},{date:'2027-01-01',amount:100}];
  const arrivals=[{date:'2026-12-30',amount:1000},{date:'2027-01-01',amount:200}];
  expect(forecast(now,null,bills,arrivals)[1]).toMatchObject({date:'2027-01-01',normal:null,base:null});
  const days=forecast(now,0,bills,arrivals);
  expect(days).toHaveLength(30);
  expect(days[0]).toMatchObject({out:200,incoming:0,base:-200});
  expect(days.at(-1)).toMatchObject({date:'2027-01-29',normal:-100,base:-300});
});
it('合并账单仅剩余金额，已结损不计，部分到账分离本金和预计差额',async()=>{
  const rows=[{key:'nas.returns.destinations.v1.7.00',value:'储蓄卡'}];
  const plan={id:1,destination:'储蓄卡',due:'2027-01-01',amount:9000,expected:10000,allocations:[{amount:2000}]};
  db.returnPlan.findMany.mockResolvedValueOnce([plan,{...plan,id:2}]);
  db.appSetting.findMany.mockResolvedValueOnce(rows).mockResolvedValueOnce([{key:'nas.spend.v1.loss.2',value:'2026-12-30'}]);
  const f=await funds(7,now);
  expect(f).toMatchObject({unknown:1,principal:7000,unassigned:1,inboundMissing:0,balance:null});
  expect(f.days[0].out).toBe(8012);
  expect(f.accounts[0].days[1].incoming).toBe(8000);
  const input=setting.parse({kind:'balance',account:f.accounts[0].id,amount:0,version:f.version});
  db.appSetting.findMany.mockResolvedValueOnce(rows).mockResolvedValueOnce([]);
  await changeFunds(prisma,7,input);
  expect(db.appSetting.upsert.mock.calls[0][0].where.key).toMatch(/^nas\.funds\.v1\.7\.balance\./);
  await expect(changeFunds(prisma,7,input)).rejects.toThrow(/刷新/);
  expect(db.appSetting.upsert).toHaveBeenCalledTimes(1);
});
it('余额只接受唯一独立人民币余额，流水、多账户和额度页不推断',()=>{
  expect(balanceHint('可用余额（元）\n￥1,234.56')).toBe(123456);
  expect(balanceHint('余额：0.00')).toBe(0);
  for(const s of ['全部账户\n余额:123.00','信用卡\n余额:123.00','余额:12.00\n余额:30.00','付款 123.00 余额:5.00','卡号 1234'])
    expect(balanceHint(s)).toBeUndefined();
});
it('简报必须明确启用，关闭时不读取资金',async()=>{
  db.returnPlan.findMany.mockClear();
  db.appSetting.findFirst.mockResolvedValueOnce(null);
  expect(await dailyBrief(now)).toEqual([]);
  expect(db.returnPlan.findMany).not.toHaveBeenCalled();
});
it('开启后只生成 Bark 事件，不携带账户标识',async()=>{
  db.appSetting.findFirst.mockResolvedValueOnce({key:'nas.funds.v1.7.brief',value:'1'});
  db.appSetting.findMany.mockResolvedValueOnce([{key:'nas.returns.destinations.v1.7.00',value:'演示储蓄卡'}])
    .mockResolvedValueOnce([]);
  const events=await dailyBrief(now);
  expect(events).toMatchObject([{type:'nas_brief',refId:7,channelType:'bark',fireDate:now}]);
  expect(events[0].body).toContain('80.12');
  expect(events[0].body).not.toContain('演示储蓄卡');
});
