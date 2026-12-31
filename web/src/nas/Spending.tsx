import { MoneyReport } from './MoneyReport';
import { useState } from 'react';
import { Alert, App, Button, Empty, Flex, Input, Modal, Pagination, Popconfirm, Select, Spin, Tag } from 'antd';
import dayjs from 'dayjs';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api/client';
import { Page } from '../components/Layout';
import { useResource } from '../lib/useResource';
import { useDataChanged } from '../lib/dataChanged';
import { blank, money, type Editor, type Ledger } from '../pages/returns/ledger';
import { ReturnEditor } from '../pages/returns/ReturnEditor';
import { StatementImport } from '../pages/returns/StatementImport';
import { DebitImport, debitAccounts } from './DebitCards';
import { hasDetails, SpendSummary, type Summary } from './SpendSummary';

const labels = { spend:'日常消费', refund:'消费退款', transfer:'资金划转', repayment:'还款', reward:'优惠奖励', income:'入账', advance:'回款垫资', ignore:'不计入' };
type Kind = keyof typeof labels;
type Row = {
  key: string; account: string; type: 'credit' | 'debit'; amount: number; date: string; description: string;
  kind: Kind; category: string; manual: boolean; pending: boolean; candidates: number[]; planId?: number; originalDate?: string;
};
type Report = Summary & { rows: Row[]; plans: {
  id:number; source:string; description:string; amount:number; date:string; received:number; linked:boolean; closed?:string;
}[] };
const own = (r: Row) => r.kind === 'spend' || r.kind === 'refund';
const filters = { all:'全部流水', pending:'待核对', own:'计入消费', ...labels };
const options = (obj: Record<string,string>) => Object.entries(obj).map(([value,label]) => ({ value,label }));

function Ranking({ data, byCard }: { data: Report; byCard?: boolean }) {
  const [expand, setExpand] = useState(false);
  const sums = new Map<string, number>();
  const add = (key: string, n: number) => sums.set(key, (sums.get(key) || 0) + n);
  for (const r of data.rows.filter(own)) add(byCard ? r.account : r.category, r.amount);
  const month = data.trend[data.trend.length-1].month;
  for (const p of data.plans) if (p.closed?.startsWith(month) && p.amount > p.received) {
    add(byCard ? p.source || '未指定付款卡' : '垫资损失', p.amount - p.received);
  }
  const list = [...sums].sort((a,b) => b[1] - a[1]);
  const max = Math.max(1, ...list.map(([,v]) => v));
  return <section className="sp-panel">
    <strong>{byCard ? '付款卡排行' : '消费分类'}</strong>
    {!list.length && <p className="sp-muted">暂无计入消费的记录</p>}
    {list.slice(0, expand ? list.length : 5).map(([name, value]) => <div className="sp-rank" key={name}>
      <Flex justify="space-between" gap={8}><span>{name}</span><b>{money(value)}</b></Flex>
      <div className="sp-track"><div style={{ width: Math.max(0,value) * 100 / max + '%', background: byCard ? 'var(--primary)' : '#198877' }} /></div>
    </div>)}
    {list.length > 5 && <Button type="link" onClick={() => setExpand(!expand)}>{expand ? '收起' : '查看全部 ' + list.length + ' 项'}</Button>}
  </section>;
}

function Correction({ row, data, month, close, saved }: { row: Row; data: Report; month: string; close: () => void; saved: () => void }) {
  const available = data.plans.filter(p => row.candidates.includes(p.id) && !p.linked);
  const [kind, setKind] = useState<Kind>(row.pending && available.length ? 'advance' : row.kind);
  const [category, setCategory] = useState(row.category);
  const [planId, setId] = useState(row.planId ?? (available.length === 1 ? available[0].id : undefined));
  const [busy, setBusy] = useState(false);
  const { message } = App.useApp();
  const choices = data.plans.filter(p => row.candidates.includes(p.id));
  const needLink = kind === 'advance' && (!!available.length || !!row.planId);
  async function save(action: 'set' | 'reset' | 'delete') {
    setBusy(true);
    try {
      if (action === 'delete') await api.delete('/api/returns/debit/' + row.date + '/' + row.key);
      else await api.put('/api/returns/spending', { month, key: row.key, kind: action === 'reset' ? null : kind,
        planId: action === 'set' && needLink ? planId : undefined,
        category: kind === 'spend' ? category.trim() || '其他' : undefined });
      saved();
    } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); }
    finally { setBusy(false); }
  }
  return <Modal open title="核对流水" onCancel={close} okText="确认分类" onOk={() => save('set')} confirmLoading={busy}
    okButtonProps={{ disabled: needLink && !planId }}>
    <div className="return-form">
      <strong>{row.description} · {money(Math.abs(row.amount))}</strong>
      <span>{row.date} · {row.account}</span>
      <Select aria-label="流水性质" value={kind} options={options(labels).filter(o => row.amount > 0
        ? !['income','refund'].includes(o.value) : !['advance','spend'].includes(o.value))} onChange={setKind} />
      {kind === 'spend' && <Input aria-label="消费分类" placeholder="消费分类" value={category} onChange={e => setCategory(e.target.value)} maxLength={16} />}
      {needLink && <Select aria-label="关联垫资" value={planId} placeholder="选择对应的回款记录" onChange={setId}
        options={choices.map(p => ({ value:p.id, disabled:p.linked && row.planId !== p.id,
          label:'#' + p.id + ' · ' + p.date + ' · ' + p.description + ' · ' + (p.source || '未指定卡') + (p.linked && p.id !== row.planId ? '（已关联）' : '') }))} />}
      {needLink && choices.filter(p => p.id === planId).map(p => <span key={p.id}>
        {p.date} · {p.source || '未指定付款卡'} · {p.description} · {money(p.amount)}</span>)}
      <span className="sp-muted">{kind === 'advance' ? (needLink ? '仅抵消所选记录对应的一笔支出。' : '仅剔除此笔支出，不创建回款计划。需跟踪到账时请先在回款中记消费。')
        : kind === 'refund' ? '能核对原交易时冲减原月，否则按入账月冲减消费。垫资退回请选择入账并在回款中核对。'
          : '仅影响消费分析，原始账单、还款和奖励进度保持不变。'}</span>
      <Flex justify="space-between" wrap>
        {row.manual && <Button disabled={busy} onClick={() => save('reset')}>恢复自动判断</Button>}
        {row.type === 'debit' && <Popconfirm title="删除这条储蓄卡流水？已登记的回款将保留。" onConfirm={() => save('delete')}>
          <Button disabled={busy} type="text" danger>删除流水</Button>
        </Popconfirm>}
      </Flex>
    </div>
  </Modal>;
}

export default function Spending() {
  const [params, setParams] = useSearchParams();
  const ledger = useResource<Ledger>('/api/returns');
  const current = ledger.data?.today.slice(0,7) || dayjs().format('YYYY-MM');
  const selected = params.get('month') || '';
  const month = /^20\d\d-(0[1-9]|1[0-2])$/.test(selected) ? selected : current;
  const report = useResource<Report>('/api/returns/spending?month=' + month);
  const data = report.data;
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<Row>();
  const [dialog, setDialog] = useState<'import' | 'match' | Editor>();
  const refresh = async () => (await Promise.all([ledger.refresh(), report.refresh()])).every(Boolean);
  useDataChanged(refresh);
  function update(changes: Record<string,string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) value ? next.set(key, value) : next.delete(key);
    setParams(next, { replace: true }); setPage(1);
  }
  function saved() { setEdit(undefined); setDialog(undefined); void refresh(); }
  const filter = params.get('filter') || 'all';
  const account = params.get('account') || '';
  const rows = (data?.rows || []).filter(r => (!account || account === r.account) &&
    (filter === 'all' || (filter === 'pending' ? r.pending : filter === 'own' ? own(r) : r.kind === filter)))
    .sort((a,b) => Number(b.pending) - Number(a.pending) || b.date.localeCompare(a.date));
  const accounts = [...new Set([account, ...(data?.rows || []).map(r => r.account)].filter(Boolean))];
  const names = ledger.data ? debitAccounts(ledger.data) : [];
  const inflows = (data?.rows || []).filter(r => r.type === 'debit' && r.amount < 0 && (!account || account === r.account) && ['transfer','income'].includes(r.kind));
  const max = Math.max(1, ...(data?.trend || []).map(t => t.total));
  const plans = data?.plans.filter(p => (!p.linked && p.date.startsWith(month)) || p.closed?.startsWith(month)) || [];
  const size = 15;
  return <Page title="消费分析">
    <div className="sp-stack">
      <Flex wrap justify="space-between" align="center" gap={10}>
        <Input style={{ width: 160 }} type="month" aria-label="统计月份" value={month} max={current} onChange={e => update({ month: e.target.value })} />
        <Flex wrap align="center" gap={12}>
          <Link to="/cards?tab=debit">管理储蓄卡</Link>
          <Button type="primary" disabled={!ledger.data} onClick={() => setDialog('import')}>导入储蓄卡流水</Button>
        </Flex>
      </Flex>
      {(report.error || ledger.error) && <Alert type="error" title={report.error || ledger.error} action={<Button onClick={refresh}>重试</Button>} />}
      {report.loading && !data && <Spin />}
      {data && <>
        <div className="sp-panels">
          <SpendSummary data={data} />
          <section className="sp-panel">
            <strong>近六个月真实消费</strong>
            <div className="sp-trend">{data.trend.map(t => <button key={t.month} type="button" aria-pressed={month === t.month}
              title={t.month + (hasDetails(t) ? ' ' + money(t.total) : ' 暂无明细')} onClick={() => update({ month: t.month })}>
              <span>{hasDetails(t) ? (t.total >= 1000000 ? (t.total/1000000).toFixed(1)+'万' : Math.round(t.total / 100)) : '—'}</span>
              <i style={{ height: hasDetails(t) ? Math.max(2, t.total * 92 / max) : 0 }} />
              <span>{Number(t.month.slice(5))}月</span>
            </button>)}</div>
            <span className="sp-muted">点击月份查看明细，横线表示缺少记录。</span>
          </section>
          <Ranking data={data} /><Ranking byCard data={data} />
        </div>
        <MoneyReport key={month} data={data} current={current} />
        <section className="sp-panel">
          <Flex justify="space-between" align="center" gap={8} wrap>
            <strong>流水核对 · {rows.length} 笔</strong>
            {!!inflows.length && <Button onClick={() => setDialog('match')} disabled={!ledger.data}>匹配到账（{inflows.length} 笔入账）</Button>}
          </Flex>
          <Flex wrap gap={8} style={{ marginBlock: 12 }}>
            <Select aria-label="筛选付款卡" style={{ flex: '2 1 145px', minWidth: 0 }} value={account} onChange={account => update({ account })}
              options={[{ value: '', label: '全部卡片' }, ...accounts.map(value => ({ value }))]} />
            <Select aria-label="筛选流水" style={{ flex: '1 1 115px', minWidth: 0 }} value={filter} options={options(filters)} onChange={filter => update({ filter })} />
          </Flex>
          <div className="sp-muted">筛选仅影响明细。疑似垫资暂计消费，未配对退款暂不冲减。匹配到账只预览所选卡当月入账，确认后登记。</div>
          {rows.slice((page-1)*size,page*size).map(row => <div key={row.key} className="sp-line sp-movement">
            <div><strong>{row.description}</strong><div className="sp-muted">{row.date} · {row.account}</div>
              {row.originalDate && <div className="sp-muted">冲减 {row.originalDate} 消费</div>}</div>
            <div>{row.pending && <Tag color="orange">待核对</Tag>}{row.manual && <Tag>手动</Tag>}
              {row.planId ? <Link to={'/returns?plan=' + row.planId}>回款垫资 #{row.planId}</Link> : labels[row.kind]}
              {own(row) && ' · ' + row.category}</div>
            <b>{row.amount < 0 ? '+' : '−'}{money(Math.abs(row.amount))}</b>
            <Button size="small" onClick={() => setEdit(row)}>核对</Button>
          </div>)}
          {!rows.length && <Empty description="当前范围暂无流水" />}
          {rows.length > size && <Pagination current={page} pageSize={size} total={rows.length} onChange={setPage} showSizeChanger={false} simple />}
        </section>
        {!!plans.length && <section className="sp-panel"><strong>垫资核对</strong>
          <p className="sp-muted">未关联流水的垫资单独列出。若已出现在流水中，请在对应支出上点「核对」并关联。</p>
          {plans.map(p => <Flex key={p.id} wrap justify="space-between" className="sp-line">
            <Link to={'/returns?plan=' + p.id}>#{p.id} · {p.date} {p.description}</Link>
            <span>{p.closed?.startsWith(month) ? '确认损失 ' + money(Math.max(0,p.amount - p.received)) : '实付 ' + money(p.amount)}</span>
          </Flex>)}
        </section>}
        {edit && <Correction row={edit} data={data} month={month} close={() => setEdit(undefined)} saved={saved} />}
      </>}
      {ledger.data && dialog === 'import' && <DebitImport ledger={ledger.data} initial={names.includes(account) ? account : undefined}
        close={() => setDialog(undefined)} saved={month => { update({ month, account:'', filter:'' }); saved(); }} />}
      {ledger.data && dialog === 'match' && <StatementImport data={ledger.data} destinations={names} account="" refresh={refresh}
        initial={{ drafts: inflows.map((r,i) => ({ ...blank(r.date,r.account), amount:-r.amount, description:r.description, position:i+1 })), warnings:[] }}
        manual={drafts => setDialog({ kind:'receipts', draft:drafts[0] })} saved={saved} close={() => setDialog(undefined)} />}
      {ledger.data && typeof dialog === 'object' && <ReturnEditor editor={dialog} cards={[]} destinations={names} data={ledger.data}
        close={() => setDialog(undefined)} saved={saved} refresh={refresh} />}
    </div>
  </Page>;
}
