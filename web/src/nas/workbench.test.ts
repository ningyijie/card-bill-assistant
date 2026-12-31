import { expect, test } from 'vitest';
import { rankCards } from './Pick';
import { holdingRows, type Book } from './CardValue';
import { anomalies } from './MoneyReport';
import { balances, blank, type Ledger } from '../pages/returns/ledger';
import { merchantStats } from '../pages/returns/MerchantRisk';
import { matchStatement } from '../pages/returns/statementMatch';
import type { Line } from './Wallet';
const ctx={today:'2026-12-31',goals:[],benefits:[]};
const cards=[{id:1,label:'一'},{id:2,label:'二'}];
const line={name:'积分',unit:'分',ids:[1,2],key:'1',delta:1000,worth:2,amount:0,cap:2000,earned:0,detail:'',unknown:false,warn:90};
test('共享试算只推荐适用卡，估值不相加，渠道封顶不抹掉悦卡基础分',()=>{
  const lines:Line[]=[{...line,name:'里程',unit:'里程',trialIds:[2]}, {...line,ids:[1],name:'微信渠道积分',earned:2000,delta:0},
    {...line,ids:[1],name:'悦卡奖励积分',earned:2000,delta:100}];
  expect(rankCards(cards,lines,ctx,'里程',500).map(r=>r.card.id)).toEqual([2]);
  expect(rankCards(cards,lines,ctx,'积分',500)[0].score).toBe(0.2);
  expect(rankCards(cards,lines,ctx,'返现',500)).toHaveLength(0);
  expect(rankCards(cards,[...lines,{...line,unit:'元',delta:10}],ctx,'综合',500)[0].score).toBe(10);
});
test('持卡价值包含无收益卡，分母缺失不计算净收益率，同名有效服务才提示重叠',()=>{
  const rows=holdingRows(cards.map(c=>({...c,services:[{name:'贵宾厅',active:true,remaining:1}],assets:{},needs:[],purchases90:0,spendYtd:0})) as Book['cards'],
    [{month:'2026-12',fees:[{cardId:1,amount:50}],cardSavings:[]}]);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({net:-5000,ratio:'—'});
  expect(rows[1].overlap).toHaveLength(1);
});
test('重复消费只提示，同额垫资不参与异常消费',()=>{
  const p={amount:990,date:ctx.today,description:'订单',account:'甲',kind:'spend'};
  expect(anomalies([p,p,{...p,kind:'advance'},{...p,account:'乙'}],5000)).toHaveLength(1);
});
const plan={...blank('2026-12-01','甲'),id:1,amount:9900,expected:10000,due:'2026-12-10',description:'示例'};
const ledger:Ledger={today:ctx.today,plans:[plan],receipts:[]};
test('同卡小额差异仅提示，异卡、工资及过期不提供匹配',()=>{
  const row={...blank(plan.due,'甲'),amount:9950,description:'入账'};
  const match=matchStatement(ledger,[row],'',7);
  expect(match.matches).toEqual([]);
  expect(match.unmatched.get(0)).toContain('少到账');
  for(const v of [{destination:'乙'},{date:'2026-12-27'},{description:'工资'}])
    expect(matchStatement(ledger,[{...row,...v}],'',7).unmatched.get(0)).not.toContain('少到账');
});
test('分次收齐按最后到账日算时效，已结损不计本金',()=>{
  const data={...ledger,plans:[plan,{...plan,id:2},{...plan,id:3,closed:ctx.today}],
    receipts:['2026-12-11','2026-12-04'].map((date,i)=>({...blank(date),amount:7000,id:i+1,allocations:[{planId:1,amount:5000},{planId:2,amount:2000}]}))};
  expect(merchantStats(balances(data),data)[0]).toMatchObject({principal:5900,done:1,onTime:0,average:'10.0',loss:9900,late:1});
});
