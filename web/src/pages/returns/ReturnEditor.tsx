import { Fragment, useEffect, useRef, useState } from 'react';
import { Alert, App, AutoComplete, Button, Checkbox, Flex, Input, InputNumber, Modal, Select } from 'antd';
import { api } from '../../api/client';
import { blank, defaultDays, entryInput, groupPurchases, money, preview, requiresReview, type BatchReturn, type Draft, type Editor, type Ledger } from './ledger';
import { BatchSchedule, DestinationField, Schedule, SharedSchedule } from './ReturnSchedule';
import { DraftSource } from './DraftSource';
import { DefaultPayment, PaymentFields } from './PaymentFields';
import type { ReturnDefault } from './ledger';
import { captureDrafts } from './capture';
import { StatementImport, type StatementBatch } from './StatementImport';
import { matchStatement } from './statementMatch';

const daysKey = 'returns.defaultDays.v2';
function initialDays() {
  try {
    const old = localStorage.getItem('returns.defaultDays');
    const days = Number(localStorage.getItem(daysKey) ?? (old && old !== '7' ? old : defaultDays));
    if (Number.isInteger(days) && days >= 0 && days <= 3650) return days;
  } catch { /* 隐私模式仍可录入 */ }
  return defaultDays;
}
const reason = (e: unknown) => e instanceof Error ? e.message : '请稍后重试';

function Amount({ label, value, warn, onChange }: { label: string; value: number; warn?: boolean; onChange: (v: number) => void }) {
  return <label>{label}
    <InputNumber status={warn ? 'warning' : undefined} prefix="¥" inputMode="decimal" min={0} max={21474836.47} controls={false}
      precision={2} value={value ? value / 100 : null} onChange={n => onChange(Math.round((n || 0) * 100))} />
  </label>;
}

export function ReturnEditor({ editor, data, cards, destinations, close, saved, refresh, manage }: {
  editor: Editor; data: Ledger; cards: string[]; destinations: string[]; close: () => void; saved: () => void; refresh?: () => Promise<boolean>;
  manage?: () => void;
}) {
  const { message } = App.useApp();
  const { kind, id } = editor;
  const receipt = kind === 'receipts';
  const sources = [...new Set([...cards, ...destinations])];
  const [days] = useState(initialDays);
  const [schedule, setSchedule] = useState<BatchReturn>();
  const [mode, setMode] = useState<ReturnDefault>({});
  const [rows, setRows] = useState<Draft[]>([editor.draft]);
  const [batch, setBatch] = useState<StatementBatch | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const pageOffset = useRef(0);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const jump = (index: number) => rowRefs.current[index]?.scrollIntoView?.({ block: 'start' });
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const checked = preview(data, editor, rows, days, schedule, mode);
  const imports = rows.some(row => !!row.screenshot);
  const valid = checked.filter(r => !r.duplicate && !r.error && !requiresReview(r.value));
  const pending = checked.findIndex(r => !r.duplicate && (r.error || requiresReview(r.value)));
  const pendingCount = checked.filter(r => !r.duplicate && (r.error || requiresReview(r.value))).length;
  const duplicateCount = checked.length - valid.length - pendingCount;
  const partial = imports && pendingCount > 0 && valid.length > 0;
  const canSubmit = schedule?.due !== '' && (imports ? valid.length > 0 : checked.some(r => !r.duplicate && r.value.amount > 0));
  const update = (index: number, patch: Partial<Draft>) => {
    if (busy) return;
    setError('');
    setRows(current => current.map((row, i) => i === index ? { ...row, confirmed: false, ...patch } : row));
  };

  async function upload(files: File[]) {
    if (!files.length || busy) return;
    setBusy('正在识别截图');
    setError('');
    setWarnings([]);
    try {
      const seed = !imports && rows.length === 1 && !rows[0].amount && !rows[0].description ? rows[0] : undefined;
      const result = await captureDrafts(files, kind, receipt ? destinations : sources,
        receipt ? '' : editor.draft.destination, active, setBusy);
      if (!active.current) return;
      const { drafts, warnings } = result;
      const untouched = rows.length === 1 && rows[0] === editor.draft;
      const single = receipt && !imports && drafts.length === 1 && !editor.draft.planIds?.length
        ? matchStatement(data, drafts, rows[0].destination, 30) : undefined;
      const merged = single?.matches.some(m => m.candidates.some(c => c.plans.length > 1)) ||
        single?.hints.get(0)?.some(c => c.plans.length > 1);
      if (receipt && !imports && drafts.length && (drafts.length > 1 || files.length > 1 || merged) &&
          (untouched || (rows.length === 1 && !rows[0].amount && !rows[0].description))) {
        setBatch(result);
        return;
      }
      if (receipt) for (const row of drafts) row.destination ||= rows[0].destination;
      if (!drafts.length) {
        setError('本次未识别到' + (receipt ? '回款' : '消费') + '。' + (warnings[0] || '请重新上传或手动填写。'));
        setWarnings(warnings.slice(1));
        return;
      }
      setWarnings(warnings);
      // 从「登记到账」进入时的预填金额是占位，截图应替换它，不能额外记一笔。
      const keep = !imports && rows.length === 1 && (untouched || (!rows[0].amount && !rows[0].description)) ? [] : rows;
      if (untouched && receipt && drafts.length === 1 && editor.draft.planIds?.length &&
        (!editor.draft.destination || drafts[0].destination === editor.draft.destination)) drafts[0].planIds = editor.draft.planIds;
      if (drafts.length + keep.length > 100) throw new Error('超过 100 笔，请分批上传或裁剪截图');
      setRows([...keep, ...(receipt ? drafts : groupPurchases(drafts, pageOffset.current, seed))]);
      pageOffset.current += files.length;
    } catch (e) { setError(reason(e)); } finally { setBusy(''); }
  }

  async function save() {
    if (busy || !canSubmit) return;
    const problem = checked.findIndex(r => !r.duplicate && r.error);
    if (!imports && problem >= 0) return setError('第 ' + (problem + 1) + ' 笔，请核对。' + checked[problem].error);
    setError('');
    setBusy('正在保存');
    try {
      const path = '/api/returns/' + kind;
      const payload = valid.map(r => entryInput(kind, r.value));
      if (id) await api.put(path + '/' + id, payload[0]);
      else await api.post(path, payload);
      if (!receipt && !id) {
        try { localStorage.setItem(daysKey, String(schedule?.days ?? days)); } catch { /* 保存成功不依赖浏览器存储 */ }
      }
      const pending = receipt ? valid.filter(r => !r.value.planIds.length).length : 0;
      message.success('已保存 ' + valid.length + ' 笔' + (pending ? '，其中 ' + pending + ' 笔待匹配' : ''));
      if (!partial) return saved();
      // 先移除已保存的行。刷新失败也不能将它们重复提交。
      setRows(rows.filter((_, i) => !checked[i].duplicate && !valid.includes(checked[i])));
      setWarnings([]);
      if (refresh && !await refresh()) setError('已保存，列表刷新失败，请先核对剩余记录。');
      jump(0);
    } catch (e) { setError(reason(e)); } finally { setBusy(''); }
  }

  if (batch) return <StatementImport data={data} destinations={destinations} initial={batch} account={rows[0].destination}
    close={close} saved={saved} refresh={refresh} manual={drafts => { setRows(drafts); setWarnings([]); setError(''); setBatch(null); }} />;

  return <Modal open width={680} title={(id ? '编辑' : '记录') + (receipt ? '回款' : '消费')}
    onCancel={() => { if (busy !== '正在保存') close(); }} mask={{ closable: false }}
    onOk={save} okText={id || !valid.length ? '保存' : (partial ? '先保存 ' : '确认保存 ') + valid.length + ' 笔'}
    okButtonProps={{ disabled: !!busy || !canSubmit }}
    cancelText="取消" styles={{ body: { maxHeight: imports ? '60dvh' : '68dvh', overflowY: 'auto' } }}
    footer={buttons => <>
      {error ? <Alert type="error" title={error} style={{ marginBottom: 10, textAlign: 'left' }} />
        : rows.length > 1 && valid.length > 0 && <div className="monthly-secondary" style={{ marginBottom: 8 }}>
          {receipt ? '到账' : '消费'}合计 {money(valid.reduce((sum, row) => sum + row.value.amount, 0))}
        </div>}
      {imports && pending >= 0 && rows.length > 1 && <div className="return-pending">
        <span>{pendingCount} 笔待核对</span>
        <Button size="small" type="link" onClick={() => jump(pending)}>
          {rows[pending].unitPrice && !rows[pending].amount ? '核对第 ' + (rows[pending].position ?? pending + 1) + ' 笔实付' : '查看待核对记录'}
        </Button>
      </div>}
      {buttons}
    </>}>
    <div className="return-form" inert={!!busy}>
      {!id && <>
        <Flex wrap align="center" gap={10}>
          <input hidden multiple ref={fileRef} type="file" accept="image/png,image/jpeg" onChange={e => {
            void upload(Array.from(e.target.files || [])); e.target.value = '';
          }} />
          <Button onClick={() => fileRef.current?.click()} loading={!!busy}>{busy || (receipt ? '上传回款截图' : '上传消费截图')}</Button>
          {!receipt && manage && <Button type="link" className="return-manage" size="small" onClick={manage}>管理收款卡</Button>}
          {receipt && !imports && !rows[0].amount && !rows[0].description && rows.length === 1 &&
            <Button disabled={!!busy} onClick={() => setBatch({ drafts: [], warnings: [] })}>匹配储蓄卡流水</Button>}
        </Flex>
      </>}
      {!id && !receipt ? <BatchSchedule accounts={destinations} hasRules={!!data.rules?.length}
        defaults={{ days, destination: editor.draft.destination }} schedule={schedule}
        change={next => { setError(''); setSchedule(next); }} /> : <Flex wrap align="center" gap={4}>
        {!id && <span className="monthly-secondary">本地识别，每批最多 10 张。请核对日期和方向。</span>}
        {manage && <Button type="link" className="return-manage" size="small" onClick={manage}>管理收款卡</Button>}
      </Flex>}
      {!id && !receipt && <DefaultPayment batch value={mode} change={next => {
        setMode(next);
        setRows(current => current.map(r => ({ ...r, confirmed: false })));
      }} />}
      {!id && !receipt && !imports && <span className="monthly-secondary">本地识别，每批最多 10 张。单笔调整优先。</span>}
      {imports && <div className="return-summary">
        <strong>可保存 {valid.length} 笔</strong>
        <span>待核对 {pendingCount} 笔</span>
        <span>重复 {duplicateCount} 笔</span>
        {partial && <div className="monthly-secondary">先保存可用记录后，其余待核对记录会留在此处，关闭后将丢弃。</div>}
      </div>}
      {imports && rows.length > 3 && <details className="return-index">
        <summary>逐笔查看 · 按截图顺序</summary>
        {checked.map(({ value, duplicate, error }, index) => {
          const waiting = !duplicate && (error || requiresReview(value));
          return <button type="button" key={index} onClick={() => jump(index)}>
            <span>{value.screenshot ? '图 ' + value.screenshot + ' · ' : ''}第 {value.position ?? index + 1} 笔</span>
            <strong>{value.amount ? money(value.amount) : '金额待填'}</strong>
            <span className={waiting ? 'return-attention' : undefined}>{duplicate ? '重复' : waiting ? '待核对' : '可保存'}</span>
          </button>;
        })}
      </details>}
      {warnings.map((text, index) => <Alert key={index} type="warning" title={text} />)}
      {rows.map((row, i) => {
        const { duplicate, value, candidates, auto, exact, selected, error: problem } = checked[i];
        const needsCheck = requiresReview(row);
        const flagged = !duplicate && imports && (!!problem || needsCheck);
        const page = row.screenshot;
        return <Fragment key={!receipt && page ? page + '-' + row.position : i}>
        {row.shared && page && page !== rows[i-1]?.screenshot && <SharedSchedule page={page} accounts={destinations} uniform={!!schedule}
          items={checked.filter(item => item.value.screenshot === page)} change={shared => {
            setError('');
            setRows(current => current.map(r => r.screenshot === page ? { ...r, shared, confirmed: false } : r));
          }} />}
        <div className={'return-draft' + (flagged ? ' return-flagged' : '')} ref={el => { rowRefs.current[i] = el; }}>
          {(row.screenshot || rows.length > 1) && <Flex wrap gap={6} className="wide" align="center">
            {row.screenshot ? <DraftSource row={row} /> : <strong>第 {i + 1} 笔</strong>}
            {rows.length > 1 && <Button size="small" type="text" style={{ marginInlineStart: 'auto' }} danger disabled={!!busy}
              onClick={() => setRows(rows.filter((_, n) => n !== i))}>移除</Button>}
          </Flex>}
          {flagged && <div className="wide return-check">
            {needsCheck && <span>{row.review}</span>}
            {problem && <strong>{problem}</strong>}
            {!row.review && !!row.unitPrice && !row.amount && <span>实付款不清晰，请先核对原订单。</span>}
          </div>}
          {!!row.unitPrice && !row.amount && <Button className="wide" disabled={!!busy} onClick={() => update(i, { amount: row.unitPrice })}>
            核对后填入 {money(row.unitPrice)}
          </Button>}
          <label>{receipt ? '到账日' : '消费日'}<Input type="date" max={data.today} value={row.date}
            status={flagged && (!row.date || row.date > data.today || /日期|时间/.test(row.review ?? '')) ? 'warning' : undefined}
            onChange={e => update(i, { date: e.target.value })} /></label>
          <Amount label={receipt ? '到账金额' : '消费金额（实付）'} value={row.amount} warn={flagged && (!row.amount || /金额|付款|实付|支付/.test(row.review ?? ''))} onChange={amount => update(i, { amount })} />
          <label className={receipt ? '' : 'wide'}>交易摘要<Input maxLength={120} status={flagged && !row.description.trim() ? 'warning' : undefined} value={row.description}
            placeholder={receipt ? '付款方或备注' : '商户或订单简称'} onChange={e => update(i, { description: e.target.value })} /></label>
          {receipt && <label>收款卡（可选）<DestinationField accounts={destinations} value={value.destination}
            onChange={destination => update(i, { destination, destinationEdited: true })} /></label>}
          {receipt && rows.length > 1 && i === 0 && value.destination && <Button className="wide" onClick={() => setRows(rows.map(r => ({ ...r, destination: value.destination, destinationEdited: true, confirmed: false })))}>
            所有记录使用此收款卡
          </Button>}
          {receipt ? <div className="wide return-matches">
            <span>关联消费（可合并多笔）</span>
            <Select mode="multiple" allowClear placeholder="暂不匹配，先保存到账流水" value={value.planIds}
              notFoundContent="没有符合日期和收款卡条件的待收记录"
              onChange={planIds => update(i, { planIds })}
              options={candidates.map(p => ({ value: p.id, label: p.date + ' ' + p.description + ' · ' + (p.destination || '未指定收款卡') + ' · 待收 ' + money(p.left) + ' · ' + p.due + ' 到期' }))} />
            <div className="monthly-secondary">{auto ? '同卡同额，仅一笔匹配，请核对。'
              : !value.planIds.length && (!value.destination || exact.some(p => !p.destination)) ? '收款卡未指定，请手选消费或先保存为待匹配。'
              : !value.planIds.length ? (exact.length > 1 ? '多笔同额，请手选。' : '未匹配的流水不抵扣待收。')
              : selected.length === 1 && selected[0].left > row.amount ? '部分到账，仍待收 ' + money(selected[0].left - row.amount)
              : problem || '将结清所选消费'}</div>
          </div> : <>
            <label>消费卡<AutoComplete allowClear value={value.source} maxLength={80} placeholder="信用卡或储蓄卡"
              options={sources.map(value => ({ value }))} onChange={v => update(i, { source: v || '' })} /></label>
            <Amount label="应回金额" value={value.expected} onChange={expected => update(i, { basis: 'custom', expected })} />
            <PaymentFields row={row} basis={value.basis} expected={value.expected} cards={cards} update={patch => update(i, patch)} />
            <Schedule row={row} checked={checked[i]} accounts={destinations} uniform={!!schedule} update={patch => update(i, patch)} />
            <Checkbox className="wide" checked={row.notify} onChange={e => update(i, { notify: e.target.checked })}>
              到期当天及逾期每天通过已启用的通知渠道提醒，收齐后停止
            </Checkbox>
          </>}
          {row.review && !duplicate && <Checkbox className="wide" checked={!!row.confirmed} disabled={!!problem}
            onChange={e => update(i, { confirmed: e.target.checked })}>
            {receipt ? '已核对实际到账金额、日期和收款卡' : '已核对支付状态、实付金额和消费日期'}
          </Checkbox>}
          {duplicate && <Alert className="wide" type="warning" title={row.orderKey ? '此订单已存在或与前面的记录重复，保存时跳过。' :
            '疑似重复，保存时将跳过。若为不同交易，请在摘要加上时间或流水尾号。'} />}
        </div></Fragment>;
      })}
      {!id && rows.length < 100 && <Button disabled={!!busy} onClick={() => setRows([...rows, blank(data.today, receipt ? rows[0].destination : editor.draft.destination)])}>再加一笔</Button>}
    </div>
  </Modal>;
}
