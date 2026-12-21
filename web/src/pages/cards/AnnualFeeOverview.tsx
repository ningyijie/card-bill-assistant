import { useState } from 'react';
import { Alert, Button, Card, Empty, Flex, Input, Modal, Progress, Spin, Tag, Typography } from 'antd';
import type { AnnualFeeOverviewResponse, CardRow } from '../../api/types';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import { formatMoney } from '../../lib/money';
import { useResource } from '../../lib/useResource';
import { spendBasisLabels } from './CardSpendRules';
import './annual-fee-overview.css';

type Spending = AnnualFeeOverviewResponse['spending'][number];
type CardStatus = 'met' | 'estimated' | 'pending' | 'review' | 'other';
type ConditionStatus = Exclude<CardStatus, 'other'> | 'expired';
type Filter = CardStatus | 'all';

interface Condition {
  label: string;
  status: ConditionStatus;
  target: number | null;
  current: number | null;
  format: (value: number) => string;
  details?: string;
  periodDetails?: string;
  deadline?: string;
}

const formatCount = (value: number) => value.toLocaleString('zh-CN') + ' 笔';
const formatPoints = (value: number) => value.toLocaleString('zh-CN') + ' 积分';
const formatPeriods = (value: number) => value.toLocaleString('zh-CN') + ' 期';
const statusLabels: Record<CardStatus, string> = {
  pending: '待达标', review: '待核对', estimated: '估算已达标', met: '已达标', other: '其他',
};
const statusOrder: CardStatus[] = ['pending', 'review', 'estimated', 'met', 'other'];
const statusColors: Partial<Record<CardStatus, string>> = { pending: 'blue', review: 'gold', estimated: 'blue', met: 'green' };

function manualCondition(label: string, current: number | undefined, target: number | undefined,
  format: Condition['format'], asOf: string, deadline?: string): Condition {
  const expired = Boolean(deadline && deadline < asOf);
  const status = expired ? 'expired' : current == null || target == null ? 'review' : current >= target ? 'met' : 'pending';
  return { label, current: current ?? null, target: target ?? null, format, status, deadline,
    details: deadline ? '截止 ' + deadline : undefined };
}

function spendingCondition(progress: Spending | undefined, asOf: string): Condition {
  if (!progress) return { label: '消费达标', status: 'review', current: null, target: null,
    format: formatPeriods, details: '请在编辑年费里关联消费规则' };
  const { rule, latest, bankStreak, billEstimateStreak } = progress;
  const required = rule.consecutive ?? 1;
  const byCount = rule.metric === 'count';
  const format = byCount ? formatCount : (value: number) => formatMoney(value, rule.currency);
  const valueTarget = byCount ? rule.count : rule.amount;
  const bankValue = byCount ? latest?.bankCount ?? null : latest?.bankAmount ?? null;
  const estimate = byCount ? latest?.estimatedCount ?? null : latest?.estimatedAmount ?? null;
  const confirmed = bankStreak >= required;
  const estimatedMet = billEstimateStreak >= required;
  const displayStreak = required > 1 || (estimatedMet && (estimate == null || estimate < valueTarget))
    || (confirmed && (bankValue == null || bankValue < valueTarget));
  const ended = latest && latest.endsOn < asOf;
  const status = confirmed ? 'met' : estimatedMet ? 'estimated' : ended ? 'expired'
    : estimate == null && bankValue == null ? 'review' : 'pending';
  const duringPeriod = latest && latest.startsOn <= asOf && latest.endsOn >= asOf;
  const periodDetails = duringPeriod
    ? [
      '本期 ' + latest.label,
      estimate == null ? '暂无账单明细' : '账单估算 ' + format(estimate),
      !estimatedMet && estimate != null && estimate < valueTarget ? '还差 ' + format(valueTarget - estimate) : '',
      '截止 ' + latest.endsOn,
    ].filter(Boolean).join(' · ')
    : latest && !ended ? '开始 ' + latest.startsOn : latest ? '截止 ' + latest.endsOn : '';
  const details = [
    spendBasisLabels[rule.basis],
    displayStreak ? '账单估算最长连续' : '账单估算',
    displayStreak ? `银行确认最长连续 ${bankStreak}/${required} 期`
      : bankValue != null ? '银行确认 ' + format(bankValue) : '暂无银行确认',
    !displayStreak && latest && (latest.startsOn > asOf ? '开始 ' + latest.startsOn : '截止 ' + latest.endsOn),
  ].filter(Boolean).join(' · ');
  return {
    label: '消费达标', status, deadline: latest?.endsOn, details,
    periodDetails: displayStreak ? periodDetails : undefined,
    current: displayStreak ? billEstimateStreak : estimate,
    target: displayStreak ? required : valueTarget,
    format: displayStreak ? formatPeriods : format,
  };
}

function feeSummary(card: CardRow, asOf: string, spending?: Spending) {
  const policy = card.annualFeePolicy;
  const waiver = policy?.waiver;
  const conditions: Condition[] = [];
  if (policy && policy.charge !== 'free') {
    if (waiver === 'count' || waiver === 'either') conditions.push(manualCondition(
      '刷卡次数', policy.confirmedCount, policy.requiredCount, formatCount, asOf, policy.cycleEnd));
    if (waiver === 'points' || waiver === 'either' || waiver === 'spend_or_points') conditions.push(manualCondition(
      '积分抵扣', policy.availablePoints, policy.requiredPoints, formatPoints, asOf, policy.pointsDeadline));
    if (waiver === 'spend' || waiver === 'spend_or_points') conditions.push(spendingCondition(spending, asOf));
  }
  const status: CardStatus = conditions.some((item) => item.status === 'met') ? 'met'
    : conditions.some((item) => item.status === 'estimated') ? 'estimated' : conditions.some((item) => item.status === 'review') ? 'review'
    : conditions.some((item) => item.status === 'pending') ? 'pending' : conditions.length ? 'review' : 'other';
  const deadline = conditions.flatMap((item) => item.deadline && item.deadline >= asOf && item.status !== 'met'
    && item.status !== 'estimated' ? [item.deadline] : []).sort()[0];
  const note = policy?.charge === 'free' ? '长期免年费'
    : waiver === 'none' ? '无减免条件' : waiver === 'other' ? '其他减免条件，按银行规则核对' : '未设置减免条件';
  return { card, label: cardDisplayLabel(card), conditions, status, deadline, note, canOpenDetails: Boolean(spending) };
}

function ConditionBar({ condition }: { condition: Condition }) {
  const { label, status, current, target, format, details, periodDetails } = condition;
  const hasProgress = current != null && target != null && target > 0;
  const remaining = hasProgress ? Math.max(0, target - current) : 0;
  const progress = hasProgress ? Math.min(100, Math.round(current / target * 100)) : 0;
  const state = status === 'expired' ? '已截止' : status === 'pending' && remaining > 0
    ? '还差 ' + format(remaining) : statusLabels[status];
  return <div className="annual-fee-overview-condition">
    <Flex gap={4} wrap justify="space-between">
      <Typography.Text strong>{label}</Typography.Text>
      <Typography.Text>{state}</Typography.Text>
    </Flex>
    {hasProgress && <Progress aria-label={label + '进度'} percent={progress} size="small" showInfo={false}
      status={status === 'met' && progress === 100 ? 'success' : 'normal'} />}
    {(target != null || details) && <Typography.Text type="secondary">
      {[target != null && (current == null ? '目标 ' + format(target) : format(current) + ' / ' + format(target)), details]
        .filter(Boolean).join(' · ')}
    </Typography.Text>}
    {periodDetails && <Typography.Text type="secondary">{periodDetails}</Typography.Text>}
  </div>;
}

export function AnnualFeeOverview({ inline, open, cards, onClose, onEdit, onDetails }: {
  inline?: boolean; open: boolean;
  cards: readonly CardRow[];
  onClose: () => void;
  onEdit: (card: CardRow) => void;
  onDetails: (card: CardRow) => void;
}) {
  const { data, loading, error, refresh } = useResource<AnnualFeeOverviewResponse>(open ? '/api/cards/annual-fee-overview' : null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const byCard = new Map(data?.spending.map((progress) => [progress.cardId, progress]));
  const summaries = data ? cards.filter(({ status }) => status !== 'closed')
    .map((card) => feeSummary(card, data.asOf, byCard.get(card.id)))
    .sort((a, b) => statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status)
      || (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999') || a.label.localeCompare(b.label, 'zh-Hans-CN')) : [];
  const count = (value: Filter) => value === 'all' ? summaries.length : summaries.filter(({ status }) => status === value).length;
  const filters: Filter[] = ['all', 'pending', 'review', 'estimated', 'met'];
  const query = search.normalize('NFKC').trim().toLowerCase();
  const visible = summaries.filter((item) => (filter === 'all' || item.status === filter)
    && item.label.normalize('NFKC').toLowerCase().includes(query));
  const content = <>
    <Flex vertical gap={12}>
      <Flex gap={8} wrap justify="space-between" align="center">
        <Flex gap={6} wrap>
          {filters.map((value) => <Button key={value} type={filter === value ? 'primary' : 'default'} size="small"
            aria-pressed={filter === value} onClick={() => setFilter(value)}>
            {value === 'all' ? '全部' : statusLabels[value]} {count(value)}
          </Button>)}
        </Flex>
        <Input aria-label="筛选年费卡片" placeholder="搜索银行、尾号或别名" value={search} allowClear
          className="annual-fee-overview-search" onChange={(event) => setSearch(event.target.value)} />
      </Flex>
      {error && <Alert type="error" title={error} action={<Button size="small" onClick={() => void refresh()}>重试</Button>} />}
      {loading && !data && <Spin />}
      {data && !visible.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无匹配的卡片" />}
      {!!visible.length && <div className="annual-fee-overview-list">
        {visible.map(({ card, label, conditions, status, note, canOpenDetails }) => <Card key={card.id}
          className="annual-fee-overview-row" size="small">
          <Flex vertical gap={8}>
            <Flex justify="space-between" align="center" wrap gap={6}>
              <Flex align="center" wrap gap={6}>
                <Typography.Text strong>{label}</Typography.Text>
                {status !== 'other' && <Tag color={statusColors[status]}>{statusLabels[status]}</Tag>}
              </Flex>
              <Flex gap={4}>
                {canOpenDetails && <Button type="link" size="small" aria-label={label + ' 年费明细'}
                  onClick={() => onDetails(card)}>查看明细</Button>}
                <Button type="link" size="small" aria-label={label + ' 编辑年费'} onClick={() => onEdit(card)}>编辑年费</Button>
              </Flex>
            </Flex>
            {conditions.length > 1 && <Typography.Text type="secondary">满足任一条件即可</Typography.Text>}
            {conditions.length ? <div className="annual-fee-overview-conditions">
              {conditions.map((condition) => <ConditionBar key={condition.label} condition={condition} />)}
            </div> : <Typography.Text type="secondary">{note}</Typography.Text>}
          </Flex>
        </Card>)}
      </div>}
    </Flex>
  </>;
  return inline ? content : <Modal open={open} title="年费进度总览" width={920} footer={null} onCancel={onClose}>{content}</Modal>;
}
