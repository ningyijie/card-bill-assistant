import { Funding, useFunds } from './Funds';
import { useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Empty, Flex, Input, InputNumber, Modal, Pagination, Select, Spin } from 'antd';
import { Link, useNavigate } from 'react-router';
import { api } from '../api/client';
import { useResource } from '../lib/useResource';
import { ReturnDestinations } from '../pages/returns/ReturnDestinations';
import { money, normal, uniqueAccounts, type Capture, type Ledger } from '../pages/returns/ledger';
import type { DebitDraft } from './debit-files';
import '../pages/returns/returns.css';
import './spending.css';

async function recognize(files: File[], active: { current: boolean }) {
  if (files.length > 10 || files.reduce((n, f) => n + f.size, 0) >= 24 * 1024 * 1024) throw new Error('最多选择 10 张，总大小须小于 24 MB');
  const form = new FormData();
  files.forEach(f => form.append('images', f));
  const { id } = await api.uploadForm<{ id: string }>('/api/bill-images?purpose=debit', form);
  for (let i = 0; i < 700 && active.current; i++) {
    const result = await api.get<Capture>('/api/bill-images/' + encodeURIComponent(id));
    if (result.status === 'ready') {
      const drafts = result.pages.flatMap(p => p.transactions.map(row => ({
        date: row.date, description: row.description.slice(0, 80), amount: Math.round(row.amount * 100), tail: row.tail || p.fields.tail,
      })));
      return { drafts, skipped: result.pages.filter(p => !p.transactions.length).length };
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('识别超时，请分批导入');
}

export function debitAccounts(data: Ledger) {
  return uniqueAccounts([...(data.destinations ?? []), ...[...data.plans, ...data.receipts, ...(data.rules ?? [])].map(r => r.destination)]);
}

export function DebitImport({ ledger, initial, close, saved }: {
  ledger: Ledger; initial?: string; close: () => void; saved: (month: string, account: string) => void;
}) {
  const { message } = App.useApp();
  const names = debitAccounts(ledger);
  const [account, setAccount] = useState(initial || (names.length === 1 ? names[0] : ''));
  const file = useRef<HTMLInputElement>(null);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [rows, setRows] = useState<DebitDraft[]>([]);
  const [page, setPage] = useState(1);
  const [reverse, setReverse] = useState(false);
  const size = 6;
  const offset = (page - 1) * size;
  async function read(files: File[]) {
    if (!files.length || busy) return;
    setBusy('识别中'); setError('');
    try {
      const table = files.some(f => /\.(csv|xlsx)$/i.test(f.name));
      if (table && files.length > 1) throw new Error('每次选择一个表格，或同张储蓄卡的多张截图');
      const { drafts, skipped } = table
        ? (await import('./debit-files')).parseDebitFile(new Uint8Array(await files[0].arrayBuffer()), /\.xlsx$/i.test(files[0].name))
        : await recognize(files, active);
      if (!drafts.length) throw new Error('未识别到流水，请保留日期、摘要和金额正负号');
      if (drafts.length > 2000) throw new Error('每批最多 2000 笔，请分月导入');
      const tails = [...new Set(drafts.flatMap(r => r.tail ? [r.tail] : []))];
      if (tails.length > 1) throw new Error('检测到不同的卡尾，请按卡分批导入');
      const matches = names.filter(name => tails.length && normal(name).replace(/\D/g, '').endsWith(tails[0]));
      if (tails.length) setAccount(matches.length === 1 ? matches[0] : '');
      setPage(1); setRows(drafts); setReverse(false);
      setNotice([tails.length && '截图尾号 ' + tails[0], skipped && ('跳过 ' + skipped + (table ? ' 行无效或非人民币数据' : ' 张重复或无法识别的截图'))].filter(Boolean).join(' · '));
    } catch (e) { setError(e instanceof Error ? e.message : '读取失败'); }
    finally { setBusy(''); }
  }
  const change = (index: number, patch: Partial<DebitDraft>) => {
    setRows(rows.map((r, i) => i === index ? { ...r, ...patch } : r)); setError('');
  };
  const firstBad = rows.findIndex(r => !r.amount || Math.abs(r.amount) > 2147483647 || !r.description.trim() ||
    !r.date || r.date > ledger.today || !Number.isFinite(Date.parse(r.date)) || new Date(r.date).toISOString().slice(0,10) !== r.date ||
    /[\p{Cc}\\"]|\d{12,}/u.test(normal(r.description).replace(/-/g,'')));
  const keys = new Set(rows.map(r => [r.date, normal(r.description), r.amount].join('/')));
  const sum = (out: boolean) => rows.reduce((n, r) => n + ((r.amount > 0) === out ? Math.abs(r.amount) : 0), 0);
  async function save() {
    if (!account || !rows.length || busy) return;
    if (firstBad !== -1) { setPage(Math.floor(firstBad / size) + 1); return setError('请核对第 ' + (firstBad + 1) + ' 笔日期、摘要和金额，摘要请勿保留完整卡号或流水号'); }
    setBusy('保存中'); setError('');
    try {
      const result = await api.post<{ added: number; skipped: number }>('/api/returns/debit',
        rows.map(({ date, amount, description }) => ({ date, amount, description, account })));
      message.success('已导入 ' + result.added + ' 笔，跳过重复 ' + result.skipped + ' 笔');
      saved(rows.map(r => r.date).sort().pop()!.slice(0, 7), account);
    } catch (e) { setError(e instanceof Error ? e.message : '保存失败'); }
    finally { setBusy(''); }
  }
  return <Modal open title="导入储蓄卡流水" width={720} onCancel={() => busy !== '保存中' && close()} mask={{ closable: false }}
    styles={{ body: { maxHeight: '64dvh', overflowY: 'auto' } }} confirmLoading={!!busy}
    onOk={save} okText={busy || '确认导入 ' + keys.size + ' 笔'} cancelText="取消" okButtonProps={{ disabled: !account || !rows.length || !!busy }}>
    <div className="return-form" inert={!!busy}>
      <Select aria-label="流水所属储蓄卡" value={account || undefined} placeholder="选择储蓄卡" options={names.map(value => ({ value }))} onChange={setAccount} />
      {!names.length && <Link to="/cards?tab=debit">请先添加储蓄卡</Link>}
      <Flex wrap gap={8}>
        <input ref={file} type="file" hidden multiple accept=".csv,.xlsx,.png,.jpg,.jpeg" onChange={e => { void read(Array.from(e.target.files || [])); e.target.value = ''; }} />
        <Button onClick={() => file.current?.click()}>{rows.length ? '重新选择' : '选择截图或表格'}</Button>
        <Button onClick={() => { setRows([...rows, { date: ledger.today, amount: 0, description: '' }]); setPage(Math.floor(rows.length / size) + 1); }}>手动加一笔</Button>
        {!!rows.length && <Button type="link" onClick={() => { setRows(rows.map(r => ({ ...r, amount: -r.amount }))); setReverse(!reverse); }}>{reverse ? '恢复方向' : '对调全部收支'}</Button>}
      </Flex>
      <div className="sp-muted">同卡人民币流水，支持截图、CSV 或 XLSX 首张工作表。表头需有日期、摘要、金额，默认负数为支出，也支持收支分列。表格在浏览器读取，截图由小管家本地识别。</div>
      {notice && <Alert type="warning" title={notice} />}
      {error && <Alert type="error" title={error} />}
      {!!rows.length && <>
        <strong>支出 {money(sum(true))} · 入账 {money(sum(false))}</strong>
        <div className="sp-muted">核对收支方向后保存。同卡同日同摘要同金额只导入一次，确为多笔请在摘要补时间。{rows.length > keys.size && '本批重复 ' + (rows.length - keys.size) + ' 笔。'}</div>
      </>}
      {rows.slice(offset, offset + size).map((r, j) => {
        const i = j + offset;
        return <div key={i} className="sp-edit">
          <Input type="date" aria-label="交易日" value={r.date} max={ledger.today} onChange={e => change(i, { date: e.target.value })} />
          <Input aria-label="流水摘要" maxLength={80} value={r.description} placeholder="摘要" onChange={e => change(i, { description: e.target.value })} />
          <Button onClick={() => change(i, { amount: -r.amount })}>{r.amount < 0 || Object.is(r.amount, -0) ? '入账' : '支出'}</Button>
          <InputNumber aria-label="流水金额" min={0} precision={2} inputMode="decimal" controls={false} value={r.amount ? Math.abs(r.amount) / 100 : null}
            onChange={v => change(i, { amount: Math.round(Number(v) * 100) * (r.amount < 0 || Object.is(r.amount,-0) ? -1 : 1) })} />
          <Button danger type="text" onClick={() => { setRows(rows.filter((_, n) => n !== i)); setPage(Math.max(1, Math.min(page, Math.ceil((rows.length - 1) / size)))); }}>移除</Button>
        </div>;
      })}
      {rows.length > size && <Pagination simple current={page} total={rows.length} pageSize={size} onChange={setPage} />}
    </div>
  </Modal>;
}

export function DebitCards() {
  const funds=useFunds();
  const navigate = useNavigate();
  const { data, error, refresh } = useResource<Ledger>('/api/returns');
  const [manage, setManage] = useState(false);
  const [account, setAccount] = useState('');
  if (!data) return error ? <Alert type="error" title={error} /> : <Spin />;
  const cards = data.destinations ?? [];
  return <section className="sp-panel">
    <Flex wrap justify="space-between" gap={8} align="center">
      <strong>常用储蓄卡 · {cards.length} 张</strong>
      <Button type="primary" onClick={() => setManage(true)}>管理储蓄卡</Button>
    </Flex>
    <p className="sp-muted">与回款里的常用收款卡共用。可用于付款和收款，只填写简称与尾号。改名或移除不会修改历史流水。</p>
    {!cards.length && <Empty description="添加一张储蓄卡，导入日常收支" />}
    {cards.filter(name=>!funds.info?.accounts.some(a=>a.name===name)).map(name => <Flex wrap className="sp-line" justify="space-between" align="center" key={name}>
      <strong>{name}</strong><Flex gap={8}><Link to={'/spending?account=' + encodeURIComponent(name)}>查看流水</Link>
        <Button size="small" onClick={() => setAccount(name)}>导入流水</Button></Flex>
    </Flex>)}
    <Funding state={funds} mode="cards" onImport={setAccount}/>
    <p><Link to="/spending">查看全部消费分析 ›</Link></p>
    {manage && <ReturnDestinations saved={cards} history={debitAccounts(data)} close={() => setManage(false)}
      refresh={async()=>{const [ok]=await Promise.all([refresh(),funds.refresh()]);return ok;}} />}
    {account && <DebitImport ledger={data} initial={account} close={() => setAccount('')}
      saved={(month, name) => navigate('/spending?month=' + month + '&account=' + encodeURIComponent(name))} />}
  </section>;
}
