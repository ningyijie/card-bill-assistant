import { useRef, useState } from 'react';
import { Alert, Button, DatePicker, Flex, InputNumber, Modal, Segmented, Select, Space, Spin, Typography } from 'antd';
import dayjs from 'dayjs';
import { api } from '../../api/client';
import { useLastMailboxSync } from '../../historyGate';
import { displayDate } from '../../lib/displayDate';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import { formatMoney } from '../../lib/money';
import { useDataChanged } from '../../lib/dataChanged';
import { useResource } from '../../lib/useResource';
import { LeftOutlined, PlusOutlined, RightOutlined } from '../../skins/icons';
import { MonthlyProgress, type Benefit } from './MonthlyProgress';
import { BenefitOrder, orderedBenefits } from './BenefitOrder';
import { MonthlyGoals, type SpendGoal } from './MonthlyGoals';
import { ChannelPoints, type PointGroup } from './ChannelPoints';
import { MonthlySavings, SavingsOverview, type BillReward, type CardSaving, type Saving, type SavingTarget } from './MonthlySavings';
import type { CatalogOffer, OfferCard, OfferRule } from './types';
import './monthly-benefits.css';

type SavingMode = 'auto' | 'additional' | 'linked';
type Summary = { month: string; progressOrder?: string[]; spendGoals?: SpendGoal[]; savings: Saving[]; rows: Benefit[];
  billRewardEntries: BillReward[]; cardSavings: CardSaving[]; pointGroups?: PointGroup[]; pointChannels?: string[]; mutedClaimCards?: number[] };
const yuan = (amount: number) => formatMoney(amount, 'CNY');
const keyOf = ({ offerId, cardId }: SavingTarget) => `${offerId}:${cardId}`;

function SavingEditor({ month, targets, savings, billRewards, initialKey, close, onSaved }: {
  month: string; targets: SavingTarget[]; savings: Saving[]; billRewards: BillReward[];
  initialKey: string; close: () => void; onSaved: () => void;
}) {
  const [key, setKey] = useState(initialKey);
  const savedFor = (value: string) => savings.find((row) => keyOf(row) === value);
  const savedMode = (value: string): SavingMode => {
    const keys = savedFor(value)?.billRewardKeys;
    return keys == null ? 'auto' : keys.length ? 'linked' : 'additional';
  };
  const [amount, setAmount] = useState<number | null>(() => savedFor(initialKey)?.amount ?? null);
  const [mode, setMode] = useState<SavingMode>(() => savedMode(initialKey));
  const [rewardKeys, setRewardKeys] = useState(() => savedFor(initialKey)?.billRewardKeys ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const target = targets.find((item) => keyOf(item) === key);
  const available = billRewards.filter((reward) => reward.cardId === target?.cardId
    && reward.currency === 'CNY' && reward.amount > 0);
  const selected = rewardKeys.filter((rewardKey) => available.some((reward) => reward.key === rewardKey));

  const linkedCents = available.reduce((sum, entry) =>
    selected.includes(entry.key) ? sum + Math.round(entry.amount * 100) : sum, 0);

  async function save(value: number | null) {
    if (!target || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const billRewardKeys = mode === 'linked' ? selected : mode === 'additional' ? [] : null;
      await api.put(`/api/offers/monthly-benefits/${target.offerId}/${target.cardId}`, { month, amount: value, billRewardKeys });
      onSaved();
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存实省金额失败');
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }

  return <Modal open title={`${month} 实省金额`} onCancel={busy ? undefined : close} footer={null}>
    <Flex vertical gap={10}>
      <Typography.Text strong>信用卡与优惠</Typography.Text>
      <Select aria-label="选择要记录的信用卡优惠" optionFilterProp="label" showSearch value={key || undefined}
        placeholder="选择信用卡和优惠" disabled={busy} options={targets.map((item) => ({
          value: keyOf(item), label: `${cardDisplayLabel(item.card)} · ${item.offer.title}`,
        }))} onChange={(value) => {
          setKey(value);
          setAmount(savedFor(value)?.amount ?? null);
          setMode(savedMode(value));
          setRewardKeys(savedFor(value)?.billRewardKeys ?? []);
        }} />
      <Typography.Text strong>当月累计实省</Typography.Text>
      <InputNumber style={{ width: '100%' }} aria-label="实际累计节省金额" prefix="¥" placeholder="该优惠当月实际累计节省"
        min={0} max={999_999_999.99} precision={2} value={amount} disabled={busy} onChange={setAmount} />
      <Typography.Text type="secondary">填写这项优惠当月累计节省的金额，包括已在账单中显示的部分。</Typography.Text>
      <Select aria-label="账单入账核对方式" value={mode} onChange={setMode} disabled={busy || !target}
        options={[
          { value: 'auto', label: '自动核对账单' },
          { value: 'additional', label: '这笔优惠单独计入' },
          { value: 'linked', label: '关联账单中相同的优惠', disabled: !available.length },
        ]} />
      {mode === 'linked' && <Select mode="multiple" aria-label="选择重复的账单入账" placeholder="选择已包含在金额里的账单入账"
        value={selected} onChange={setRewardKeys} disabled={busy} maxCount={200} optionFilterProp="label"
        options={available.map((entry) => ({ value: entry.key, label: `${entry.date} · ${entry.description} · ${yuan(entry.amount)}` }))} />}
      {mode === 'linked' && selected.length > 0 && amount !== null && <Alert type="info"
        title={`已关联 ${yuan(linkedCents / 100)}，本月手动补计 ${yuan(Math.max(0, Math.round(amount * 100) - linkedCents) / 100)}`} />}
      {mode === 'additional' && <Typography.Text type="secondary">仅用于账单中没有重复入账的独立优惠。</Typography.Text>}
      {mode === 'auto' && <Typography.Text type="secondary">发现可能重复的入账时，核对后再将手动记录计入合计。</Typography.Text>}
      {error && <Alert type="error" title={error} />}
      <Flex gap={8} justify="end">
        <Button type="primary" disabled={!target || amount === null || (mode === 'linked' && !selected.length)}
          loading={busy} onClick={() => void save(amount)}>保存</Button>
        {savedFor(key) && <Button disabled={busy} onClick={() => void save(null)}>清除记录</Button>}
      </Flex>
    </Flex>
  </Modal>;
}

export function MonthlyBenefits({ today, offers, cards, describe, showCardOffers, params, updateParams, open }: {
  today: string; offers: CatalogOffer[]; cards: OfferCard[]; describe: (rule: OfferRule) => string;
  showCardOffers: (cardId?: number) => void;
  params?: URLSearchParams; updateParams?: (query: URLSearchParams) => void;
  open?: (to: string, cardId?: number, section?: 'product') => void;
}) {
  const sync = useLastMailboxSync();
  const thisMonth = today.slice(0, 7);
  const [local, setLocal] = useState(new URLSearchParams());
  const search = params ?? local;
  const monthParam = search.get('month') || '';
  const month = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(monthParam) && monthParam >= '1970-01' && monthParam <= thisMonth
    ? monthParam : thisMonth;
  const cardId = Number(search.get('cardId')) || undefined;
  const pane = search.get('pane') === 'savings' ? 'savings' : 'progress';
  const update = (key: string, value?: string) => {
    const next = new URLSearchParams(search);
    if (value) next.set(key, value); else next.delete(key);
    (updateParams ?? setLocal)(next);
  };
  const setMonth = (month: string) => update('month', month === thisMonth ? undefined : month);
  const [editing, setEditing] = useState<string | null>(null);
  const { data, loading, error, refresh } = useResource<Summary>(`/api/offers/monthly-benefits?month=${month}`);
  useDataChanged(() => refresh());
  const matchesCard = (id: number | null) => cardId === undefined || cardId === id;
  const savings = data?.savings.filter((row) => matchesCard(row.cardId)) ?? [];
  const cardSavings = data?.cardSavings.filter((row) => matchesCard(row.cardId)) ?? [];
  const order = data?.progressOrder ?? [];
  const benefits = orderedBenefits(data?.rows ?? [], order).filter((row) => matchesCard(row.card.id));
  const allGoals = (data?.spendGoals ?? []).map((goal) => ({
    ...goal, offerId: 'g' + goal.ruleId, title: goal.name,
  }));
  const goals = orderedBenefits(allGoals, order).filter((row) => matchesCard(row.card.id));
  const pointGroups = (data?.pointGroups ?? []).filter(({ cards }) => cards.some(({ id }) => matchesCard(id)));
  const pending = savings.filter((row) => row.pendingAmount > 0).length;
  const targets = new Map<string, SavingTarget>(savings.map((row) => [keyOf(row), row]));
  for (const offer of offers) {
    if (offer.review !== 'ready') continue;
    for (const card of cards) {
      if (!matchesCard(card.id) || !offer.applicableCardIds.includes(card.id)) continue;
      const item = { offerId: offer.id, cardId: card.id, offer: { title: offer.rule.title }, card };
      targets.set(keyOf(item), item);
    }
  }
  const monthStart = dayjs(month + '-01');
  const scope = `${month}:${cardId ?? 'all'}`;
  const changeMonth = (offset: number) => setMonth(monthStart.add(offset, 'month').format('YYYY-MM'));

  return <div className="monthly-benefits">
    <Segmented block value={pane} onChange={(key) => update('pane', key)} options={[
      { label: month === thisMonth ? '本期进度' : '当期进度', value: 'progress' },
      { label: (month === thisMonth ? '本月实省' : '当月实省') + (pending ? ' · ' + pending + ' 待核对' : ''), value: 'savings' },
    ]} />
    <div className="monthly-toolbar">
      <Flex gap={8} align="center">
        <Space.Compact>
          <Button aria-label="上个月" icon={<LeftOutlined />} disabled={month <= '1970-01'} onClick={() => changeMonth(-1)} />
          <DatePicker picker="month" aria-label="权益统计月份" allowClear={false} format="YYYY-MM" value={monthStart}
            disabledDate={(date) => date.format('YYYY-MM') > thisMonth || date.year() < 1970}
            onChange={(date) => { if (date) setMonth(date.format('YYYY-MM')); }} />
          <Button aria-label="下个月" icon={<RightOutlined />} disabled={month >= thisMonth} onClick={() => changeMonth(1)} />
        </Space.Compact>
        {month !== thisMonth && <Button type="link" size="small" onClick={() => setMonth(thisMonth)}>回到本月</Button>}
      </Flex>
      <Select className="monthly-card-select" aria-label="按卡片筛选月度权益" showSearch optionFilterProp="label"
        allowClear placeholder="全部卡片" value={cardId} onChange={(id) => update('cardId', id ? String(id) : undefined)}
        options={cards.map((card) => ({ value: card.id, label: cardDisplayLabel(card) }))} />
      <Button type="primary" icon={<PlusOutlined />} disabled={!data || targets.size === 0} onClick={() => setEditing('')}>记录实省</Button>
    </div>
    {pane === 'progress' && sync && <div className="monthly-secondary">
      邮箱最近同步 {displayDate(sync, { time: true })} · 未出账交易可能尚未计入，可补充截图核对。
    </div>}
    {loading && !data && <Spin />}
    {error && <Alert type="error" title={error} action={<Button size="small" onClick={() => void refresh()}>重试</Button>} />}
    {data && <>
      {pane === 'savings' ? <>
        <SavingsOverview rows={cardSavings} month={month} />
        <MonthlySavings key={scope} month={month} rows={cardSavings} savings={savings} entries={data.billRewardEntries}
          edit={(row) => setEditing(keyOf(row))} />
      </> : <div key={scope} className="monthly-columns">
        <div className="monthly-savings">
          <MonthlyGoals goals={goals} current={month === thisMonth} onRefresh={refresh} open={open} mutedClaimCards={data.mutedClaimCards}
            benefits={benefits} sortControl={<BenefitOrder goals rows={allGoals} order={order} onSaved={refresh} />} />
          <ChannelPoints groups={pointGroups} channels={data.pointChannels ?? []} current={month === thisMonth} refresh={refresh}
            focus={search.get('focus') === 'points'} />
        </div>
        <MonthlyProgress rows={benefits} savings={savings} month={month} today={today}
          sortControl={<BenefitOrder rows={data.rows} order={order} onSaved={refresh} />}
          describe={describe} edit={setEditing} showCardOffers={() => showCardOffers(cardId)} />
      </div>}
    </>}
    {editing !== null && data && <SavingEditor key={`${month}:${editing}`} month={month} initialKey={editing} savings={savings}
      billRewards={data.billRewardEntries} targets={[...targets.values()]} close={() => setEditing(null)} onSaved={() => { void refresh(); }} />}
  </div>;
}
