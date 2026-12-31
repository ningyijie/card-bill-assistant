import { useState } from 'react';
import { Alert, Button, InputNumber, Progress, Spin } from 'antd';
import { useResource } from '../lib/useResource';
import { useDataChanged } from '../lib/dataChanged';
import { money, normal } from '../pages/returns/ledger';
import { hasDetails, type Summary } from './SpendSummary';
import { useFunds } from './Funds';

type Payment={date:string;kind:string;account:string;description:string;amount:number};
export function anomalies(rows:Payment[],total:number){
  const seen=new Set<string>();
  return rows.flatMap(r=>{
    if(r.kind!=='spend'||!r.amount)return [];
    const key=JSON.stringify([r.date,normal(r.account),normal(r.description),r.amount]);
    const duplicate=seen.has(key);
    seen.add(key);
    if(!duplicate&&r.amount<Math.max(100000,0.2*total))return [];
    return [{...r,reason:duplicate?'同卡同日同名同额，请核对':'单笔大额'}];
  });
}
export function MoneyReport({data,current}:{data:Summary&{rows:Payment[]};current:string}){
  const state=useFunds();
  const [edit,set]=useState<number|null>();
  const [open,show]=useState(false);
  const s=data.trend.at(-1)!;
  const year=s.month.slice(0,4);
  const end=year===current.slice(0,4)?current:year+'-12';
  const annual=useResource<Summary>(open?'/api/returns/spending?month='+end+'&year=1&summary=1':null);
  useDataChanged(annual.refresh);
  const months=annual.data?.trend.filter(m=>m.month.startsWith(year)&&(hasDetails(m)||m.advance||m.realized||m.pending))??[];
  const sum=(key:'total'|'advance'|'pending'|'realized'|'loss')=>months.reduce((n,m)=>n+m[key],0);
  const budget=state.info?.budget??0;
  const unusual=anomalies(data.rows,s.total);
  return <section className="sp-panel nf-stack">
    <div className="nf-line"><b>{s.month} 消费复盘</b>
      <Button size="small" onClick={()=>show(!open)}>{open?'收起年度复盘':year+' 年复盘'}</Button></div>
    {state.info&&<div className="nf-line">
      <span>{budget?'每月预算 '+money(budget):'尚未设置每月预算'}</span>
      {edit===undefined?<Button size="small" onClick={()=>set(budget?budget/100:null)}>设置预算</Button>:<>
        <InputNumber aria-label="每月预算" min={0} max={999999999.99} precision={2} prefix="¥" value={edit} onChange={set} placeholder="清空即停用"/>
        <Button size="small" loading={state.busy} onClick={async()=>{
          if(await state.save({kind:'budget',amount:edit?Math.round(edit*100):null}))set(undefined);
        }}>{edit?'保存预算':'停用预算'}</Button>
        <Button type="text" size="small" onClick={()=>set(undefined)}>取消</Button></>}
    </div>}
    {state.problem&&<Alert title={state.problem} type="warning" action={<Button onClick={state.refresh}>重新加载预算</Button>}/>}
    {!!budget&&hasDetails(s)&&<div>
      <div className={s.total>budget?'nf-risk':''}>{s.total>budget?'已超出 ':'剩余 '}{money(Math.abs(s.total-budget))} · 按当前预算和已知明细</div>
      <Progress percent={Math.max(0,Math.min(100,Math.round(100*s.total/budget)))} status={s.total>budget?'exception':'normal'} showInfo={false}/>
    </div>}
    {!!unusual.length&&<details><summary>大额或疑似重复 · {unusual.length} 笔</summary>
      <div className="nf-note">单笔至少 1,000 元且达到月净消费的 20%，或同卡同日同名同额。仅提示，金额不作调整。</div>
      {unusual.map((r,i)=><div className="nf-line" key={i}><span>{r.date} · {r.account} · {r.description}</span><b>{money(r.amount)} · {r.reason}</b></div>)}
    </details>}
    {open&&<div className="nf-home nf-stack">
      {annual.error?<Alert title={annual.error} type="warning" action={<Button onClick={annual.refresh}>重新加载年度数据</Button>}/>:!annual.data?<Spin/>:<>
        <b>截至 {end} · 有记录 {months.length} 个月</b>
        {months.length>0&&<div className="nf-metrics">
          <div>真实消费<b>{money(sum('total'))}</b></div><div>已剔除垫资<b>{money(sum('advance'))}</b></div>
          <div>已结清差额<b>{money(sum('realized'))}</b></div><div>已计入损失<b>{money(sum('loss'))}</b></div>
        </div>}
        <span className="nf-note">按已导入明细汇总，缺失月份不补零。已结清差额单列，待核对 {sum('pending')} 笔。</span>
      </>}
    </div>}
  </section>;
}
