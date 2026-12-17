import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, AutoComplete, Button, Flex, Input, InputNumber, Modal, Pagination, Select, Tag } from 'antd';
import { api } from '../../api/client';
import { captureDrafts } from './capture';
import { defaultWindow, money, type Draft, type Ledger } from './ledger';
import { distanceText, matchStatement } from './statementMatch';

export type StatementBatch = { drafts: Draft[]; warnings: string[] };
const pageSize = 8;

export function StatementImport({ data, destinations, initial, account, close, saved, manual }: {
  data: Ledger; destinations: string[]; initial: StatementBatch; account: string;
  close: () => void; saved: () => void; manual: (drafts: Draft[]) => void;
}) {
  const { message } = App.useApp();
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const file = useRef<HTMLInputElement>(null);
  const [batch, setBatch] = useState(initial);
  const [other, setOther] = useState(false);
  const [destination, setDestination] = useState(account);
  const [days, setDays] = useState(defaultWindow);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [choices, setChoices] = useState<Record<number, number>>({});
  const [auto, setAuto] = useState(true);
  const reset = () => { setChoices({}); setOther(false); setPage(1); setError(''); setAuto(true); };
  const { matches, duplicates, unrelated, invalid } = useMemo(
    () => matchStatement(data, batch.drafts, destination, days), [data, batch, destination, days]);
  const preselected = new Map(matches.slice(0, 100).filter(m => m.suggested).map(m => [m.index, m.suggested]));
  const choice = (i: number) => choices[i] ?? (auto ? preselected.get(i) : undefined);
  const selected = matches.flatMap(({ index, row }) => {
    const id = choice(index);
    return id ? [{ date: row.date, description: row.description, amount: row.amount,
      destination: row.destination, planIds: [id], matchDays: days }] : [];
  });
  const used = new Set(selected.map(s => s.planIds[0]));
  const recommended = matches.filter(m => m.suggested).length;
  const first = (page - 1) * pageSize;
  function correct(index: number, patch: Partial<Draft>) {
    setBatch(old => ({ ...old, drafts: old.drafts.map((row, i) => i === index ? { ...row, ...patch } : row) }));
    setChoices({});
    setAuto(true);
    setError('');
  }

  async function read(files: File[]) {
    if (busy || !files.length) return;
    setBusy('读取中');
    reset();
    setBatch({ drafts: [], warnings: [] });
    try {
      const result = await captureDrafts(files, 'receipts', destinations, '', active);
      if (!active.current) return;
      setBatch(result);
      if (!result.drafts.length) setError('没有读到可用入账，请核对日期、收支方向和金额。');
    } catch (e) { setError(e instanceof Error ? e.message : '读取失败'); }
    finally { setBusy(''); }
  }

  async function save() {
    if (busy || other || !selected.length || selected.length !== used.size || selected.length > 100) return;
    setBusy('保存中');
    setError('');
    try {
      await api.post('/api/returns/receipts', selected);
      message.success('已匹配 ' + selected.length + ' 笔到账');
      saved();
    } catch (e) { setError(e instanceof Error ? e.message : '请刷新后重试'); }
    finally { setBusy(''); }
  }
  return <Modal open title="匹配储蓄卡流水" width={720} styles={{ body: { maxHeight: '64dvh', overflowY: 'auto' } }}
    mask={{ closable: false }} onCancel={() => { if (!busy) close(); }} onOk={other ? () => { setOther(false); setPage(1); } : save}
    cancelText="取消" okText={other ? '返回匹配结果' : '确认匹配 ' + selected.length + ' 笔'}
    okButtonProps={{ disabled: !!busy || (!other && (!selected.length || selected.length > 100 || used.size !== selected.length)) }}
    footer={buttons => <>
      {error && <Alert style={{ textAlign: 'left' }} type="error" title={error} />}
      {!other && selected.length > 0 && <div style={{ marginBottom: 8 }}>{selected.length > 100 ? '每次最多确认 100 笔，请减少选择' :
        '本次入账 ' + money(selected.reduce((n, r) => n + r.amount, 0))}</div>}
      {buttons}
    </>}>
    <div className="return-form">
      <div className="monthly-secondary">按剩余待收金额精确匹配，优先选离预计回款日最近的同卡入账。仅保存确认关联的流水。</div>
      <Flex align="center" gap={8} wrap>
        <AutoComplete aria-label="流水收款卡" style={{ flex: '1 1 190px' }} allowClear value={destination}
          placeholder="流水未标卡时可选或填写储蓄卡" maxLength={80}
          options={destinations.map(value => ({ value }))} disabled={!!busy}
          onChange={v => { setDestination(v || ''); reset(); }} />
        <Flex align="center" gap={4}>预计回款日前后
          <InputNumber aria-label="匹配天数" min={0} max={30} precision={0} value={days} disabled={!!busy}
            onChange={v => { setDays(v ?? defaultWindow); reset(); }} /> 天
        </Flex>
      </Flex>
      <input type="file" ref={file} hidden multiple accept="image/png,image/jpeg"
        onChange={e => { void read(Array.from(e.target.files || [])); e.target.value = ''; }} />
      <Button loading={!!busy} onClick={() => file.current?.click()}>{busy || (batch.drafts.length ? '重新选择截图' : '选择储蓄卡流水截图（最多 10 张）')}</Button>
      <div className="monthly-secondary">一次选同一张储蓄卡的多张截图，保留日期、摘要和金额正负号。截图未显示卡号时，请在上方指定收款卡。</div>
      {batch.warnings.map((warning, i) => <Alert type="warning" key={i} title={warning} />)}
      {!!batch.drafts.length && <>
        <strong>入账 {batch.drafts.length} 笔 · 推荐 {recommended} · 需核对 {matches.length - recommended}</strong>
        <div className="monthly-secondary">跳过重复 {duplicates} 笔，未匹配 {unrelated} 笔，日期或金额异常 {invalid} 笔。调整卡片或天数将重新推荐。</div>
        <Flex wrap gap={6}>
          {!!selected.length && <Button size="small" disabled={!!busy} onClick={() => { setAuto(false); setChoices({}); }}>清空选择</Button>}
          {!!recommended && (!auto || Object.keys(choices).length > 0) && <Button size="small" disabled={!!busy} onClick={() => { setAuto(true); setChoices({}); }}>仅选推荐</Button>}
          {!other && <Button size="small" disabled={!!busy} onClick={() => { setOther(true); setPage(1); }}>核对全部入账</Button>}
        </Flex>
        {recommended > 100 && <Alert type="info" title="本次仅预选前 100 笔，其余可在保存后再次上传匹配。" />}
        {other && <div className="monthly-secondary">修改日期或金额会重新推荐。部分到账可清空选择后转为单笔编辑，将离开本批次。</div>}
        {other ? batch.drafts.slice(first, first + pageSize).map((row, i) => <div className="return-draft" key={first + i}>
          <div className="wide" style={{ overflowWrap: 'anywhere' }}>第 {row.screenshot} 张 · {row.destination || destination || '未指定收款卡'} · {row.description}</div>
          <label>到账日<Input type="date" value={row.date} max={data.today} disabled={!!busy}
            onChange={e => correct(first + i, { date: e.target.value })} /></label>
          <label>入账金额<InputNumber prefix="¥" value={row.amount ? row.amount / 100 : null} min={0} max={21474836.47}
            disabled={!!busy} precision={2} inputMode="decimal" controls={false}
            onChange={n => correct(first + i, { amount: Math.round((n || 0) * 100) })} /></label>
          <Button size="small" className="wide" disabled={!!busy || !!selected.length} onClick={() => manual([{
            ...row, destination: row.destination || destination, planIds: [],
          }])}>单独编辑此笔</Button>
        </div>) : matches.slice(first, first + pageSize).map(({ row, candidates, index, suggested, reason }) => {
          const value = choice(index);
          const linked = candidates.find(c => c.plan.id === value)?.plan;
          return <div className="return-draft" key={index}>
            <Flex className="wide" wrap gap={6} align="center">
              <strong>{money(row.amount)}</strong>
              <span>第 {row.screenshot} 张 · {row.date} · {row.destination || '未指定收款卡'}</span>
              <Tag color={suggested ? 'green' : 'orange'}>{suggested ? '推荐' : '需核对'}</Tag>
            </Flex>
            <div className="wide" style={{ overflowWrap: 'anywhere' }}>{row.description}</div>
            <Select className="wide" aria-label={'流水 ' + (index + 1) + ' 关联消费'} value={value || undefined}
              disabled={!!busy} placeholder="选择消费，留空则跳过" allowClear
              onChange={id => setChoices(old => ({ ...old, [index]: id || 0 }))}
              options={candidates.map(({ plan, offset }) => ({ value: plan.id, disabled: value !== plan.id && used.has(plan.id),
                label: distanceText(offset) + ' · ' + plan.description + ' · ' + plan.due + ' 应回 · ' + (plan.destination || '未指定收款卡') }))} />
            {linked && <div className="wide" style={{ overflowWrap: 'anywhere' }}>{linked.description} · {linked.due} 应回 · {linked.destination || '未指定收款卡'}</div>}
            <div className="wide monthly-secondary">{reason || '同卡同额，双方日期最接近'}</div>
          </div>;
        })}
        {(other ? batch.drafts.length : matches.length) > pageSize && <Pagination simple current={page} total={other ? batch.drafts.length : matches.length} pageSize={pageSize} onChange={setPage} />}
      </>}
    </div>
  </Modal>;
}
