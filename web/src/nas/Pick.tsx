import { useState } from 'react';
import { Select } from 'antd';
import { Link } from 'react-router';
import { formatMoney } from '../lib/money';
import { recommendations, type LinkedReward } from './priority';
import type { SpendGoal } from '../pages/offers/MonthlyGoals';
import type { Line } from './Wallet';
import './funds.css';

export type PickContext = { goals:SpendGoal[]; benefits:LinkedReward[]; today:string };
type Card = {id:number; label:string};
const prefs = ['综合','返现','积分','里程','年费'] as const;
type Mode = typeof prefs[number];
const storage = 'nas.pick.preference';
function preference():Mode {
  try { return prefs.find(p=>p===localStorage.getItem(storage)) ?? '综合'; }
  catch { return '综合'; }
}
const value = (l:Line) => l.unit==='元' ? l.delta : l.worth ? l.delta*l.worth/1000 : 0;
const accepts = (l:Line, mode:Mode) => mode==='综合'|| (mode==='返现'&&l.unit==='元') ||
  (mode==='积分'&&['积分','分','UP金'].includes(l.unit)) || (mode==='里程'&&l.unit==='里程');

// 同一卡只取最有依据的一项，不推断活动可叠加，也不直接比较不同单位的数值。
export function rankCards(cards:Card[],lines:Line[],ctx:PickContext,mode:Mode,amount:number) {
  const goals=recommendations(ctx.goals,ctx.benefits,ctx.today).filter(x=>x.priority<4 && (x.goal.byCount||x.goal.currency==='CNY'));
  return cards.flatMap(card=>{
    const own=lines.filter(l=>!l.reference && (l.trialIds??l.ids).includes(card.id));
    const limit=own.find(l=>l.name.endsWith('渠道积分'));
    const matches=own.filter(l=>accepts(l,mode)&&l.delta>0 && (!limit||limit===l||!['积分','分'].includes(l.unit)||l.name==='悦卡奖励积分'));
    const best=matches.sort((a,b)=>Number(a.unknown)-Number(b.unknown)||value(b)-value(a))[0];
    const target=goals.find(x=>x.goal.card.id===card.id&&(mode!=='年费'||x.goal.annual));
    if(!best&&(!target||!['综合','年费'].includes(mode))) return [];
    const g=target?.goal;
    const gap=g?.remaining;
    const after=gap && gap>0 ? Math.max(0,Math.round((gap-(g.byCount?1:amount))*100)/100) : undefined;
    const goal=g && target ? g.name+' · '+g.endsOn.slice(5)+' 截止 · '+target.reason+
      (after===undefined?'':after===0?'，本笔如合格即可达标':'，本笔后还差 '+(g.byCount?after+' 笔':formatMoney(after))) : '';
    return [{card, best, goal, score:best?value(best):0, urgent:!!g?.annual&&['综合','年费'].includes(mode),
      date:g?.endsOn??'', cap:limit&&!limit.unknown&&limit.earned>=limit.cap?limit.name+'已封顶':''}];
  }).sort((a,b)=>Number(b.urgent)-Number(a.urgent)||(a.urgent?a.date.localeCompare(b.date):0)||
    Number(!!a.best?.unknown)-Number(!!b.best?.unknown)||b.score-a.score||Number(!!b.goal)-Number(!!a.goal));
}
export function SmartPick({cards,lines,context,plan}:{cards:Card[];lines:Line[];context:PickContext;plan:string}) {
  const [mode,change]=useState<Mode>(preference);
  const params=new URLSearchParams(plan);
  const amount=Number(params.get('plan'));
  const rows=rankCards(cards,lines,context,mode,amount);
  return <section className="nf-home nf-stack" aria-label="本笔选卡建议">
    <div className="nf-line"><strong>{params.get('channel')} · {formatMoney(amount)}</strong>
      <Select value={mode} aria-label="选卡偏好" options={prefs.map(value=>({value}))} onChange={v=>{
        change(v); try { localStorage.setItem(storage,v); } catch { /* 仅本次 */ }
      }}/></div>
    {rows.slice(0,2).map(({card,goal,best,score,cap},i)=><div key={card.id} className="nf-stack">
      <b>{i?'备选':'优先核对'} · {card.label}</b>
      {best && <span>{best.name} +{best.delta} {best.unit}{best.unit!=='元'&&score>0?'（约 '+formatMoney(score)+'）':''}
        {best.unknown?' · 缺消费明细，按零起算':''}
        {best.name==='悦卡奖励积分'&&best.earned>=best.cap?' · 封顶后仅基础分':''}</span>}
      {best && <span className="nf-note">{best.detail}</span>}
      {goal&&<div>{goal}</div>}{cap&&<span className="nf-note">{cap}</span>}
    </div>)}
    {!rows.length&&<Link to="/cards?tab=points">暂无可推荐的卡，查看条件和上限 ›</Link>}
    <small className="nf-note">综合优先考虑未达标年费，再按单项估值排序。未估值奖励仅列参考。需核对商户、笔数和渠道，试算不计入实省。</small>
  </section>;
}
