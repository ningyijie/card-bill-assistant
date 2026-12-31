import { spendingTitle } from './dailySpending';
import { dayOffset, matchTitle, money, normal, type balances, type Ledger } from './ledger';
import '../../nas/funds.css';

type Rows=ReturnType<typeof balances>;
export function merchantStats(rows:Rows,data:Ledger) {
  const last=new Map<number,string>();
  for(const r of data.receipts) for(const a of r.allocations)
    if((last.get(a.planId)??'')<r.date) last.set(a.planId,r.date);
  const groups=new Map<string,{name:string;items:Rows}>();
  for(const p of rows){
    const name=matchTitle(p.description,data.rules)?.keyword || spendingTitle(p);
    const key=normal(name);
    const g=groups.get(key)??{name,items:[]};
    g.items.push(p);
    groups.set(key,g);
  }
  return Array.from(groups.values(),({name,items})=>{
    const open=items.filter(p=>p.left>0);
    const done=items.filter(p=>!p.left&&!p.closed&&last.has(p.id)).map(p=>{
      const date=last.get(p.id)!;
      return {date,duration:dayOffset(date,p.date),onTime:date<=p.due};
    }).sort((a,b)=>b.date.localeCompare(a.date));
    const mean=(list:typeof done)=>list.reduce((n,r)=>n+r.duration,0)/list.length;
    return {name, count:items.length, late:open.filter(p=>p.overdue).length,
      left:open.reduce((n,p)=>n+p.left,0),
      principal:open.reduce((n,p)=>n+Math.max(0,p.amount-p.received),0),
      age:open.reduce((n,p)=>Math.max(n,dayOffset(data.today,p.date)),0),
      loss:items.filter(p=>p.closed).reduce((n,p)=>n+Math.max(0,p.amount-p.received),0),
      done:done.length, onTime:done.filter(p=>p.onTime).length,
      average:done.length?mean(done).toFixed(1):null,
      change:done.length>=6?Math.round(10*(mean(done.slice(0,3))-mean(done.slice(3,6))))/10:null};
  }).sort((a,b)=>b.late-a.late||b.principal-a.principal);
}

export function MerchantRisk({rows,data}:{rows:Rows;data:Ledger}) {
  const groups=merchantStats(rows,data);
  if(!groups.length)return null;
  return <details className="ro-merchant">
    <summary>垫资本金 {money(groups.reduce((n,g)=>n+g.principal,0))} · 按商户或标题查看</summary>
    <div className="nf-stack">
      <span className="nf-note">按所选消费与标题规则归组。本金为每笔未结清实付减去已收，最低为零。按时率仅看已收齐记录。</span>
      {groups.map(g=><div className="nf-line" key={g.name}>
        <div><b>{g.name} · {g.count} 笔</b>
          <div>占用 {money(g.principal)} · 待收 {money(g.left)}{g.left>0?' · 最长 '+g.age+' 天':''}</div>
          <span className="nf-note">{g.done?'按时 '+Math.round(100*g.onTime/g.done)+'%（'+g.onTime+'/'+g.done+'）· 平均 '+g.average+' 天':'暂无收齐记录'}
            {g.change!==null && (g.change===0?' · 近三笔与前三笔持平':' · 近三笔比前三笔平均'+(g.change>0?'慢':'快')+Math.abs(g.change)+' 天')}</span>
        </div>
        <strong className="nf-risk">{g.late>0?'逾期 '+g.late+' 笔 ':''}{g.loss>0?'已结损 '+money(g.loss):''}</strong>
      </div>)}
    </div>
  </details>;
}
