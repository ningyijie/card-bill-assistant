import { useState } from 'react';
import { Button, Dropdown, Flex, Tag } from 'antd';
import { Link } from 'react-router';
import type { Funds } from './Funds';
import { money } from '../pages/returns/ledger';
import { dayOffset } from '../pages/returns/ledger';

type Agenda = {date:string; pending:number; full:number; returns:{late:number;due:number;pending:number};
  claims:{cardId:number;bank:string;tail:string;month:string;kind:'up'|'tourism'}[]};
type Task = {key:string; label:string; path:string; level:number};
const store='nas.agenda.hidden.v1';
function restored():Record<string,string> {
  try { const o=JSON.parse(localStorage.getItem(store)||'{}'); return o&&typeof o==='object'?o:{}; } catch{return {};}
}
export function Attention({plan,funds,uncertain,total}:{plan:Agenda;funds?:Funds;uncertain:number;total?:number}) {
  const [until,update]=useState(restored);
  const [more,expand]=useState(false);
  const rows:Task[]=[];
  const push=(key:string,label:string,path:string,level:number)=>rows.push({key,label,path,level});
  const days=funds?.days.slice(0,7)??[];
  const risk=days.find(d=>d.base!==null&&d.base<0);
  const short=funds?.accounts.filter(a=>a.days.slice(0,7).some(d=>d.base!==null&&d.base<0))??[];
  if(short.length)push('accountRisk',short.length+' 张扣款卡余额可能不足','/cards?tab=debit',0);
  else if(risk)push('gap'+risk.date,risk.date.slice(5)+' 可能不足，核对扣款账户','/cards?tab=debit',0);
  if(funds?.budget && total!=null && total>=funds.budget*0.9)
    push('budget'+plan.date.slice(0,7)+(total>=funds.budget?'full':''),total>=funds.budget?'已达到本月预算':'月预算已用九成','/spending',2);
  for(const d of days) if(d.out) {
    const n=dayOffset(d.date,plan.date);
    push('pay'+d.date+d.out,(n===0?'今日及此前':n===1?'明日':d.date.slice(5))+' 待还 '+money(d.out),'/bills?calendar=1',n<=1?0:2);
  }
  if(plan.returns.late)push('late'+plan.returns.late,plan.returns.late+' 笔回款逾期','/returns?view=due',1);
  if(plan.returns.due)push('due'+plan.date,plan.returns.due+' 笔今日待收','/returns?view=due',1);
  if(plan.returns.pending)push('link'+plan.returns.pending,plan.returns.pending+' 笔到账待匹配','/returns?view=pending',1);
  for(const c of plan.claims)push('claim'+c.cardId+c.kind+c.month,c.bank+'（'+c.tail+'）核对'+(c.kind==='up'?' UP 金兑换':'立减金领取'),'/use?month='+c.month+'&cardId='+c.cardId,1);
  if(uncertain)push('spend'+uncertain,uncertain+' 笔消费待核对','/spending?filter=pending',2);
  if(plan.pending)push('income'+plan.pending,plan.pending+' 项实省待核对','/use?pane=savings',2);
  if(plan.full)push('full'+plan.full,plan.full+' 项渠道积分预计封顶','/use?focus=points',2);
  if(funds?.noDetails)push('missing'+funds.noDetails,funds.noDetails+' 笔本期账单缺明细','/data',2);
  const visible=rows.filter(t=>!t.level||!(until[t.key]>=plan.date)).sort((a,b)=>a.level-b.level);
  function change(value:Record<string,string>){
    update(value);try{localStorage.setItem(store,JSON.stringify(value));}catch{/* 仅本次浏览生效 */}
  }
  const hide=(key:string,month:boolean)=>{
    const end=new Date(Date.UTC(Number(plan.date.slice(0,4)),Number(plan.date.slice(5,7)),0)).toISOString().slice(0,10);
    const active=Object.fromEntries(Object.entries(until).filter(([,v])=>v>=plan.date));
    change({...active,[key]:month?end:plan.date});
  };
  if(!rows.length)return <div className="nf-note">暂无待处理事项</div>;
  return <div className="nf-stack">
    {(more?visible:visible.slice(0,3)).map(t=><div key={t.key} className="nf-line">
      <Link to={t.path} style={{flex:1}}><Tag color={['red','orange','blue'][t.level]}>{['优先','重要','核对'][t.level]}</Tag>{t.label} ›</Link>
      {!!t.level&&<Dropdown trigger={['click']} menu={{items:[{key:'day',label:'明天再看'},{key:'month',label:'本月隐藏'}],
        onClick:({key})=>hide(t.key,key==='month')}}><Button size="small" type="text" aria-label={'稍后处理'+t.label}>稍后</Button></Dropdown>}
    </div>)}
    <Flex wrap gap={6}>
      {visible.length>3&&<Button type="link" size="small" onClick={()=>expand(!more)}>{more?'收起待办':'全部 '+visible.length+' 项待办'}</Button>}
      {visible.length<rows.length&&<Button type="link" size="small" onClick={()=>change({})}>恢复本机隐藏的待办 · 不影响推送</Button>}
    </Flex>
  </div>;
}
