import { RepaymentCalendar } from '../nas/RepaymentCalendar';
import BillRecognitionLog from '../components/BillRecognitionLog';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Alert, App, Button, Input, Segmented, Select, Space } from 'antd';
import { FilterOutlined, ProfileOutlined, SettingOutlined, ThunderboltOutlined } from '../skins/icons';
import { Popup } from 'antd-mobile';
import { api } from '../api/client';
import type { AgendaView, CardRow } from '../api/types';
import { Page } from '../components/Layout';
import { AgendaPage } from '../components/AgendaList';
import { AnimatedCount } from '../components/AnimatedNumber';
import ReminderSettings from '../components/ReminderSettings';
import BillStatistics from '../components/BillStatistics';
import BillImageCapture from '../components/BillImageCapture';
import { useResource } from '../lib/useResource';
import { cardDisplayLabel } from '../lib/cardDisplay';
import { useDataChanged } from '../lib/dataChanged';
import { useResponsive } from '../responsive';
import { useHistoryGate } from '../historyGate';

const views = [{ value: 'open', label: '待处理' }, { value: 'today', label: '今日应提醒' }, { value: 'upcoming', label: '未来 30 天' }, { value: 'history', label: '历史' }];
export default function Bills() {
  const { isMobile } = useResponsive();
  const { message } = App.useApp();
  const { mayRunRestrictedAction, blockedReason } = useHistoryGate();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const queryText = params.get('q') ?? '';
  useEffect(() => setSearch(queryText), [queryText]);
  const view = (views.some(item => item.value === params.get('view')) ? params.get('view') : 'open') as AgendaView;
  const [settings, setSettings] = useState(false);
  const [stats, setStats] = useState(false);
  const [filters, setFilters] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const diagnostic = params.get('diagnosis') === 'ocr';
  const [captureOpen, setCaptureOpen] = useState(params.get('import') === 'screenshot');
  const captureId = params.get('capture') ?? undefined;
  const [revision, setRevision] = useState(0);
  const [cardsRevision, setCardsRevision] = useState(0);
  // 升级迁移等全局流程改写业务数据后，账单清单与筛选用卡片列表全部重新加载。
  useDataChanged((reason) => {
    if (reason === 'payment') return;
    setRevision(current => current + 1);
    setCardsRevision(current => current + 1);
  });
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<{ pushed: number; skipped: number; failed: number }>();
  const [runError, setRunError] = useState('');
  const lock = useRef(false);
  const cards = useResource<CardRow[]>('/api/cards', cardsRevision);
  const update = (values: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    Object.entries(values).forEach(([key, value]) => value ? next.set(key, value) : next.delete(key));
    next.delete('page'); setParams(next, { replace: true });
  };
  const query = new URLSearchParams(params); query.set('view', view); query.delete('diagnosis'); query.delete('calendar'); query.delete('capture'); query.delete('import');
  const scope = new URLSearchParams();
  ['cardId', 'cardIds', 'bank'].forEach(key => { const value = params.get(key); if (value) scope.set(key, value); });
  const kinds = [
    { value: 'credit_bill', label: '信用卡账单' }, { value: 'fixed_bill', label: '固定账单' }, { value: 'dynamic_bill', label: '动态账单' }, { value: 'general', label: '常规提醒' }, { value: 'statement', label: '出账提醒' }, { value: 'fee', label: '年费提醒' }, { value: 'repayment', label: '还款提醒' },
  ];
  const scopedCard = cards.data?.find(card => String(card.id) === params.get('cardId'));
  const applied = [
    params.get('bank'), scopedCard ? cardDisplayLabel(scopedCard) : params.has('cardId') && '指定卡片',
    params.has('cardIds') && '指定卡组', kinds.find(k => k.value === params.get('kind'))?.label, params.get('q'),
  ].filter(Boolean).join(' · ');
  const clearFilters = () => { setSearch(''); setParams({ view }, { replace: true }); };
  const searchField = <Input.Search aria-label="搜索账单和提醒" placeholder="搜索银行、卡尾或提醒" allowClear value={search} onChange={event => setSearch(event.target.value)} onSearch={q => update({ q: q.trim() })} />;
  const fields = <div className="agenda-filters">
    <Select variant={isMobile ? 'outlined' : 'borderless'} aria-label="银行" placeholder="全部银行" allowClear value={params.get('bank') ?? undefined}
      options={[...new Set(cards.data?.map(card => card.bankName))].map(value => ({ value, label: value }))} onChange={bank => update({ bank, cardId: undefined, cardIds: undefined })} />
    <Select variant={isMobile ? 'outlined' : 'borderless'} aria-label="卡片" placeholder="全部卡片" allowClear showSearch optionFilterProp="label" value={params.get('cardId') ? Number(params.get('cardId')) : undefined}
      options={cards.data?.filter(card => !params.get('bank') || card.bankName === params.get('bank')).map(card => ({ value: card.id, label: cardDisplayLabel(card) }))} onChange={id => update({ cardId: id ? String(id) : undefined, cardIds: undefined })} />
    <Select variant={isMobile ? 'outlined' : 'borderless'} aria-label="记录类型" placeholder="全部类型" allowClear value={params.get('kind') ?? undefined} onChange={kind => update({ kind })} options={kinds} />
    {isMobile && searchField}
    {(isMobile || ['bank', 'cardId', 'cardIds', 'kind', 'q'].some(key => params.has(key))) && <Button type={isMobile ? 'default' : 'text'} onClick={clearFilters}>清除筛选</Button>}
  </div>;
  const changed = () => setRevision(value => value + 1);
  const run = async () => {
    if (lock.current) return;
    if (!mayRunRestrictedAction()) { message.warning(blockedReason); return; }
    lock.current = true; setRunning(true); setRunError('');
    try { setRunResult(await api.post('/api/jobs/reminders/run')); changed(); }
    catch (e) { setRunError(e instanceof Error ? e.message : '推送失败，请重试'); }
    finally { lock.current = false; setRunning(false); }
  };
  const captureButton = <Button type="primary" className="agenda-capture-launch" aria-label="导入账单截图" onClick={() => setCaptureOpen(true)}>{isMobile ? '导入截图' : '导入账单截图'}</Button>;
  const tools = [
    { label: '还款日历', onClick: () => update({ calendar: '1' }) },
    { label: '识别日志', onClick: () => setShowLog(true) },
    { label: '消费分析', onClick: () => navigate('/spending') },
    { label: '账单明细', onClick: () => navigate('/transactions' + (scope.size ? '?' + scope.toString() : ''),
      { state: { billSource: { path: '/bills' + window.location.search } } }) },
    { label: '账单统计', icon: <ProfileOutlined />, onClick: () => setStats(true) },
  ];
  const settingsActions = <Space wrap className="agenda-settings-launch">
    {isMobile ? <Button onClick={() => setShowTools(true)}>更多</Button> : <>
      {captureButton}
      {tools.map(({ label, ...action }) => <Button key={label} type="text" {...action}>{label}</Button>)}
    </>}
    <Button type={isMobile ? 'default' : 'text'} icon={<SettingOutlined />} onClick={() => setSettings(true)}
      aria-label="自定义账单/提醒">{isMobile ? '提醒' : '自定义账单/提醒'}</Button>
  </Space>;
  const controls = <>
    <div className="agenda-toolbar agenda-navigation">
      <Segmented className={isMobile ? 'nas-nav' : undefined} block={isMobile} options={views} value={view} onChange={value => update({ view: String(value) })} />
      {isMobile && <Button icon={<FilterOutlined />} onClick={() => setFilters(true)}>筛选</Button>}
      {isMobile && settingsActions}
      {isMobile && captureButton}
      {!isMobile && <div className="agenda-table-search">{searchField}</div>}
    </div>
    {isMobile && applied && <div className="bill-applied"><span>{applied}</span>
      <Button type="link" size="small" onClick={clearFilters}>清除筛选</Button></div>}
    {!isMobile && fields}
    {view === 'today' && <div className="agenda-toolbar"><Button icon={<ThunderboltOutlined />} loading={running} onClick={() => void run()}>立即推送今日提醒</Button>{runResult && <span role="status">已推送 <AnimatedCount value={runResult.pushed} suffix=" 条" /> · 已推送过 <AnimatedCount value={runResult.skipped} suffix=" 条" />{runResult.failed ? <> · 失败 <AnimatedCount value={runResult.failed} suffix=" 条" /></> : ''}</span>}{runError && <Alert type="error" title={runError} />}</div>}
  </>;
  return <Page title="账单中心" className="bill-center" extra={settingsActions}>
    {isMobile && controls}
    <AgendaPage query={query.toString()} revision={revision} controls={isMobile ? undefined : controls} />
    <Popup visible={showTools} position="bottom" closeOnMaskClick onClose={() => setShowTools(false)} bodyClassName="transaction-filter-sheet">
      <Space orientation="vertical" style={{ width: '100%', padding: 16 }}>
        {tools.map(({ label, onClick }) => <Button key={label} size="large" block onClick={() => { setShowTools(false); onClick(); }}>{label}</Button>)}
        <Button type="text" size="large" block onClick={() => setShowTools(false)}>取消</Button>
      </Space>
    </Popup>
    <Popup visible={filters} position="bottom" closeOnMaskClick onClose={() => { setSearch(params.get("q") ?? ""); setFilters(false); }} bodyClassName="transaction-filter-sheet"><h3 style={{ padding: '16px 20px 0' }}>筛选账单</h3>{fields}<Button type="primary" block style={{ marginBottom: 20 }} onClick={() => { update({ q: search.trim() }); setFilters(false); }}>查看结果</Button></Popup>
    {settings && <ReminderSettings onClose={() => setSettings(false)} onChanged={changed} />}
    {params.get('calendar') === '1' && <RepaymentCalendar scope={scope.toString()} close={() => update({ calendar: undefined })} />}
    {(showLog || diagnostic) && <BillRecognitionLog onClose={() => { setShowLog(false); if (diagnostic) update({ diagnosis: undefined }); }} />}
    {stats && <BillStatistics scope={scope.toString()} onClose={() => setStats(false)} />}
    {(captureOpen || captureId) && <BillImageCapture id={captureId} cards={cards.data}
      onCapture={(id) => { setCaptureOpen(true); update({ capture: id }); }}
      onClose={() => { setCaptureOpen(false); if (captureId || params.has('import')) update({ capture: undefined, import: undefined }); }} />}
  </Page>;
}
