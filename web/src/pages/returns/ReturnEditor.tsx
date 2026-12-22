import { useEffect, useRef, useState } from 'react';
import { Alert, App, AutoComplete, Button, Checkbox, Flex, Input, InputNumber, Modal, Select } from 'antd';
import { api } from '../../api/client';
import { blank, defaultDays, money, preview, type Draft, type Editor, type Ledger } from './ledger';
import { captureDrafts } from './capture';
import { StatementImport, type StatementBatch } from './StatementImport';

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

function Amount({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return <label>{label}
    <InputNumber prefix="¥" inputMode="decimal" min={0} max={21474836.47} controls={false}
      precision={2} value={value ? value / 100 : null} onChange={n => onChange(Math.round((n || 0) * 100))} />
  </label>;
}

export function ReturnEditor({ editor, data, cards, destinations, close, saved }: {
  editor: Editor; data: Ledger; cards: string[]; destinations: string[]; close: () => void; saved: () => void;
}) {
  const { message } = App.useApp();
  const { kind, id } = editor;
  const receipt = kind === 'receipts';
  const [days, setDays] = useState(initialDays);
  const [rows, setRows] = useState<Draft[]>([editor.draft]);
  const [batch, setBatch] = useState<StatementBatch | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const reviewRef = useRef<HTMLDivElement>(null);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const checked = preview(data, editor, rows, days);
  const valid = checked.filter(r => !r.duplicate);
  const pending = rows.findIndex(row => row.unitPrice && !row.amount);
  const hasAmount = valid.some(r => r.value.amount > 0);
  const update = (index: number, patch: Partial<Draft>) => {
    setError('');
    setRows(current => current.map((row, i) => i === index ? { ...row, ...patch } : row));
  };

  async function upload(files: File[]) {
    if (!files.length || busy) return;
    setBusy('正在识别截图');
    setError('');
    setWarnings([]);
    try {
      const result = await captureDrafts(files, kind, receipt ? destinations : cards, receipt ? '' : rows[0].destination, active);
      if (!active.current) return;
      const { drafts, warnings } = result;
      const untouched = rows.length === 1 && rows[0] === editor.draft;
      if (receipt && drafts.length && (drafts.length > 1 || files.length > 1) &&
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
      const keep = rows.length === 1 && (untouched || (!rows[0].amount && !rows[0].description)) ? [] : rows;
      if (untouched && receipt && drafts.length === 1 && editor.draft.planIds?.length &&
        (!editor.draft.destination || drafts[0].destination === editor.draft.destination)) drafts[0].planIds = editor.draft.planIds;
      if (drafts.length + keep.length > 100) throw new Error('超过 100 笔，请分批上传或裁剪截图');
      setRows([...keep, ...drafts]);
    } catch (e) { setError(reason(e)); } finally { setBusy(''); }
  }

  async function save() {
    if (busy || !hasAmount) return;
    const problem = checked.findIndex(r => !r.duplicate && r.error);
    if (problem >= 0) return setError('第 ' + (problem + 1) + ' 笔，请核对。' + checked[problem].error);
    setError('');
    setBusy('正在保存');
    try {
      const path = '/api/returns/' + kind;
      if (id) await api.put(path + '/' + id, valid[0].value);
      else await api.post(path, valid.map(r => r.value));
      if (!receipt && !id) {
        try { localStorage.setItem(daysKey, String(days)); } catch { /* 保存成功不依赖浏览器存储 */ }
      }
      const pending = receipt ? valid.filter(r => !r.value.planIds.length).length : 0;
      message.success('已保存 ' + valid.length + ' 笔' + (pending ? '，其中 ' + pending + ' 笔待匹配' : ''));
      saved();
    } catch (e) { setError(reason(e)); } finally { setBusy(''); }
  }

  const accountInput = (i: number, key: 'source' | 'destination') => <AutoComplete
    allowClear value={checked[i].value[key]} maxLength={80} placeholder={key === 'source' ? '可选，选择或输入' : '可手填储蓄卡简称'}
    options={(key === 'source' ? cards : destinations).map(value => ({ value }))}
    onChange={v => update(i, key === 'source' ? { source: v || '' } : { destination: v || '', destinationEdited: true })} />;

  if (batch) return <StatementImport data={data} destinations={destinations} initial={batch} account={rows[0].destination}
    close={close} saved={saved} manual={drafts => { setRows(drafts); setWarnings([]); setError(''); setBatch(null); }} />;

  return <Modal open width={680} title={(id ? '编辑' : '记录') + (receipt ? '回款' : '消费')}
    onCancel={() => { if (busy !== '正在保存') close(); }} mask={{ closable: false }}
    onOk={save} okText={id || !hasAmount || pending >= 0 ? '保存' : '确认保存 ' + valid.length + ' 笔'}
    okButtonProps={{ disabled: !!busy || !hasAmount || pending >= 0 }}
    cancelText="取消" styles={{ body: { maxHeight: '68dvh', overflowY: 'auto' } }}
    footer={buttons => <>
      {error ? <Alert type="error" title={error} style={{ marginBottom: 10, textAlign: 'left' }} />
        : valid.length > 1 && hasAmount && <div className="monthly-secondary" style={{ marginBottom: 8 }}>
          {receipt ? '到账' : '消费'}合计 {money(valid.reduce((sum, row) => sum + row.value.amount, 0))}
        </div>}
      {pending >= 0 && rows.length > 1 && <Button type="link" onClick={() => reviewRef.current?.scrollIntoView({ block: 'center' })}>
        核对第 {pending + 1} 笔实付
      </Button>}
      {buttons}
    </>}>
    <div className="return-form">
      {!id && <>
        <Flex wrap align="center" gap={10}>
          <input hidden multiple ref={fileRef} type="file" accept="image/png,image/jpeg" onChange={e => {
            void upload(Array.from(e.target.files || [])); e.target.value = '';
          }} />
          <Button onClick={() => fileRef.current?.click()} loading={!!busy}>{busy || (receipt ? '上传回款截图' : '上传消费截图')}</Button>
          {receipt && !rows[0].amount && !rows[0].description && rows.length === 1 &&
            <Button disabled={!!busy} onClick={() => setBatch({ drafts: [], warnings: [] })}>匹配储蓄卡流水</Button>}
          {!receipt && <Flex align="center" gap={6}>消费后
            <InputNumber aria-label="默认回款天数" min={0} max={3650} precision={0} value={days} onChange={n => setDays(n ?? 0)} /> 天回款
          </Flex>}
        </Flex>
        <div className="monthly-secondary">小管家本地识别，每批最多 10 张。请核对日期、方向和卡尾，确认后仅记入回款跟踪。
          {!receipt && '支持订单详情和预售订单列表。已完成订单取实付款，待出库且待付款为零的订单核对总额后生成草稿。默认全额回款，标题规则优先，未匹配时使用上方天数。'}</div>
      </>}
      {warnings.map(text => <Alert key={text} type="warning" title={text} />)}
      {rows.map((row, i) => {
        const { duplicate, value, candidates, auto, exact, selected, rule, error: problem } = checked[i];
        return <div key={i} className="return-draft" ref={i === pending ? reviewRef : undefined}>
          {rows.length > 1 && <Flex justify="space-between" className="wide" align="center">
            <strong>第 {i + 1} 笔</strong>
            <Button size="small" type="text" danger disabled={!!busy} onClick={() => setRows(rows.filter((_, n) => n !== i))}>移除</Button>
          </Flex>}
          {!!row.unitPrice && !row.amount && <Alert className="wide" type="warning" title="实付款不清晰，请核对原订单后填写"
            description={<Button size="small" disabled={!!busy} onClick={() => update(i, { amount: row.unitPrice })}>
              核对后填入 {money(row.unitPrice)}
            </Button>} />}
          <label>{receipt ? '到账日' : '消费日'}<Input type="date" max={data.today} value={row.date}
            onChange={e => update(i, { date: e.target.value })} /></label>
          <Amount label={receipt ? '到账金额' : '消费金额'} value={row.amount} onChange={amount => update(i, { amount })} />
          <label className={receipt ? '' : 'wide'}>交易摘要<Input maxLength={120} value={row.description}
            placeholder={receipt ? '付款方或备注' : '商户或订单简称'} onChange={e => update(i, { description: e.target.value })} /></label>
          {!receipt && <label>消费卡{accountInput(i, 'source')}</label>}
          <label>收款卡（可选）{accountInput(i, 'destination')}</label>
          {rows.length > 1 && i === 0 && value.destination && <Button className="wide" onClick={() => setRows(rows.map(r => ({ ...r, destination: value.destination, destinationEdited: true })))}>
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
            {rule && <Flex className="wide" align="center" wrap gap={6}>
              <span>匹配「{rule.keyword}」· 消费后 {rule.days} 天</span>
              {rule.destination && value.destination !== rule.destination && <Button type="link" size="small"
                onClick={() => update(i, { destination: rule.destination, destinationEdited: true })}>使用规则收款卡</Button>}
              {row.due && <Button type="link" size="small" onClick={() => update(i, { due: undefined })}>按规则重算日期</Button>}
            </Flex>}
            <label>预计回款日<Input type="date" min={row.date} value={value.due} onChange={e => update(i, { due: e.target.value || undefined })} /></label>
            <Amount label="应回金额" value={value.expected} onChange={expected => update(i, { expected })} />
            <Checkbox className="wide" checked={row.notify} onChange={e => update(i, { notify: e.target.checked })}>
              到期当天及逾期每天通过已启用的通知渠道提醒，收齐后停止
            </Checkbox>
          </>}
          {duplicate && <Alert className="wide" type="warning" title="疑似重复，保存时将跳过。若为不同交易，请在摘要加上时间或流水尾号。" />}
        </div>;
      })}
      {!id && rows.length < 100 && <Button disabled={!!busy} onClick={() => setRows([...rows, blank(data.today, rows[0].destination)])}>再加一笔</Button>}
    </div>
  </Modal>;
}
