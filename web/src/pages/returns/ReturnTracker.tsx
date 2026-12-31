import { useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { CardRow } from '../../api/types';
import { Page } from '../../components/Layout';
import BillRecognitionLog from '../../components/BillRecognitionLog';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import '../offers/monthly-benefits.css';
import { Alert, App, Button, Empty, Flex, Input, Pagination, Popconfirm, Segmented, Select, Spin, Tag } from 'antd';
import { api } from '../../api/client';
import { ReloadOutlined, SearchOutlined } from '../../skins/icons';
import { useResource } from '../../lib/useResource';
import { balances, blank, money, normal, uniqueAccounts, type Editor, type Kind, type Ledger, type Plan, type Receipt } from './ledger';
import { ReturnEditor } from './ReturnEditor';
import { ReturnRules } from './ReturnRules';
import { ReturnDestinations } from './ReturnDestinations';
import { groupSpending } from './dailySpending';
import { DailySpending } from './DailySpendingView';
import { ReturnOverview } from './ReturnOverview';
import { BatchReceipt } from './BatchReceipt';
import type { ReceiptBatch } from './receiptBatch';
import './returns.css';

type Layout = 'daily' | 'schedule' | 'list';

const pageSize = 12;

export default function ReturnsPage() {
  const [params] = useSearchParams();
  const cards = useResource<CardRow[]>('/api/cards');
  return <Page title="回款跟踪">
    <div className="monthly-benefits">
      {cards.error && <Alert type="warning" title="卡片列表加载失败，仍可手动填写卡片"
        action={<Button size="small" onClick={cards.refresh}>重试</Button>} />}
      <ReturnTracker cards={(cards.data ?? []).filter(card => card.status !== 'closed').map(cardDisplayLabel)}
        focus={Number(params.get('plan'))} />
    </div>
  </Page>;
}

function ReturnTracker({ cards, focus }: { cards: string[]; focus: number }) {
  const { data, error, loading, refresh } = useResource<Ledger>('/api/returns');
  const { message } = App.useApp();
  const [editor, setEditor] = useState<Editor>();
  const [showLog, setShowLog] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [showDestinations, setShowDestinations] = useState(false);
  const [query, setQuery] = useSearchParams();
  const requested = query.get('view') ?? '';
  const tab = ['due','open','receipts','done','pending','closed'].includes(requested) ? requested : 'all';
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [layout, setLayout] = useState<Layout>();
  const [batch, setBatch] = useState<ReceiptBatch>();
  const panel = useRef<HTMLElement>(null);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [month, setMonth] = useState('');
  const [sourceMonth, setSourceMonth] = useState('');
  const [account, setAccount] = useState<string | 0>('');
  const today = data?.today;
  const initial = useMemo(() => today ? blank(today, '') : null, [today]);
  if (!data || !initial) return error ? <Alert type="error" title={error} action={<Button onClick={refresh}>重试</Button>} /> : <Spin />;
  const action = query.get('add');
  const activeEditor = editor ?? (action === 'plans' || action === 'receipts'
    ? { kind: action as Kind, draft: initial } : undefined);
  const plans = balances(data);
  const all = [...plans, ...data.receipts];
  const history = uniqueAccounts([...all, ...(data.rules ?? [])].map(r => r.destination));
  const accounts = uniqueAccounts([...(data.destinations ?? []), ...history]);
  const manage = () => setShowDestinations(true);
  const showReceipts = tab === 'receipts' || tab === 'pending';
  const view = focus || showReceipts ? 'list' : layout ?? (tab === 'all' ? 'daily' : 'list');
  const needle = normal(term).replace(/[¥,]/g, '');
  const matches = (fields: (string | undefined)[], cents: number[]) => !needle ||
    fields.some(s => s && normal(s).replace(/,/g, '').includes(needle)) ||
    cents.some(n => (n / 100).toFixed(2).includes(needle));
  const daily = view !== 'list' && !needle;
  const byDue = view === 'schedule';
  // 从消费月的图表进入时保留原消费范围，避免把其他月份的同日应回款也勾进来。
  const schedulePlans = byDue && sourceMonth ? plans.filter(p => p.date.startsWith(sourceMonth)) : plans;
  const monthValues = byDue ? schedulePlans.map(p => p.due) : all.map(r => r.date);
  const months = [...new Set(monthValues.map(date => date.slice(0, 7)))].sort().reverse();
  const inAccount = (r: { destination: string }) => account === 0 ? !r.destination : !account || normal(r.destination) === normal(account);
  const receipts = data.receipts.filter(r => inAccount(r) && r.date.startsWith(month));
  const pending = receipts.filter(r => !r.allocations.length);
  const selected = schedulePlans.filter(p => inAccount(p) && (byDue ? p.due : p.date).startsWith(month));
  const due = selected.filter(p => p.overdue || p.dueToday);
  const visible = selected.filter(p => tab === 'due' ? p.overdue || p.dueToday : tab === 'open' ? p.left : tab === 'done' ? !p.left && !p.closed : tab === 'closed' ? p.closed : true)
    .filter(p => matches([p.description, p.source, p.destination, p.date, p.due], [p.amount, p.expected, p.left, p.received]))
    .sort((a, b) => Number(b.id === focus) - Number(a.id === focus) || Number(!a.left) - Number(!b.left) || a.due.localeCompare(b.due));
  const listReceipts = (tab === 'pending' ? pending : receipts)
    .filter(r => matches([r.description, r.date, r.destination], [r.amount]));
  const days = daily ? groupSpending(visible, byDue) : [];
  const count = showReceipts ? listReceipts.length : daily ? days.length : visible.length;
  const first = (Math.min(page, Math.max(1, Math.ceil(count / pageSize))) - 1) * pageSize;
  const shownDays = days.slice(first, first + pageSize);
  const folded = shownDays.every(day => collapsed.includes(day.date));
  const resetList = () => { setPage(1); setCollapsed([]); };
  const go = (key: string, nextLayout = layout) => {
    const nextReceipts = key === 'receipts' || key === 'pending';
    const nextDue = nextLayout === 'schedule' && !nextReceipts;
    if (month && byDue !== nextDue) {
      const available = nextReceipts ? receipts.length : plans.some(p => inAccount(p) && (nextDue ? p.due : p.date).startsWith(month));
      if (!available) setMonth('');
    }
    if (!nextDue && sourceMonth) {
      if (!nextReceipts) setMonth(sourceMonth);
      setSourceMonth('');
    }
    setLayout(nextLayout);
    setQuery({ view: key }, { replace: true });
    resetList();
  };
  const showSchedule = (date?: string) => {
    setTerm('');
    go('all', 'schedule');
    if (!byDue) {
      setSourceMonth(month);
      setMonth('');
    }
    if (date) {
      const schedule = groupSpending(selected, true);
      const index = schedule.findIndex(day => day.date === date);
      if (index >= 0) setPage(1 + Math.floor(index / pageSize));
    }
    requestAnimationFrame(() => {
      const target = date && panel.current?.querySelector<HTMLButtonElement>('[data-due="' + date + '"]');
      if (target) target.focus({ preventScroll: true });
      (target || panel.current)?.scrollIntoView({ block: 'start' });
    });
  };
  const start = (kind: Kind) => setEditor({ kind, draft: blank(data.today, account || '') });
  const editPlan = (p: Plan) => setEditor({ kind: 'plans', id: p.id, draft: { ...p } });
  const editReceipt = (r: Receipt) => setEditor({ kind: 'receipts', id: r.id, draft: {
    ...blank(r.date), ...r, planIds: r.allocations.length ? r.allocations.map(a => a.planId) : undefined,
  } });
  const remove = (kind: Kind, id: number) => <Popconfirm title={kind === 'plans' ? '删除这笔消费计划？' : '删除这笔到账流水并恢复对应待收金额？'}
    okText="删除" cancelText="取消" onConfirm={async () => {
      try { await api.delete('/api/returns/' + kind + '/' + id); setPage(1); await refresh(); }
      catch (err) { message.error(err instanceof Error ? err.message : '删除失败'); }
    }}><Button type="text" danger size="small">删除</Button></Popconfirm>;
  const renderPlan = (p: typeof plans[number]) => <article key={p.id} className={'return-record' + (p.id === focus ? ' return-focus' : '')}>
    <div>
      <Flex gap={8} align="center" wrap>
        <Tag color={p.closed || p.overdue ? 'error' : p.dueToday ? 'warning' : !p.left ? 'success' : 'processing'}>{p.status}</Tag>
        <strong>{p.description}</strong>
        {p.fromBill && <Tag>账单识别</Tag>}
      </Flex>
      <div className="monthly-secondary">{p.date} 消费 {money(p.amount)} {p.source && ' · ' + p.source}</div>
      {p.gross && p.gross > p.amount && <div className="monthly-secondary">原价 {money(p.gross)} · {p.discountLabel || '支付优惠'} {money(p.gross - p.amount)}</div>}
      {p.closed ? <div>{p.closed} 确认损失 {money(Math.max(0, p.amount - p.received))}</div> :
        p.expected !== p.amount && <div>{p.left ? '预计' : '已实现'}净收益 {money(p.expected - p.amount)}</div>}
      <div>{p.due} 应回{p.destination ? '至 ' + p.destination : ' · 未指定收款卡'}{!!p.left && !p.notify && ' · 未开提醒'}</div>
    </div>
    <div>
      <strong className={p.overdue ? 'return-late' : ''}>{p.left ? '待收 ' + money(p.left) : '已收 ' + money(p.received)}</strong>
      <div className="monthly-secondary">已回 {money(p.received)} / 应回 {money(p.expected)}</div>
      {!!p.received && <details><summary>核对到账明细</summary>
        {data.receipts.flatMap(r => r.allocations.filter(a => a.planId === p.id).map(a =>
          <div key={r.id}>{r.date} · {money(a.amount)} <Button type="link" size="small" onClick={() => editReceipt(r)}>{r.description}</Button></div>))}
      </details>}
    </div>
    <Flex align="center" gap={4} wrap>
      {!!p.left && <Button size="small" type="primary" onClick={() => setEditor({ kind: 'receipts', draft: {
        ...blank(data.today, p.destination), amount: p.left, description: p.description + '回款', planIds: [p.id],
      } })}>登记到账</Button>}
      {!p.closed && <Button size="small" onClick={() => editPlan(p)}>编辑</Button>}
      {!p.closed && !p.received && remove('plans', p.id)}
      {(!!p.left || p.closed) && <Popconfirm title={p.closed ? '恢复待收和原提醒设置？' : '确认剩余款项无法收回？'}
        description={p.closed ? '同时撤销这笔损失。' : '停止催收，未收回的实付本金 ' + money(Math.max(0, p.amount - p.received)) + ' 计入本月损失。'}
        okText="确认" cancelText="取消" onConfirm={async () => {
          try { await api.put('/api/returns/loss/' + p.id, { close: !p.closed, left: p.left }); await refresh(); }
          catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); }
        }}><Button type="text" size="small">{p.closed ? '撤销结损' : '确认损失'}</Button></Popconfirm>}
    </Flex>
  </article>;
  return <>
    <Flex justify="space-between" gap={10} wrap>
      <Flex className="return-selects" gap={8} wrap>
        <Select aria-label="回款统计月份" value={month} onChange={m => { setMonth(m); resetList(); }}
          options={[{ value: '', label: byDue ? '全部回款月' : '全部月份' }, ...months.map(value => ({ value, label: value }))]} />
        <Select aria-label="筛选收款卡" value={account} onChange={a => { setAccount(a); resetList(); }}
          options={[{ value: '', label: '全部收款卡' }, ...(all.some(r => !r.destination) ? [{ value: 0 as const, label: '未指定收款卡' }] : []),
            ...accounts.map(value => ({ value, label: value }))]} />
        <Button aria-label="刷新" title="刷新" icon={<ReloadOutlined />} loading={loading} onClick={refresh} />
      </Flex>
      <Flex gap={8} wrap className="return-actions">
        <Button onClick={() => start('plans')}>记消费</Button>
        <Button type="primary" onClick={() => start('receipts')}>记回款</Button>
        <Button onClick={() => setShowRules(true)}>回款规则</Button>
        <Button onClick={manage}>收款卡</Button>
      </Flex>
    </Flex>
    {error && <Alert type="error" title={error} />}
    <ReturnOverview rows={selected} data={data} showSchedule={showSchedule} onDue={() => {
      setTerm('');
      go('due');
      requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'start' }));
    }} />
    <div className="monthly-secondary return-daily-note">{byDue
      ? '按预计回款日和收款卡汇总，已回金额含跨月到账。待收日期优先。'
      : '按消费日汇总，含跨月回款。到账流水按到账日统计，共 ' + money(receipts.reduce((n, r) => n + r.amount, 0)) + '。'}
      <Link to={'/spending' + (month && !byDue ? '?month=' + month : '')}>查看扣除垫资后的真实消费 ›</Link>
      <Button type="link" size="small" onClick={() => setShowLog(true)}>识别日志</Button>
    </div>
    {showLog && <BillRecognitionLog onClose={() => setShowLog(false)} />}
    {!!pending.length && <Alert type="warning" title={pending.length + ' 笔到账待匹配 · ' + money(pending.reduce((n, r) => n + r.amount, 0))}
      action={<Button size="small" onClick={() => { setTerm(''); go('pending'); }}>去匹配</Button>} />}
    <section className="monthly-panel return-panel" ref={panel}>
      {byDue && sourceMonth && <div className="return-summary return-origin">
        <span>仅统计 {sourceMonth} 的消费</span>
        <Button type="link" size="small" onClick={() => { setSourceMonth(''); resetList(); }}>查看全部消费月份</Button>
      </div>}
      <div className="return-toolbar">
        <div className="return-filters" role="group" aria-label="回款状态">{[
          { key: 'all', label: '全部消费' }, { key: 'due', label: '到期未收 ' + due.length },
          { key: 'receipts', label: '到账流水' }, { key: 'open', label: '待收' }, { key: 'done', label: '已收齐' },
          { key: 'pending', label: '待匹配 ' + pending.length },
          ...(plans.some(p => p.closed) ? [{ key: 'closed', label: '已结损' }] : []),
        ].map(item => <Button key={item.key} aria-pressed={item.key === tab} type={item.key === tab ? 'primary' : 'text'}
          onClick={() => go(item.key)}>{item.label}</Button>)}</div>
        <Input className="return-search" aria-label="搜索回款记录" placeholder="搜索标题、卡尾或金额"
          prefix={<SearchOutlined />} allowClear value={term} onChange={e => { setTerm(e.target.value); resetList(); }} />
        {needle && <div className="return-search-summary" role="status">已筛选 {count} 笔 · 仅筛选明细
          <Button type="link" size="small" onClick={() => { setTerm(''); resetList(); }}>清空搜索</Button></div>}
        {!needle && !showReceipts && !!plans.length && <div className="return-views">
          <Segmented<Layout> aria-label="消费展示方式" value={view}
            options={[{ value: 'daily', label: '按消费日' }, { value: 'schedule', label: '按预计回款日' }, { value: 'list', label: '逐笔明细' }]}
            onChange={value => go(tab, value)} />
          {daily && !!count && <Button type="link" size="small" onClick={() => setCollapsed(folded ? [] : shownDays.map(day => day.date))}>
            {folded ? '全部展开' : '全部收起'}
          </Button>}
        </div>}
      </div>
      {!count && <Empty description={needle ? '当前范围未找到匹配记录' : all.length ? '当前范围暂无记录' : '从一笔消费开始，设置预计回款日'}>
        {!all.length && <Button type="primary" onClick={() => start('plans')}>上传截图或手填消费</Button>}
      </Empty>}
      {daily && count > 0 && <DailySpending key={view} days={shownDays} today={data.today} byDue={byDue}
        register={group => setBatch(byDue && sourceMonth ? { ...group, label: group.label + ' · 限 ' + sourceMonth + ' 消费' } : group)}
        collapsed={collapsed} toggle={date => setCollapsed(prev => prev.includes(date)
          ? prev.filter(day => day !== date) : [...prev, date])} renderPlan={renderPlan} />}
      {!showReceipts && !daily && visible.slice(first, first + pageSize).map(renderPlan)}
      {showReceipts && listReceipts.slice(first, first + pageSize).map(r => <article className="return-record" key={r.id}>
        <div>
          <strong>{r.description} · {money(r.amount)}</strong>
          <div className="monthly-secondary">{r.date} 到账 · {r.destination || '未指定收款卡'}</div>
        </div>
        <div>{r.allocations.length ? r.allocations.map(a => {
          const plan = plans.find(p => p.id === a.planId);
          return <div key={a.planId}>{plan?.date} {plan?.description} · {money(a.amount)}</div>;
        }) : <Tag color="warning">待匹配</Tag>}</div>
        <Flex gap={4}><Button size="small" onClick={() => editReceipt(r)}>{r.allocations.length ? '调整匹配' : '匹配消费'}</Button>{remove('receipts', r.id)}</Flex>
      </article>)}
      {count > pageSize && <Pagination simple current={first / pageSize + 1} onChange={n => { setPage(n); setCollapsed([]); }}
        total={count} pageSize={pageSize} showSizeChanger={false} />}
    </section>
    {batch && <BatchReceipt batch={batch} today={data.today} onClose={() => setBatch(undefined)}
      onSaved={() => { setBatch(undefined); void refresh(); }} />}
    {showRules && <ReturnRules data={data} destinations={accounts} refresh={refresh} close={() => setShowRules(false)} />}
    {activeEditor && <ReturnEditor refresh={refresh} editor={activeEditor} data={data} cards={cards} destinations={accounts} manage={manage}
      close={() => { setEditor(undefined); if (action) go(tab); }} saved={() => {
        setEditor(undefined);
        setTerm('');
        if (activeEditor.kind === 'receipts') go('receipts');
        else go('all', byDue ? 'daily' : layout);
        setMonth(''); setAccount('');
        void refresh();
      }} />}
    {showDestinations && <ReturnDestinations saved={data.destinations ?? []} history={history}
      close={() => setShowDestinations(false)} refresh={refresh} />}
  </>;
}
