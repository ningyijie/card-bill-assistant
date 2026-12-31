import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, AutoComplete, Button, Checkbox, Flex, Input, InputNumber, Modal, Pagination, Select, Tag } from 'antd';
import { api } from '../../api/client';
import { DraftSource } from './DraftSource';
import { captureDrafts } from './capture';
import { defaultWindow, money, receiptDateChoices, requiresReview, type Draft, type Ledger } from './ledger';
import { distanceText, matchStatement, type MatchKey } from './statementMatch';

export type StatementBatch = { drafts: Draft[]; warnings: string[] };
const pageSize = 8;

export function StatementImport({ data, destinations, initial, account, close, saved, refresh, manual }: {
  data: Ledger; destinations: string[]; initial: StatementBatch; account: string;
  close: () => void; saved: () => void; refresh?: () => Promise<boolean>; manual: (drafts: Draft[]) => void;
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
  const [choices, setChoices] = useState<Record<number, MatchKey>>({});
  const [auto, setAuto] = useState(true);
  const reset = () => { setChoices({}); setOther(false); setPage(1); setError(''); setAuto(true); };
  const { matches, duplicates, unrelated, invalid, hints, unmatched } = useMemo(
    () => matchStatement(data, batch.drafts, destination, days), [data, batch, destination, days]);
  const preselected = new Map(matches.slice(0, 100).filter(m => m.suggested).map(m => [m.index, m.suggested]));
  const choice = (i: number) => choices[i] ?? (auto ? preselected.get(i) : undefined);
  const selected = matches.flatMap(({ index, row, candidates }) => {
    const selected = candidates.find(c => c.id === choice(index));
    if (!selected || requiresReview(row)) return [];
    const { plans } = selected;
    const unassignedPlanIds = plans.filter(p => !p.destination.trim()).map(p => p.id);
    return [{ date: row.date, description: row.description, amount: row.amount,
      destination: row.destination, planIds: plans.map(p => p.id), matchDays: days,
      ...(plans.length > 1 ? { planBalances: plans.map(p => p.left) } : {}),
      ...(plans.length > 1 && unassignedPlanIds.length ? { unassignedPlanIds } : {}),
      ...(row.captureRef ? { captureRef: row.captureRef } : {}) }];
  });
  const unresolved = batch.drafts.filter(requiresReview);
  const ids = selected.flatMap(s => s.planIds);
  const used = new Set(ids);
  const overlap = ids.length !== used.size;
  const recommended = matches.filter(m => m.suggested).length;
  const reviewCount = matches.filter(m => !m.suggested && !requiresReview(m.row)).length + unresolved.length;
  const first = (page - 1) * pageSize;
  function correct(index: number, patch: Partial<Draft>) {
    setBatch(old => ({ ...old, drafts: old.drafts.map((row, i) => i === index ? { ...row, confirmed: false, ...patch } : row) }));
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
      const result = await captureDrafts(files, 'receipts', destinations, '', active, setBusy);
      if (!active.current) return;
      setBatch(result);
      if (!result.drafts.length) setError('没有读到可用入账，请核对日期、收支方向和金额。');
    } catch (e) { setError(e instanceof Error ? e.message : '读取失败'); }
    finally { setBusy(''); }
  }

  async function save() {
    if (busy || other || !selected.length || overlap || selected.length > 100) return;
    setBusy('保存中');
    setError('');
    try {
      await api.post('/api/returns/receipts', selected);
      message.success('已匹配 ' + selected.length + ' 笔到账');
      if (!unresolved.length) return saved();
      // 仅保留仍待核对的行，已入账的流水不再参与本批匹配。
      setBatch({ drafts: unresolved, warnings: [] });
      reset();
      setOther(true);
      if (refresh && !await refresh()) setError('已保存，列表刷新失败，请核对剩余记录。');
    } catch (e) { setError(e instanceof Error ? e.message : '请刷新后重试'); }
    finally { setBusy(''); }
  }
  return <Modal open title="匹配储蓄卡流水" width={720} styles={{ body: { maxHeight: '64dvh', overflowY: 'auto' } }}
    mask={{ closable: false }} onCancel={() => { if (!busy) close(); }} onOk={other ? () => { setOther(false); setPage(1); } : save}
    cancelText="取消" okText={other ? '返回匹配结果' : '确认匹配 ' + selected.length + ' 笔'}
    okButtonProps={{ disabled: !!busy || (!other && (!selected.length || selected.length > 100 || overlap)) }}
    footer={buttons => <>
      {error && <Alert style={{ textAlign: 'left' }} type="error" title={error} />}
      {!other && selected.length > 0 && <div style={{ marginBottom: 8 }}>{selected.length > 100 ? '每次最多确认 100 笔，请减少选择' :
        overlap ? '同一笔消费不能重复匹配，请调整选择' :
        '本次入账 ' + money(selected.reduce((n, r) => n + r.amount, 0)) + ' · 关联 ' + ids.length + ' 笔消费'}</div>}
      {buttons}
    </>}>
    <div className="return-form" inert={!!busy}>
      <div className="monthly-secondary">按待收余额匹配单笔或同卡合计。未指定收款卡的消费，仅在消费日、标题和应回日一致时合并。仅保存确认关联的流水。</div>
      <Flex align="center" gap={8} wrap>
        <AutoComplete aria-label="流水收款卡" style={{ flex: '1 1 190px' }} allowClear value={destination}
          placeholder="流水未标卡时可选或填写储蓄卡" maxLength={80}
          options={destinations.map(value => ({ value }))} disabled={!!busy}
          onChange={v => {
            setDestination(v || '');
            setBatch(old => ({ ...old, drafts: old.drafts.map(row => row.confirmed ? { ...row, confirmed: false } : row) }));
            reset();
          }} />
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
        <strong>入账 {batch.drafts.length} 笔 · 推荐 {recommended} · 需核对 {reviewCount}</strong>
        <div className="monthly-secondary">跳过重复 {duplicates} 笔，未匹配 {unrelated} 笔，日期或金额异常 {invalid} 笔。调整卡片或天数将重新推荐。</div>
        {!other && unrelated > 0 && <div className="monthly-secondary">
          {Array.from(unmatched).slice(0, 3).map(([index, reason]) => {
            const row = batch.drafts[index];
            return <div key={index}>{row.date} · {money(row.amount)} · {reason}</div>;
          })}
          {unrelated > 3 && <div>其余原因可在「核对全部入账」查看。</div>}
        </div>}
        {!!unresolved.length && <Alert type="warning" title={unresolved.length + ' 笔需对照原图确认，暂不参与自动匹配。' +
          (hints.size ? '其中 ' + hints.size + ' 笔有同卡同额待收，请补全到账日。' : '')}
          action={!other && <Button size="small" disabled={!!busy} onClick={() => {
            const index = hints.keys().next().value ?? batch.drafts.findIndex(requiresReview);
            setOther(true); setPage(Math.floor(index / pageSize) + 1);
          }}>去核对</Button>} />}
        <Flex wrap gap={6}>
          {!!selected.length && <Button size="small" disabled={!!busy} onClick={() => { setAuto(false); setChoices({}); }}>清空选择</Button>}
          {!!recommended && (!auto || Object.keys(choices).length > 0) && <Button size="small" disabled={!!busy} onClick={() => { setAuto(true); setChoices({}); }}>仅选推荐</Button>}
          {!other && <Button size="small" disabled={!!busy} onClick={() => { setOther(true); setPage(1); }}>核对全部入账</Button>}
        </Flex>
        {recommended > 100 && <Alert type="info" title="本次仅预选前 100 笔，其余可在保存后再次上传匹配。" />}
        {other && <div className="monthly-secondary">修改日期或金额会重新推荐。部分到账可清空选择后转为单笔编辑，将离开本批次。</div>}
        {other ? batch.drafts.slice(first, first + pageSize).map((row, i) => {
          const possible = hints.get(first + i);
          return <div className={'return-draft' + (requiresReview(row) ? ' return-flagged' : '')} key={first + i}>
            <Flex className="wide" align="center" wrap gap={6}><DraftSource row={row} /></Flex>
            <div className="wide" style={{ overflowWrap: 'anywhere' }}>{row.destination || destination || '未指定收款卡'} · {row.description}</div>
            {requiresReview(row) && <div className="wide return-check">{row.review}</div>}
            {unmatched.has(first + i) && <div className="wide monthly-secondary">{unmatched.get(first + i)}</div>}
            {possible && <div className="wide" style={{ overflowWrap: 'anywhere' }}>
              同卡同额待收 · {possible[0].label}
              {possible.length > 1 && ' 等 ' + possible.length + ' 组'}
              <div className="monthly-secondary">补全实际到账日后再核对回款期限。</div>
            </div>}
            {!row.date && row.dayHint && <div className="wide">
              识别到 {row.dayHint} 日，请核对月份。
              <Flex wrap gap={6}>{receiptDateChoices(data.today, row.dayHint)
                .map(date => <Button key={date} size="small" onClick={() => correct(first + i, { date })}>填入 {date}</Button>)}</Flex>
            </div>}
            <label>到账日<Input type="date" value={row.date} max={data.today} disabled={!!busy}
              onChange={e => correct(first + i, { date: e.target.value })} /></label>
            <label>入账金额<InputNumber prefix="¥" value={row.amount ? row.amount / 100 : null} min={0} max={21474836.47}
              disabled={!!busy} precision={2} inputMode="decimal" controls={false}
              onChange={n => correct(first + i, { amount: Math.round((n || 0) * 100) })} /></label>
            {row.review && <Checkbox className="wide" checked={!!row.confirmed}
              disabled={!!busy || !row.date || row.date > data.today || !row.amount}
              onChange={e => correct(first + i, { confirmed: e.target.checked })}>已确认到账日期、金额和收款卡</Checkbox>}
            <Button size="small" className="wide" disabled={!!busy || !!selected.length} onClick={() => manual([{
              ...row, destination: row.destination || destination, planIds: [],
            }])}>单独编辑此笔</Button>
          </div>;
        }) : matches.slice(first, first + pageSize).map(({ row, candidates, index, suggested, reason }) => {
          const value = choice(index);
          const linked = candidates.find(c => c.id === value);
          return <div className="return-draft" key={index}>
            <Flex className="wide" wrap gap={6} align="center">
              <strong>{money(row.amount)}</strong>
              <DraftSource row={row} />
              <span>{row.date} · {row.destination || '未指定收款卡'}</span>
              <Tag color={suggested ? 'green' : 'orange'}>{suggested ? '推荐' : '需核对'}</Tag>
            </Flex>
            <div className="wide" style={{ overflowWrap: 'anywhere' }}>{row.description}</div>
            <Select className="wide" aria-label={'流水 ' + (index + 1) + ' 关联消费'} value={value || undefined}
              disabled={!!busy || requiresReview(row)} placeholder={requiresReview(row) ? '请先核对原图' : '选择消费，留空则跳过'} allowClear
              onChange={id => setChoices(old => ({ ...old, [index]: id || 0 }))}
              options={candidates.map(({ id, plans, offset, label }) => ({ value: id, disabled: value !== id && plans.some(p => used.has(p.id)),
                label: distanceText(offset) + ' · ' + label + ' · ' + (plans[0].destination || '未指定收款卡') }))} />
            {linked && <div className="wide" style={{ overflowWrap: 'anywhere' }}>
              {linked.plans.length > 1 && <strong>合并到账 · {linked.plans.length} 笔待收</strong>}
              {linked.plans.map(p => <div key={p.id}>
                <Flex wrap gap={6} justify="space-between"><span>{p.description}</span><b>{money(p.left)}</b></Flex>
                <div className="monthly-secondary">{p.date} 消费 · {p.due} 应回 · {p.destination || '未指定收款卡'}</div>
              </div>)}
            </div>}
            {reason && <div className="wide monthly-secondary">{reason}</div>}
            {linked && linked.plans.length > 1 && linked.plans.some(p => !p.destination.trim()) ?
              <div className="wide return-check">同日同标题，待收合计与入账一致。原消费有未指定收款卡的记录，请核对到账卡「{row.destination}」。确认后仅登记到账，不改原消费。</div> :
              !reason && linked && <div className="wide monthly-secondary">{linked.plans.length > 1 ? '同卡同日同标题，待收合计与入账金额一致' : '同卡同额，双方日期最接近'}</div>}
          </div>;
        })}
        {(other ? batch.drafts.length : matches.length) > pageSize && <Pagination simple current={page} total={other ? batch.drafts.length : matches.length} pageSize={pageSize} onChange={setPage} />}
      </>}
    </div>
  </Modal>;
}
