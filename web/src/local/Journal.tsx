import { useState, type FormEvent } from 'react';
import { cents, conflicts, currency, describe, nextBatch, ref, stamp, today, type Book, type Change, type Ref } from './model';

type Props = {
  book: Book;
  save: (items: Change[]) => Promise<void>;
  run: (fn: () => Promise<void>) => void;
  sync: () => void;
  refresh: () => void;
};
type Draft = Extract<Change, { kind: 'plan' | 'receipt' }>;
type Target = { target: Ref | string; label: string; left: number; destination: string; date: string };
function matches(a: Target['target'], b?: Target['target']) {
  if (typeof a === 'string') return a === b;
  return typeof b === 'object' && b.id === a.id;
}
function targets(book: Book, editing?: string) {
  const rows: Target[] = [];
  for (const p of book.pending) {
    if (p.kind === 'plan') rows.push({ target: p.uid, label: p.data.description, left: p.data.expected,
      destination: p.data.destination, date: p.data.date });
  }
  for (const p of book.nas?.plans ?? []) {
    if (!p.closed && p.left > 0) rows.push({ target: ref(p), label: p.description, left: p.left, destination: p.destination, date: p.date });
  }
  return rows.filter(r => !book.pending.some(c => c.kind === 'receipt' && c.uid !== editing && matches(r.target, c.target)));
}

function Editor({ book, kind, draft, run, save, cancel }: Pick<Props, 'book' | 'run' | 'save'> & {
  kind: Draft['kind']; draft?: Draft; cancel: () => void;
}) {
  const plan = draft?.kind === 'plan' ? draft.data : undefined;
  const initial = draft?.data;
  const choices = targets(book, draft?.uid);
  const selected = draft?.kind === 'receipt' && draft.target
    ? choices.findIndex(t => matches(t.target, draft.target)) : -1;
  const [target, setTarget] = useState(selected);
  const [amount, setAmount] = useState(initial ? (initial.amount / 100).toFixed(2) : '');
  const [name, setName] = useState(initial?.description ?? '');
  const [destination, setDestination] = useState(initial?.destination ?? '');
  const receipt = kind === 'receipt';
  const day = today();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const get = (key: string) => String(form.get(key) ?? '').trim();
    run(async () => {
      const entry = { amount: cents(amount.trim()), date: get('date'), description: name.trim(), destination: destination.trim() };
      if (!entry.description) throw new Error('请输入摘要');
      if ([name, destination, get('source')].some(s => /\d{12,}/.test(s.normalize('NFKC').replace(/[\s-]/g, '')))) {
        throw new Error('请使用简称和卡尾，无需填写完整卡号或流水号');
      }
      const uid = draft?.uid ?? crypto.randomUUID();
      let change: Draft;
      if (receipt) {
        const chosen = choices[target];
        if (chosen && (entry.amount > chosen.left || entry.date < chosen.date)) throw new Error('请核对到账金额和日期');
        if (chosen?.destination && entry.destination !== chosen.destination) throw new Error('收款卡与所选消费不一致');
        change = { uid, kind, data: entry, target: chosen?.target };
      } else {
        const due = get('due');
        if (due < entry.date) throw new Error('预计回款日不能早于消费日');
        change = { uid, kind, data: { ...entry, due, source: get('source'), expected: get('expected') ? cents(get('expected')) : entry.amount } };
      }
      await save(draft ? book.pending.map(c => c.uid === uid ? change : c) : [...book.pending, change]);
      cancel();
    });
  }
  return <form className="panel stack" onSubmit={submit}>
    <div className="line"><h2>{receipt ? '记回款' : '记回款消费'}</h2><button type="button" onClick={cancel}>取消</button></div>
    {receipt && <label>匹配消费
      <select value={target} onChange={e => {
        const index = Number(e.target.value);
        setTarget(index);
        const chosen = choices[index];
        if (chosen) {
          setAmount((chosen.left / 100).toFixed(2));
          setDestination(chosen.destination);
          setName(chosen.label + ' 回款');
        }
      }}>
        <option value={-1}>暂不匹配，稍后在 NAS 核对</option>
        {choices.map((c, i) => <option key={i} value={i}>{c.date} · {c.label} · {currency(c.left)}</option>)}
      </select>
    </label>}
    {draft && conflicts(draft, book.nas) && <p className="warning">原消费已变化，请重新选择要匹配的消费并核对待收金额。</p>}
    <label>摘要<input required maxLength={120} value={name} onChange={e => setName(e.target.value)} placeholder="商户或用途" /></label>
    <label>{receipt ? '到账金额（元）' : '实付金额（元）'}<input required inputMode="decimal" value={amount}
      onChange={e => setAmount(e.target.value)} placeholder="0.00" /></label>
    <label>{receipt ? '到账日期' : '消费日期'}<input required type="date" name="date" defaultValue={initial?.date ?? day} min="1970-01-01" max={day} /></label>
    {!receipt && <>
      <label>付款卡<input name="source" defaultValue={plan?.source} list="sources" maxLength={80} placeholder="简称和尾号，可不填" /></label>
      <datalist id="sources">{book.nas?.cards.map(c => <option value={c.name} key={c.id}/>)}</datalist>
      <label>应回金额（元）<input inputMode="decimal" name="expected" placeholder="默认等于实付" defaultValue={plan && (plan.expected / 100).toFixed(2)}/></label>
      <label>预计回款日<input required type="date" name="due" min="1970-01-01" max="2200-12-31" defaultValue={plan?.due ?? day}/></label>
    </>}
    <label>收款卡<input value={destination} onChange={e => setDestination(e.target.value)} list="destinations"
      maxLength={80} placeholder="简称和尾号，可不填"/></label>
    <datalist id="destinations">{book.nas?.destinations.map(d => <option value={d} key={d}/>)}</datalist>
    <button className="primary" type="submit">保存到本机</button>
    <small>仅在手动同步后，NAS 才会更新账目和提醒。</small>
  </form>;
}

function Records({ book, run, save }: Pick<Props, 'book' | 'run' | 'save'>) {
  const [tab, setTab] = useState('账单');
  const [filter, setFilter] = useState('');
  const [size, setSize] = useState(30);
  const nas = book.nas;
  if (!nas) return <section className="panel stack"><h2>还没有 NAS 副本</h2>
    <p>可直接在本机记账。首次读取 NAS 后，这里会显示信用卡、账单和回款记录。</p></section>;
  const visible = (...parts: string[]) => parts.join(' ').includes(filter.trim());
  let count = 0;
  function slice<T>(items: T[]) { count = items.length; return items.slice(0, size); }
  const rows = tab === '账单' ? slice(nas.bills.filter(b => visible(b.name, b.period))).map(b => {
    const pending = book.pending.some(c => c.kind === 'paid' && c.target.id === b.id);
    return <article key={b.id}>
      <div className="line"><strong>{b.name}</strong><b>{b.paid ? '已结清' : b.left == null ? '待补金额' : currency(b.left, b.currency)}</b></div>
      <div className="line"><small>{b.period} 账单 · {b.due} 到期</small>
        {!b.paid && !!b.left && b.left > 0 && <button disabled={pending} onClick={() => {
          if (confirm('确认已还清「' + b.name + '」' + b.period + ' 账单？仅登记状态，不会发起扣款。')) {
            run(() => save([...book.pending, { uid: crypto.randomUUID(), kind: 'paid', target: ref(b),
              amount: b.left!, currency: b.currency, label: b.name, period: b.period }]));
          }
        }}>{pending ? '待同步' : '标记已还'}</button>}
      </div>
    </article>;
  }) : tab === '消费' ? slice(nas.plans.filter(p => visible(p.description, p.source, p.destination, p.date))).map(p =>
    <article key={p.id}><div className="line"><strong>{p.description}</strong><b>{p.closed ? '已结损' : p.left ? '待收 ' + currency(p.left) : '已收齐'}</b></div>
      <small>{p.date} · 实付 {currency(p.amount)} · 应回 {currency(p.expected)} · {p.due} 到期 {p.source}</small></article>) :
    tab === '到账' ? slice(nas.receipts.filter(r => visible(r.description, r.date, r.destination))).map(r =>
      <article key={r.id}><div className="line"><strong>{r.description}</strong><b>{currency(r.amount)}</b></div><small>{r.date} {r.destination}</small></article>) :
      slice(nas.cards.filter(c => visible(c.name))).map(c => <article className="line" key={c.id}><strong>{c.name}</strong><small>每月 {c.statementDay} 日出账</small></article>);
  return <section className="panel">
    <div className="line"><h2>NAS 副本</h2><small>不含待同步更改</small></div>
    <nav>{['账单', '消费', '到账', '卡片'].map(t => <button key={t} aria-pressed={tab === t} onClick={() => { setTab(t); setFilter(''); setSize(30); }}>{t}</button>)}</nav>
    <input type="search" aria-label="搜索副本" value={filter} onChange={e => { setFilter(e.target.value); setSize(30); }} placeholder="搜索当前列表"/>
    {rows.length ? rows : <p>暂无相应记录</p>}
    {count > size && <button onClick={() => setSize(size + 30)}>查看更多（剩余 {count - size} 笔）</button>}
  </section>;
}

export default function Journal({ book, save, run, refresh, sync }: Props) {
  const [editor, setEditor] = useState<{ kind: Draft['kind']; draft?: Draft }>();
  const { nas, pending } = book;
  const linked = new Set(pending.flatMap(r => (r.kind === 'receipt' || r.kind === 'bill') && typeof r.target === 'string' ? [r.target] : []));
  const batch = new Set(nextBatch(pending));
  if (editor) return <Editor {...editor} book={book} run={run} save={save} cancel={() => setEditor(undefined)}/>;
  return <>
    <section className="hero">
      <div className="line"><span>保存在本机</span><span className="badge">手动同步</span></div>
      <div className="figure">{pending.length} <span>笔待同步</span></div>
      <p>{nas ? '上次读取 NAS · ' + stamp(nas.time) : '未连接账本 · 可以离线记录'}</p>
      <div className="bar"><button onClick={refresh}>{nas ? '刷新 NAS 副本' : '读取 NAS'}</button>
        {nas && !!pending.length && <button onClick={sync}>同步到 NAS</button>}</div>
    </section>
    <div className="bar"><button className="primary" onClick={() => setEditor({ kind: 'plan' })}>＋ 记消费</button>
      <button onClick={() => setEditor({ kind: 'receipt' })}>＋ 记回款</button></div>
    {!!pending.length && <section className="panel"><h2>待同步记录</h2>
      {pending.length > batch.size && <p>本批将提交 {batch.size} 笔，余下记录可在完成后继续手动同步。</p>}
      {pending.map((c, i) => <article key={c.uid}>
        <div className="line"><strong>{i + 1}. {c.kind === 'paid' ? '结清 · ' + c.label : describe(c)}</strong><b>{c.kind === 'paid' ? currency(c.amount, c.currency) : c.kind === 'card' ? '' : currency(c.data.amount)}</b></div>
        {c.kind === 'paid' && <small>{c.period} 账单</small>}
        {pending.length > batch.size && <small>{batch.has(c) ? '本批同步' : '后续批次'}</small>}
        {conflicts(c, nas) && <p className="warning">NAS 记录有变化，请核对后修改或移除本机登记。</p>}
        {c.kind === 'bill' && <small>{c.data.due} 到期 · {c.data.paid ? '已还清' : '未还清'}</small>}
        {c.kind === 'card' && <small>出账日 {c.data.statementDay} 日 · 还款日 {c.data.dueDay} 日</small>}
        {(c.kind === 'plan' || c.kind === 'receipt') && <small>{c.data.date} {c.data.destination} {c.kind === 'plan'
          ? ' · 应回 ' + currency(c.data.expected) + ' · ' + c.data.due + ' 到期' : c.target ? ' · 已选择消费' : ' · 未匹配'}</small>}
        {linked.has(c.uid) ? <small>已有本机关联记录，请先处理关联项。</small> :
          <div className="tools">{(c.kind === 'plan' || c.kind === 'receipt') && <button onClick={() => setEditor({ kind: c.kind, draft: c })}>修改</button>}
            <button onClick={() => {
              if (confirm('移除「' + describe(c) + '」的本机登记？不会删除 NAS 记录。')) run(() => save(pending.filter(r => r.uid !== c.uid)));
            }}>移除</button></div>}
      </article>)}
    </section>}
    <Records book={book} save={save} run={run}/>
  </>;
}
