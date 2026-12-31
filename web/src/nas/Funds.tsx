import { useRef, useState } from 'react';
import { Alert, Button, Flex, InputNumber, Modal, Segmented, Select, Switch } from 'antd';
import { Link } from 'react-router';
import { api } from '../api/client';
import { useResource } from '../lib/useResource';
import { useDataChanged } from '../lib/dataChanged';
import { money } from '../pages/returns/ledger';
import { displayDate } from '../lib/displayDate';
import './funds.css';

type Day = {date:string; out:number; incoming:number; base:number|null; normal:number|null};
type Account = {id:string; name:string; amount:number|null; time:string|null; days:Day[]};
export type Funds = {
  date:string; version:string; days:Day[]; accounts:Account[]; balance:number|null;
  cards:{id:number;name:string;account?:string}[];
  bills:{date:string;amount:number;name:string;card:number|null;account?:string}[];
  brief:boolean; budget:number; unknown:number; overdue:number; noAccount:number;
  unassigned:number; inboundMissing:number; unlinked:number; principal:number; noDetails:number;
};
const url='/api/returns/funds';
export function useFunds() {
  const state=useResource<Funds>(url);
  useDataChanged(state.refresh);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function save(change:object,version=state.data?.version) {
    if(busy||!state.data?.version) return false;
    setBusy(true); setError('');
    try {
      await api.put(url,{...change,version});
      if(!await state.refresh()) throw new Error('已保存，请刷新查看最新余额');
      return true;
    } catch(e) {
      setError(e instanceof Error?e.message:'保存失败，请刷新后再试');
      return false;
    } finally {setBusy(false);}
  }
  return {...state,info:state.data?.days?.length?state.data:undefined,busy,save,problem:error||state.error};
}
type State=ReturnType<typeof useFunds>;
const amount=(n:number|null)=>n==null?'待校准':money(n);
export function outlook(days:Day[],mode:'base'|'normal') {
  const first=days.find(d=>(d[mode]??0)<0);
  return {first, out:days.reduce((n,d)=>n+d.out,0),incoming:days.reduce((n,d)=>n+d.incoming,0),
    lowest:days.reduce((a,b)=>(a[mode]??0)<=(b[mode]??0)?a:b)};
}

function BalanceEditor({row,state,close}:{row:Account;state:State;close:()=>void}) {
  const initialVersion=useRef(state.info?.version);
  const [value,set]=useState<number|null>(row.amount===null?null:row.amount/100);
  const [hint,show]=useState('');
  const [reading,read]=useState(false);
  const file=useRef<HTMLInputElement>(null);
  async function extract(image:File) {
    read(true);show('');set(null);
    try {
      const form=new FormData(); form.append('images',image);
      const {id}=await api.uploadForm<{id:string}>('/api/bill-images?purpose=debit',form);
      for(let i=0;i<100&&file.current;i++){
        const batch=await api.get<{status:string;pages:{balanceCents?:number}[]}>('/api/bill-images/'+encodeURIComponent(id));
        if(batch.status==='ready'){
          const n=batch.pages[0]?.balanceCents;
          if(n==null) throw new Error('未读到唯一明确的余额，请手填。');
          set(n/100);show('已从截图预填，请核对卡片、余额及截图时间。');return;
        }
        await new Promise(resolve=>setTimeout(resolve,800));
      }
      throw new Error('识别超时，请手填');
    } catch(e){show(e instanceof Error?e.message:'读取失败');}
    finally {read(false);}
  }
  async function submit(n:number|null) {
    if(await state.save({kind:'balance',account:row.id,amount:n===null?null:Math.round(n*100)},initialVersion.current)) close();
  }
  return <Modal title={'校准余额 · '+row.name} open onCancel={close} onOk={()=>submit(value)}
    okText="确认当前余额" okButtonProps={{disabled:reading||value===null}} confirmLoading={state.busy}>
    <p>只填写当前可用人民币余额。已到账的回款包含在余额内，流水不会再次加减。</p>
    <Flex gap={8} wrap><InputNumber aria-label="当前可用余额" prefix="¥" value={value} precision={2} min={0} max={999999999.99}
      disabled={reading} onChange={set} style={{width:200}}/>
      <input hidden type="file" ref={file} accept="image/png,image/jpeg" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f) void extract(f);}}/>
      <Button loading={reading} onClick={()=>file.current?.click()}>读取余额截图</Button>
      {row.amount!==null&&<Button disabled={reading||state.busy} onClick={()=>submit(null)}>清除余额</Button>}
    </Flex>
    <p className="nf-note">{hint||'可上传单张储蓄卡余额页。截图只用于预填，不导入流水。'}</p>
    {state.problem&&<Alert type="warning" title={state.problem}/>}
  </Modal>;
}

function Accounts({state,onImport}:{state:State;onImport?:(name:string)=>void}) {
  const [edit,choose]=useState<string>();
  const f=state.info!;
  const row=f.accounts.find(a=>a.id===edit);
  return <>
    <div className="nf-note">余额是手动快照。还款或到账后请重新校准，改名或移除常用卡会清除该卡的余额和扣款关联。</div>
    {f.accounts.map(a=>{
      const week=outlook(a.days.slice(0,7),'base');
      return <div className="nf-line" key={a.id}>
        <div><strong>{a.name} · {amount(a.amount)}</strong>
          <div className="nf-note">{a.time?displayDate(a.time,{time:true})+' 校准 · ':''}7 天扣款 {money(week.out)} · 预计回款 {money(week.incoming)}</div>
          {week.first&&<b className="nf-risk">不含回款，{week.first.date} 起可能不足</b>}
        </div><Flex wrap align="center" gap={8}>
          {onImport&&<><Link to={'/spending?account='+encodeURIComponent(a.name)}>查看流水</Link>
            <Button size="small" onClick={()=>onImport(a.name)}>导入流水</Button></>}
          <Button size="small" onClick={()=>choose(a.id)}>校准余额</Button>
        </Flex>
      </div>;
    })}
    {!onImport&&<Link to="/cards?tab=debit">管理储蓄卡 ›</Link>}
    {!!f.accounts.length&&<details><summary>指定信用卡扣款账户</summary>
      <p className="nf-note">仅用于预测，合并账单按主账单所属卡计算，不会发起扣款。</p>
      {f.cards.map(c=><div key={c.id} className="nf-line">{c.name}
        <Select aria-label={c.name+'扣款账户'} placeholder="未指定" allowClear value={c.account} disabled={state.busy}
          style={{width:180,maxWidth:'100%'}} options={f.accounts.map(a=>({value:a.id,label:a.name}))}
          onChange={v=>state.save({kind:'pay',card:c.id,account:v||null})}/></div>)}
    </details>}
    {row&&<BalanceEditor row={row} state={state} close={()=>choose(undefined)}/>}
  </>;
}

function Trend({days,mode}:{days:Day[];mode:'base'|'normal'}) {
  const v=days.map(d=>d[mode]??0);
  const min=Math.min(...v,0),max=Math.max(...v,0);
  const y=(n:number)=>84-76*(n-min)/(max-min||1);
  const x=(i:number)=>4+392*i/(v.length-1);
  return <svg className="nf-trend" role="img" aria-label="每日预计期末余额，低于零的日期标红" viewBox="0 0 400 96" preserveAspectRatio="none">
    <path d={'M0 '+y(0)+' H400'} stroke="currentColor" strokeDasharray="4 3" opacity=".45"/>
    <polyline points={v.map((n,i)=>x(i)+','+y(n)).join(' ')} fill="none" stroke="var(--primary)" strokeLinejoin="round" strokeWidth="2.5"/>
    {v.map((n,i)=><circle key={i} cx={x(i)} cy={y(n)} r={n<0?3:2} fill={n<0?'var(--ant-color-error)':'var(--primary)'}><title>{days[i].date+' '+money(n)}</title></circle>)}
  </svg>;
}
function Calendar({state}:{state:State}) {
  const f=state.info!;
  const [mode,setMode]=useState<'base'|'normal'>('base');
  const [scope,select]=useState('');
  const [length,range]=useState(30);
  const account=f.accounts.find(a=>a.id===scope);
  const days=(account?.days??f.days).slice(0,length);
  const {first,lowest,out,incoming}=outlook(days,mode);
  return <div className="nf-stack">
    <Flex gap={8} wrap justify="space-between">
      <Segmented value={mode} onChange={setMode} options={[{label:'保守预测',value:'base'},{label:'含预计回款',value:'normal'}]}/>
      <Segmented value={length} onChange={range} options={[{label:'7 天',value:7},{label:'30 天',value:30}]}/>
      <Select aria-label="预测账户" style={{minWidth:135,maxWidth:'100%'}} value={scope} onChange={select}
        options={[{label:'全部资金',value:''},...f.accounts.map(a=>({value:a.id,label:a.name}))]}/>
    </Flex>
    <div className="nf-note">从今天起，人民币已知待还 {money(out)}，预计回款 {money(incoming)}。逾期待还并入今天，逾期待收 {money(f.overdue)} 不计入预测。{account?'单卡只包含已指定的收付。':'只合计已填余额。'}</div>
    {(f.unknown+f.unassigned+f.inboundMissing>0)&&<div className="nf-note">30 天内有 {f.unknown} 笔未知金额或外币未计入，{f.unassigned} 笔扣款和 {f.inboundMissing} 笔回款未分配到常用卡。</div>}
    {f.accounts.some(a=>(!account||a.id===account.id)&&a.time&&Date.now()-Date.parse(a.time)>86400000)&&
      <div className="nf-risk">余额已超过 24 小时，请在下方重新校准。</div>}
    {lowest[mode]===null?<Alert title="请先校准余额，再查看资金缺口" type="info"/>:<>
      <strong className={first?'nf-risk':''}>{first?first.date+' 首次出现缺口 · ':''}最低日末余额 {amount(lowest[mode])}（{lowest.date.slice(5)}）</strong>
      <Trend days={days} mode={mode}/>
      <Flex justify="space-between" className="nf-note"><span>{days[0].date}</span><span>虚线为零余额</span><span>{days.at(-1)?.date}</span></Flex>
    </>}
    <div className="nf-table nf-note"><span>日期</span><span>预计回款</span><span>待还</span><span>日末余额</span></div>
    {days.filter((d,i)=>!i||d.incoming||d.out).map(d=><div key={d.date}>
      <div className="nf-table"><b>{d.date.slice(5)}</b><span>{d.incoming?money(d.incoming):'—'}</span><span>{d.out?money(d.out):'—'}</span>
        <b className={(d[mode]??0)<0?'nf-risk':''}>{amount(d[mode])}</b></div>
      {f.bills.filter(b=>(!account||account.id===b.account)&&(b.date<f.date?f.date:b.date)===d.date).map((b,i)=>
        <Link className="nf-bill" key={i} to={b.card?'/bills?cardId='+b.card:'/bills'}>{b.name} · {b.date} 应还 {money(b.amount)} ›</Link>)}
    </div>)}
    <Link to="/returns?view=open">查看待收消费 ›</Link>
    <Accounts state={state}/>
  </div>;
}

export function Funding({state,mode='home',onImport}:{state:State;mode?:'home'|'cards'|'bills'|'brief';onImport?:(name:string)=>void}) {
  const [open,show]=useState(false);
  const f=state.info;
  if(!f) return state.error?<Button size="small" onClick={state.refresh}>重新加载资金信息</Button>:null;
  const w=outlook(f.days.slice(0,7),'base');
  const stale=f.accounts.filter(a=>a.time&&Date.now()-Date.parse(a.time)>86400000).length;
  const count=f.accounts.filter(a=>a.amount!==null).length;
  const warning=state.problem&&<Alert type="warning" title={state.problem} action={<Button onClick={state.refresh}>刷新</Button>}/>;
  if(mode==='brief')return <section className="sp-panel"><div className="nf-line"><strong>每日资金简报 · Bark</strong>
    <Switch aria-label="每日资金简报" checked={f.brief} loading={state.busy} onChange={on=>state.save({kind:'brief',on})}/></div>
    <p className="nf-note">随每日提醒发送未来 7 天待还、预计回款、资金缺口与待办摘要到已启用的 Bark 渠道，包含金额。独立到期提醒保持不变。</p>{warning}</section>;
  return <>
    {mode==='home'&&<div className="nf-stack nf-home today-money">
      <div className="nf-line"><span>未来 7 天已知待还</span><Button type="link" size="small" onClick={()=>show(true)}>资金日历 ›</Button></div>
      <strong className="today-amount">{money(w.out)}</strong>
      <div className="nf-metrics"><div>已填可用余额<b>{amount(f.balance)}</b></div><div>预计回款<b>{money(w.incoming)}</b></div></div>
      {w.first&&<span className="nf-risk">{w.first.date.slice(5)} 起预计缺口最高 {money(-w.lowest.base!)}（不含回款）</span>}
      <div className="nf-note">已填 {count}/{f.accounts.length} 张 · {stale?stale+' 张余额超 24 小时 · ':''}非实时余额{f.unknown?' · 30 天内另有 '+f.unknown+' 笔未知或外币账单':''}</div>
    </div>}
    {mode!=='home'&&<Button onClick={()=>show(true)}>资金日历</Button>}
    {mode==='cards'&&<div className="nf-stack"><Accounts state={state} onImport={onImport}/></div>}
    {warning}
    <Modal open={open} title="资金日历" footer={null} width={720} onCancel={()=>show(false)} destroyOnHidden>
      {warning}<Calendar state={state}/>
    </Modal>
  </>;
}
export function FundsEntry({mode}:{mode:'cards'|'bills'|'brief'}) {
  const state=useFunds();
  return <Funding state={state} mode={mode}/>;
}
