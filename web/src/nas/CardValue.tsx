import { Alert, Button, Spin } from 'antd';
import { Link } from 'react-router';
import { useResource } from '../lib/useResource';
import { useDataChanged } from '../lib/dataChanged';
import { money, normal } from '../pages/returns/ledger';
import { incomeReport } from './Earnings';
import './funds.css';
import './spending.css';

export type Book = {date:string;cards:{id:number;label:string;spendYtd:number;purchases90:number;needs:string[];
  services:{name:string;active:boolean;remaining:number}[];assets:Record<string,{name:string;balance:number;expires?:string}>}[]};
export function holdingRows(cards:Book['cards'],months:Parameters<typeof incomeReport>[0]){
  const income=incomeReport(months);
  const owners=new Map<string,Set<number>>();
  for(const c of cards) for(const s of c.services) if(s.active&&s.remaining>0){
    const key=normal(s.name);
    const ids=owners.get(key)??new Set<number>();
    ids.add(c.id);owners.set(key,ids);
  }
  return cards.map(c=>{
    const item=income.perCard.find(i=>i.id===c.id);
    const net=item?.net??0;
    const overlap=c.services.filter(s=>s.active&&s.remaining>0&&(owners.get(normal(s.name))?.size??0)>1);
    return {...c,net,saved:item?.saved??0,cost:item?.cost??0,overlap,
      ratio:c.spendYtd>0?(100*net/c.spendYtd).toFixed(2)+'%':'—'};
  }).sort((a,b)=>a.net-b.net||a.purchases90-b.purchases90);
}
export function CardValue(){
  const book=useResource<Book>('/api/offers/portfolio?activity=1');
  const year=book.data?.date?.slice(0,4);
  const earnings=useResource<Parameters<typeof incomeReport>[0]>(year?'/api/offers/earnings?year='+year:null);
  useDataChanged(()=>Promise.all([book.refresh(),earnings.refresh()]));
  if(book.error||earnings.error)return <Alert type="warning" title="持卡数据暂不可用"
    action={<Button onClick={()=>{void book.refresh();void earnings.refresh();}}>重新加载</Button>}/>;
  if(!book.data?.cards||!earnings.data)return <Spin/>;
  const rows=holdingRows(book.data.cards,earnings.data);
  return <div className="nf-stack">
    <div className="nf-home nf-stack">
      <div className="nf-line"><strong>{year} 年持卡价值 · {rows.length} 张在用卡</strong><Link to="/use?pane=savings">核对实省 ›</Link></div>
      <div className="nf-metrics">
        <div>已归卡净收益<b>{money(rows.reduce((n,c)=>n+c.net,0))}</b></div>
        <div>年费尚未抵回<b>{rows.filter(c=>c.net<0&&c.cost>0).length} 张</b></div>
        <div>近 90 天未见消费<b>{rows.filter(c=>!c.purchases90).length} 张</b></div>
      </div>
      <span className="nf-note">按净收益从低到高。净收益率＝（去重实省 − 已记年费净支出）÷ 本年人民币账单净消费。未归卡、未兑换奖励和服务标价不计。新卡或明细不全时请先核对账单。</span>
    </div>
    <div className="sp-panels">
    {rows.map(c=><section className="sp-panel nf-stack" key={c.id}>
      <div className="nf-line"><b>{c.label}</b><strong className={c.net<0?'nf-risk':''}>净收益 {money(c.net)}</strong></div>
      <div className="nf-metrics"><div>实省<b>{money(c.saved)}</b></div><div>年费净支出<b>{money(c.cost)}</b></div>
        <div>账单净消费<b>{money(c.spendYtd)}</b></div><div>净收益率<b>{c.ratio}</b></div></div>
      <span className="nf-note">{c.purchases90?'近 90 天识别到 '+c.purchases90+' 笔消费':'近 90 天未见消费明细'}
        {c.overlap.length>0?' · 多卡同名权益待核对 '+c.overlap.map(s=>s.name).join('、'):''}</span>
      <div className="nf-line"><Link to={'/use?pane=savings&cardId='+c.id}>查看收益</Link>
        <Link to={'/cards?tab=points&cardId='+c.id}>奖励条件</Link><Link to="/cards?tab=annual">年费管理</Link></div>
    </section>)}
    </div>
  </div>;
}
