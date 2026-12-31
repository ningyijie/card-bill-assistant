import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client';
import { addDays, today, ymd } from '../../lib/dates';
import { ApiError } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { loadLedgerData } from '../bills/ledger-data';
import { customBillView } from '../bills/custom-bills';
import { normalize, outstanding } from './ledger';
import { lossDates, lossQuery } from './loss';

const digest = (s:string) => createHash('sha256').update(s).digest('hex');
const keyOf = (name:string) => digest(normalize(name));
const prefix = (id:number) => 'nas.funds.v1.' + id + '.';
const namesKey = (id:number) => 'nas.returns.destinations.v1.' + id + '.';
const cents = z.int().min(0).max(99999999999);
const key = z.string().regex(/^[a-f0-9]{64}$/);
export const setting = z.discriminatedUnion('kind', [
  z.object({kind:z.literal('balance'), account:key, amount:cents.nullable()}),
  z.object({kind:z.literal('pay'), card:z.int().positive(), account:key.nullable()}),
  z.object({kind:z.literal('budget'), amount:cents.nullable()}),
  z.object({kind:z.literal('brief'), on:z.boolean()}),
]).and(z.object({version:key}));

async function settings(id:number, db:Prisma.TransactionClient) {
  const rows = await db.appSetting.findMany({where:{OR:[prefix(id),namesKey(id)].map(s=>({key:{startsWith:s}}))},
    orderBy:{key:'asc'},select:{key:true,value:true}});
  const values = new Map(rows.filter(r=>r.key.startsWith(prefix(id))).map(r=>[r.key.slice(prefix(id).length),r.value]));
  const accounts = rows.filter(r=>r.key.startsWith(namesKey(id))).map(({value:name})=>{
    const id = keyOf(name);
    const snapshot = values.get('balance.'+id);
    const [amount, time] = snapshot ? JSON.parse(snapshot) as [number,string] : [null,null];
    return {id,name,amount,time};
  });
  return {version:digest(JSON.stringify(rows)),accounts,values};
}

export async function changeFunds(tx:Prisma.TransactionClient,id:number,input:z.infer<typeof setting>) {
  const current = await settings(id,tx);
  if (input.version!==current.version) throw new ApiError(409,'资金设置已变化，请刷新后再试');
  if ('account' in input && input.account && !current.accounts.some(a=>a.id===input.account))
    throw new ApiError(400,'请重新选择储蓄卡');
  if (input.kind==='pay' && !await tx.card.findFirst({
    where:{id:input.card,hidden:false,status:'active'},select:{id:true}
  })) throw new ApiError(400,'请重新选择在用信用卡');
  const path = prefix(id);
  const [key,value] = input.kind==='balance' ? [path+'balance.'+input.account,input.amount===null?null:JSON.stringify([input.amount,new Date().toISOString()])]
    : input.kind==='pay' ? [path+'pay.'+input.card,input.account]
    : input.kind==='brief' ? [path+'brief',input.on?'1':null]
    : [path+'budget',input.amount ? String(input.amount) : null];
  if (value===null) await tx.appSetting.deleteMany({where:{key}});
  else await tx.appSetting.upsert({where:{key},create:{key,value},update:{value}});
}

// 移除常用卡时只清除资金设置，重新添加同名卡不复用旧余额。
export async function forgetBalance(tx:Prisma.TransactionClient,id:number,name:string) {
  const hash = keyOf(name);
  await tx.appSetting.deleteMany({where:{OR:[{key:prefix(id)+'balance.'+hash},{key:{startsWith:prefix(id)+'pay.'},value:hash}]}});
}

type Due = {date:string; amount:number; account?:string};
export function forecast(now:Date, opening:number|null, bills:Due[], pending:Due[]) {
  let base=opening, normal=opening;
  const start=ymd(now);
  const events = new Map<string,{out:number;incoming:number}>();
  for (const row of [...bills,...pending]) events.set(row.date<start?start:row.date,{out:0,incoming:0});
  for (const b of bills) events.get(b.date<start?start:b.date)!.out+=b.amount;
  for (const p of pending) if (p.date>=start) events.get(p.date)!.incoming+=p.amount;
  return Array.from({length:30},(_,i)=>{
    const date=ymd(addDays(now,i));
    const {out,incoming}=events.get(date)??{out:0,incoming:0};
    if(base!==null) base-=out;
    if(normal!==null) normal+=incoming-out;
    return {date,out,incoming,base,normal};
  });
}

export async function funds(id:number,now=today()) {
  const date=ymd(now), end=ymd(addDays(now,29));
  const [cfg,ledger,custom,plans,losses,unlinked] = await Promise.all([
    settings(id,prisma),loadLedgerData({},now),
    prisma.customReminderOccurrence.findMany({where:{suspended:false,status:'open',businessType:{not:'general'},targetDate:{lte:addDays(now,29)}}}),
    prisma.returnPlan.findMany({select:{id:true,due:true,amount:true,expected:true,destination:true,allocations:{select:{amount:true}}}}),
    prisma.appSetting.findMany(lossQuery),
    prisma.returnReceipt.count({where:{allocations:{none:{}}}}),
  ]);
  const {accounts,values,version}=cfg;
  const cards=ledger.scopeCards.filter(c=>c.status==='active').map(c=>({
    id:c.id,name:c.bankName+' '+(c.displayLast4||c.cardLast4),account:values.get('pay.'+c.id)
  }));
  const all = [...ledger.rows,...custom.map(c=>customBillView(c,now))];
  const open = all.filter(b=>b.paidStatus!=='paid' && ymd(b.dueDate)<=end);
  const bills=open.flatMap(b=>b.currency==='CNY' && b.remainingAmount!=null && b.remainingAmount>0?[{
    date:ymd(b.dueDate),amount:Math.round(b.remainingAmount*100),card:b.cardId,
    name:'customName' in b?b.customName:b.bankName+' '+b.cardTails.join('、'),
    account:b.cardId?values.get('pay.'+b.cardId):undefined
  }]:[]).sort((a,b)=>a.date.localeCompare(b.date));
  const closed=lossDates(losses);
  const pending=plans.flatMap(p=>{
    const left=outstanding(p);
    return closed.has(p.id)||left<=0?[]:[{date:p.due,amount:left,account:p.destination?keyOf(p.destination):undefined,
      principal:Math.max(0,p.amount-(p.expected-left))}];
  });
  const tracked=accounts.filter(a=>a.amount!==null);
  const balance=tracked.length?tracked.reduce((sum,a)=>sum+a.amount!,0):null;
  const days=forecast(now,balance,bills,pending);
  const assigned=new Set(accounts.map(a=>a.id));
  const inflow=pending.filter(p=>p.date>=date&&p.date<=end);
  const perAccount=accounts.map(a=>{
    const items=bills.filter(b=>b.account===a.id);
    const receipts=inflow.filter(p=>p.account===a.id);
    return {...a,days:forecast(now,a.amount,items,receipts)};
  });
  return {date,version,days,bills,cards,accounts:perAccount,balance,brief:values.has('brief'),budget:Number(values.get('budget')??0),
    unlinked,unknown:open.filter(b=>b.remainingAmount==null||b.currency!=='CNY').length,
    unassigned:bills.filter(b=>!assigned.has(b.account??'')).length,
    inboundMissing:inflow.filter(p=>!assigned.has(p.account??'')).length,
    noAccount:pending.filter(p=>!p.account).length,
    overdue:pending.filter(p=>p.date<date).reduce((n,p)=>n+p.amount,0),
    principal:pending.reduce((n,p)=>n+p.principal,0),
    noDetails:ledger.rows.filter(b=>b.period===date.slice(0,7)&&!b.hasDetails&&b.amount!=null&&b.amount>0).length};
}
