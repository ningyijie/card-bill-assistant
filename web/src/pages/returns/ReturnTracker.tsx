import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { CardRow } from '../../api/types';
import { Page } from '../../components/Layout';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import '../offers/monthly-benefits.css';
import { Alert, App, Button, Empty, Flex, Pagination, Popconfirm, Segmented, Select, Spin, Tag } from 'antd';
import { api } from '../../api/client';
import { ReloadOutlined } from '../../skins/icons';
import { useResource } from '../../lib/useResource';
import { balances, blank, money, normal, totals, uniqueAccounts, type Editor, type Kind, type Ledger, type Plan, type Receipt } from './ledger';
import { ReturnEditor } from './ReturnEditor';
import { ReturnRules } from './ReturnRules';
import { ReturnDestinations } from './ReturnDestinations';
import { groupSpending } from './dailySpending';
import { DailySpending } from './DailySpendingView';
import './returns.css';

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
  const [showRules, setShowRules] = useState(false);
  const [showDestinations, setShowDestinations] = useState(false);
  const [query, setQuery] = useSearchParams();
  const requested = query.get('view') ?? '';
  const tab = ['due','open','receipts','done','pending'].includes(requested) ? requested : 'all';
  const [page, setPage] = useState(1);
  const [layout, setLayout] = useState<'daily' | 'list'>();
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [month, setMonth] = useState('');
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
  const months = [...new Set(all.map(r => r.date.slice(0, 7)))].sort().reverse();
  const scoped = (r: { destination: string; date: string }) => (account === 0 ? !r.destination : !account || normal(r.destination) === normal(account)) && r.date.startsWith(month);
  const receipts = data.receipts.filter(scoped);
  const pending = receipts.filter(r => !r.allocations.length);
  const selected = plans.filter(scoped);
  const sum = totals(selected);
  const due = selected.filter(p => p.overdue || p.dueToday);
  const visible = selected.filter(p => tab === 'due' ? p.overdue || p.dueToday : tab === 'open' ? p.left : tab === 'done' ? !p.left : true)
    .sort((a, b) => Number(b.id === focus) - Number(a.id === focus) || Number(!a.left) - Number(!b.left) || a.due.localeCompare(b.due));
  const listReceipts = tab === 'pending' ? pending : receipts;
  const showReceipts = tab === 'receipts' || tab === 'pending';
  // 消费概览先按日看。到期处理和单笔提醒仍可直接定位原记录。
  const daily = !showReceipts && !focus && (layout ? layout === 'daily' : tab === 'all');
  const days = daily ? groupSpending(visible) : [];
  const count = showReceipts ? listReceipts.length : daily ? days.length : visible.length;
  const first = (Math.min(page, Math.max(1, Math.ceil(count / pageSize))) - 1) * pageSize;
  const shownDays = days.slice(first, first + pageSize);
  const folded = shownDays.every(day => collapsed.includes(day.date));
  const resetList = () => { setPage(1); setCollapsed([]); };
  const go = (key: string) => { setQuery({ view: key }, { replace: true }); resetList(); };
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
        <Tag color={p.overdue ? 'error' : p.dueToday ? 'warning' : !p.left ? 'success' : 'processing'}>{p.status}</Tag>
        <strong>{p.description}</strong>
        {p.fromBill && <Tag>账单识别</Tag>}
      </Flex>
      <div className="monthly-secondary">{p.date} 消费 {money(p.amount)} {p.source && ' · ' + p.source}</div>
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
      <Button size="small" onClick={() => editPlan(p)}>编辑</Button>
      {!p.received && remove('plans', p.id)}
    </Flex>
  </article>;
  return <>
    <Flex justify="space-between" gap={10} wrap>
      <Flex className="return-selects" gap={8} wrap>
        <Select aria-label="回款统计月份" value={month} onChange={m => { setMonth(m); resetList(); }}
          options={[{ value: '', label: '全部月份' }, ...months.map(value => ({ value, label: value }))]} />
        <Select aria-label="筛选收款卡" value={account} onChange={a => { setAccount(a); resetList(); }}
          options={[{ value: '', label: '全部收款卡' }, ...(all.some(r => !r.destination) ? [{ value: 0 as const, label: '未指定收款卡' }] : []),
            ...accounts.map(value => ({ value, label: value }))]} />
        <Button aria-label="刷新" title="刷新" icon={<ReloadOutlined />} loading={loading} onClick={refresh} />
      </Flex>
      <Flex gap={8} wrap>
        <Button onClick={() => start('plans')}>记消费</Button>
        <Button type="primary" onClick={() => start('receipts')}>记回款</Button>
        <Button onClick={() => setShowRules(true)}>回款规则</Button>
        <Button onClick={manage}>收款卡</Button>
      </Flex>
    </Flex>
    {error && <Alert type="error" title={error} />}
    <div className="monthly-balance return-balance">
      <div className="monthly-total">
        <span>待收余额 · {selected.filter(p => p.left).length} 笔</span>
        <strong>{money(sum.left)}</strong>
        <span>已回 {sum.expected ? (100 * sum.received / sum.expected).toFixed(1) : 0}%</span>
      </div>
      <div className="monthly-breakdown">
        <div className="monthly-sources">
          <div><span>消费总额</span><strong>{money(sum.spent)}</strong></div>
          <div><span>应回金额</span><strong>{money(sum.expected)}</strong></div>
          <div><span>已匹配回款</span><strong>{money(sum.received)}</strong></div>
        </div>
        <div className="monthly-shares return-bar"><i style={{ width: (sum.expected ? 100 * sum.received / sum.expected : 0) + '%' }} /></div>
        <Flex gap={14} wrap>
          <span>今日待收 <b>{money(sum.due)}</b></span>
          <span className={sum.overdue ? 'return-late' : ''}>逾期未收 <b>{money(sum.overdue)}</b></span>
        </Flex>
      </div>
    </div>
    <div className={'monthly-secondary' + (daily ? ' return-daily-note' : '')}>按消费日汇总，含跨月回款。到账流水按到账日统计，共 {money(receipts.reduce((n, r) => n + r.amount, 0))}。</div>
    {!!pending.length && <Alert type="warning" title={pending.length + ' 笔到账待匹配 · ' + money(pending.reduce((n, r) => n + r.amount, 0))}
      action={<Button size="small" onClick={() => go('pending')}>去匹配</Button>} />}
    <section className="monthly-panel return-panel">
      <div className="return-toolbar">
        <div className="return-filters" role="group" aria-label="回款状态">{[
          { key: 'all', label: '全部消费' }, { key: 'due', label: '到期未收 ' + due.length },
          { key: 'receipts', label: '到账流水' }, { key: 'open', label: '待收' }, { key: 'done', label: '已收齐' },
          { key: 'pending', label: '待匹配 ' + pending.length },
        ].map(item => <Button key={item.key} aria-pressed={item.key === tab} type={item.key === tab ? 'primary' : 'text'}
          onClick={() => go(item.key)}>{item.label}</Button>)}</div>
        {!showReceipts && !!selected.length && <div className="return-views">
          <Segmented<'daily' | 'list'> aria-label="消费展示方式" value={daily ? 'daily' : 'list'}
            options={[{ value: 'daily', label: '按日汇总' }, { value: 'list', label: '逐笔明细' }]}
            onChange={value => { setLayout(value); go(tab); }} />
          {daily && !!count && <Button type="link" size="small" onClick={() => setCollapsed(folded ? [] : shownDays.map(day => day.date))}>
            {folded ? '全部展开' : '全部收起'}
          </Button>}
        </div>}
      </div>
      {!count && <Empty description={all.length ? '当前范围暂无记录' : '从一笔消费开始，设置预计回款日'}>
        {!all.length && <Button type="primary" onClick={() => start('plans')}>上传截图或手填消费</Button>}
      </Empty>}
      {daily && count > 0 && <DailySpending days={shownDays} today={data.today}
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
    {showRules && <ReturnRules data={data} destinations={accounts} refresh={refresh} close={() => setShowRules(false)} />}
    {activeEditor && <ReturnEditor refresh={refresh} editor={activeEditor} data={data} cards={cards} destinations={accounts} manage={manage}
      close={() => { setEditor(undefined); if (action) go(tab); }} saved={() => {
        setEditor(undefined); setMonth(''); setAccount(''); go(activeEditor.kind === 'receipts' ? 'receipts' : 'all'); void refresh();
      }} />}
    {showDestinations && <ReturnDestinations saved={data.destinations ?? []} history={history}
      close={() => setShowDestinations(false)} refresh={refresh} />}
  </>;
}
