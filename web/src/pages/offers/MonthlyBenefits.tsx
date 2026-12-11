import { useRef, useState } from 'react';
import { Alert, Button, Card, DatePicker, Empty, Flex, InputNumber, Modal, Select, Spin, Tag, Typography } from 'antd';
import dayjs from 'dayjs';
import { api } from '../../api/client';
import type { TransactionMonthOverview } from '../../api/types';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import { formatMoney } from '../../lib/money';
import { useResource } from '../../lib/useResource';
import { paymentChannels } from './types';
import type { CatalogOffer, OfferCard, OfferRule } from './types';

type DisplayCard = Pick<OfferCard, 'id' | 'bankName' | 'nickname' | 'displayLast4'>;
type Saving = { offerId: number; cardId: number; offer: { title: string }; card: DisplayCard; amount: number };
type SavingTarget = Omit<Saving, 'amount'>;
type Benefit = {
  offerId: number; title: string; card: DisplayCard; rule: OfferRule; recommend: boolean;
  cashback: { spend: number; earned: number; cap: number | null; rate: number; headroom: number | null } | null;
  progress: { goal: number; byCount: boolean; bank: number | null; estimate: number | null } | null;
};
type Summary = { month: string; through: string; total: number; savings: Saving[]; rows: Benefit[]; billCredits?: TransactionMonthOverview };

const yuan = (amount: number) => formatMoney(amount, 'CNY');
const keyOf = ({ offerId, cardId }: SavingTarget) => `${offerId}:${cardId}`;

function BenefitProgress({ benefit }: { benefit: Benefit }) {
  const { progress } = benefit;
  if (!progress) return null;
  const format = (value: number) => progress.byCount ? `${value} 笔` : yuan(value);
  const effective = progress.bank ?? progress.estimate;
  return <Flex wrap gap={6}>
    <Tag>门槛 {format(progress.goal)}</Tag>
    {progress.estimate !== null && <Tag color="blue">账单估算 {format(progress.estimate)}</Tag>}
    {progress.bank !== null && <Tag color={progress.bank >= progress.goal ? 'green' : undefined}>银行确认 {format(progress.bank)}</Tag>}
    <Typography.Text>{effective === null ? '暂无门槛进度'
      : effective < progress.goal ? `还差 ${format(progress.goal - effective)}`
        : progress.bank === null ? '估算已达标' : '银行确认已达标'}</Typography.Text>
  </Flex>;
}

function SavingEditor({ month, targets, savings, initialKey, close, onSaved }: {
  month: string; targets: SavingTarget[]; savings: Saving[]; initialKey: string; close: () => void; onSaved: () => void;
}) {
  const [key, setKey] = useState(initialKey);
  const savedAmount = (value: string) => savings.find((row) => keyOf(row) === value)?.amount ?? null;
  const [amount, setAmount] = useState<number | null>(() => savedAmount(initialKey));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const target = targets.find((item) => keyOf(item) === key);

  async function save(value: number | null) {
    if (!target || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await api.put(`/api/offers/monthly-benefits/${target.offerId}/${target.cardId}`, { month, amount: value });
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
    <Flex vertical gap={8}>
      <Select aria-label="选择要记录的信用卡优惠" optionFilterProp="label" showSearch value={key || undefined}
        placeholder="选择信用卡和优惠" disabled={busy} options={targets.map((item) => ({
          value: keyOf(item), label: `${cardDisplayLabel(item.card)} · ${item.offer.title}`,
        }))} onChange={(value) => { setKey(value); setAmount(savedAmount(value)); }} />
      <InputNumber aria-label="实际累计节省金额" prefix="¥" placeholder="该优惠当月实际累计节省"
        min={0} max={999_999_999.99} precision={2} value={amount} disabled={busy} onChange={setAmount} />
      <Typography.Text type="secondary">同一卡同一优惠每月记一笔累计实省，修改金额会更新该月记录。</Typography.Text>
      {error && <Alert type="error" title={error} />}
      <Flex gap={8}>
        <Button type="primary" disabled={!target || amount === null} loading={busy} onClick={() => void save(amount)}>保存</Button>
        {savedAmount(key) !== null && <Button disabled={busy} onClick={() => void save(null)}>清除记录</Button>}
      </Flex>
    </Flex>
  </Modal>;
}

export function MonthlyBenefits({ today, offers, cards, describe }: {
  today: string; offers: CatalogOffer[]; cards: OfferCard[]; describe: (rule: OfferRule) => string;
}) {
  const thisMonth = today.slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [editing, setEditing] = useState<string | null>(null);
  const { data, loading, error, refresh } = useResource<Summary>(`/api/offers/monthly-benefits?month=${encodeURIComponent(month)}`);
  const savings = data?.savings ?? [];
  const targets = new Map<string, SavingTarget>(savings.map((row) => [keyOf(row), row]));
  for (const offer of offers) {
    if (offer.review !== 'ready') continue;
    for (const card of cards.filter(({ id }) => offer.applicableCardIds.includes(id))) {
      const item = { offerId: offer.id, cardId: card.id, offer: { title: offer.rule.title }, card };
      targets.set(keyOf(item), item);
    }
  }
  const totals = new Map<number, { card: DisplayCard; cents: number }>();
  for (const saving of savings) {
    totals.set(saving.cardId, { card: saving.card, cents: (totals.get(saving.cardId)?.cents ?? 0) + Math.round(saving.amount * 100) });
  }

  return <Flex vertical gap={12}>
    <Flex gap={8} wrap align="center" justify="space-between">
      <DatePicker picker="month" aria-label="权益统计月份" allowClear={false} format="YYYY-MM" value={dayjs(month)}
        disabledDate={(date) => date.format('YYYY-MM') > thisMonth}
        onChange={(date) => { if (date) setMonth(date.format('YYYY-MM')); }} />
      <Button type="primary" disabled={!data || targets.size === 0} onClick={() => setEditing('')}>记录实省</Button>
    </Flex>
    {loading && <Spin />}
    {error && <Alert type="error" title={error} action={<Button size="small" onClick={() => void refresh()}>重试</Button>} />}
    {data && <>
      {!!data.billCredits?.currencies.length && <Card size="small" title="账单识别的优惠入账">
        <Flex vertical gap={8}>
          <Flex wrap gap={6}>{data.billCredits.currencies.map(({ currency, cashback, cardCredit }) => <Tag key={currency} color="green">
            返现 {formatMoney(cashback, currency)} · 刷卡金 {formatMoney(cardCredit, currency)}
          </Tag>)}</Flex>
          {data.billCredits.cards.map((row) => <Typography.Text key={row.key}>
            {cardDisplayLabel(row)} · 返现 {formatMoney(row.cashback, row.currency)} · 刷卡金 {formatMoney(row.cardCredit, row.currency)}
          </Typography.Text>)}
          <Typography.Text type="secondary">账单入账和下方手动记录分别汇总，避免同一笔优惠重复累计。</Typography.Text>
        </Flex>
      </Card>}
      <Card size="small" title={`已记录实省 ${yuan(data.total)}`}>
        {savings.length === 0 ? <Typography.Text type="secondary">暂无实际入账或使用记录</Typography.Text>
          : <Flex vertical gap={8}>
            <Flex wrap gap={6}>{[...totals.values()].map(({ card, cents }) =>
              <Tag key={card.id}>{cardDisplayLabel(card)} · {yuan(cents / 100)}</Tag>)}</Flex>
            {savings.map((row) => <Flex key={keyOf(row)} wrap gap={6} align="center" justify="space-between">
              <Typography.Text>{cardDisplayLabel(row.card)} · {row.offer.title} · {yuan(row.amount)}</Typography.Text>
              <Button size="small" onClick={() => setEditing(keyOf(row))}>编辑实省</Button>
            </Flex>)}
          </Flex>}
      </Card>
      <Typography.Title level={5}>用卡建议与月度进度</Typography.Title>
      {data.rows.length === 0 && <Empty description="暂无匹配的月度权益，可在我的卡优惠同步对应卡片官网" />}
      {data.rows.map((row) => <Card key={`${row.offerId}:${row.card.id}`} size="small" title={row.title}>
        <Flex vertical gap={6}>
          <Flex wrap gap={6} align="center" justify="space-between">
            <Typography.Text strong>{cardDisplayLabel(row.card)}</Typography.Text>
            {row.recommend && <Tag color="blue">同渠道计划内消费可优先核对</Tag>}
          </Flex>
          <BenefitProgress benefit={row} />
          {row.cashback && <Typography.Text>
            可识别渠道消费 {yuan(row.cashback.spend)} · 按 {row.cashback.rate}% 估算 {yuan(row.cashback.earned)}
            {row.cashback.cap !== null && ` · 标准月上限 ${yuan(row.cashback.cap)}`}
            {row.cashback.headroom !== null && ` · 距上限 ${yuan(row.cashback.headroom)}`}
          </Typography.Text>}
          {row.rule.estimateByChannel && !row.cashback && <Typography.Text type="secondary">暂无可识别的渠道明细</Typography.Text>}
          {!row.progress && row.rule.needsEligibility && <Typography.Text type="secondary">领取或兑换资格以银行显示为准</Typography.Text>}
          {!row.cashback && (row.rule.discount.type !== 'service' || row.rule.faceValue != null) &&
            <Typography.Text>{describe(row.rule)}</Typography.Text>}
          {row.rule.channels.length > 0 && <Typography.Text type="secondary">{row.rule.channels.map((channel) => paymentChannels[channel]).join(' / ')}</Typography.Text>}
          {row.rule.entry && <Typography.Text type="secondary">{row.rule.entry}</Typography.Text>}
          <Flex wrap gap={8} align="center">
            {row.rule.sourceUrl && <a href={row.rule.sourceUrl} target="_blank" rel="noreferrer">查看官方原文</a>}
            <Button size="small" onClick={() => setEditing(`${row.offerId}:${row.card.id}`)}>记录此项实省</Button>
          </Flex>
        </Flex>
      </Card>)}
    </>}
    {editing !== null && <SavingEditor key={`${month}:${editing}`} month={month} initialKey={editing} savings={savings}
      targets={[...targets.values()]} close={() => setEditing(null)} onSaved={() => { void refresh(); }} />}
  </Flex>;
}
