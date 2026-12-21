import { useState, type ReactNode } from 'react';
import { Button, Empty, Flex, Segmented, Tag } from 'antd';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import { displayDate } from '../../lib/displayDate';
import { formatMoney } from '../../lib/money';
import { paymentChannels, type OfferRule } from './types';
import { SavingBreakdown, type Saving, type SavingTarget } from './MonthlySavings';
import type { MonthlyReward } from './MonthlyRewardEstimate';

export type Spend = { goal: number; byCount: boolean; bank: number | null; estimate: number | null;
  basis?: 'calendar_month' | 'statement_month' | 'date_range'; currency?: string; startsOn?: string; endsOn?: string };
export type Benefit = {
  available?: boolean;
  review?: import('./RewardReview').Review;
  linkedGoalId?: string; offerId: number; title: string; card: SavingTarget['card']; rule: OfferRule; recommend: boolean;
  progress: Spend | null; spendPriority?: boolean; reward?: MonthlyReward | null;
  cashback: { spend: number; earned: number; cap: number | null; rate: number; headroom: number | null } | null;
};

export function SpendProgress({ spend, closed, children, countGate }: {
  spend: Spend; closed: boolean; children?: ReactNode; countGate?: boolean;
}) {
  const { bank, estimate, byCount, goal, currency, basis, startsOn, endsOn } = spend;
  const value = bank ?? estimate;
  const format = (n: number) => byCount ? `${n} 笔` : formatMoney(n, currency);
  const period = basis === 'statement_month' ? '账单月' : basis === 'date_range' ? '指定期间' : '自然月';
  return <div className="monthly-spend">
    <Flex wrap gap={6} justify="space-between" align="center">
      <span>{period} · {value === null ? `目标 ${format(goal)}` :
        `${bank != null ? '银行确认' : '账单估算'} ${byCount ? value : format(value)} / ${format(goal)}`}</span>
      {value === null ? <span className="monthly-secondary">暂无消费明细</span> :
        value < goal ? <strong className="monthly-pending">{closed ? '本期差' : '还差'} {format(goal - value)}</strong> :
          <strong className="monthly-met">{countGate ? '笔数已达标' : bank !== null ? '银行已确认达标' : '估算已达标'}</strong>}
    </Flex>
    {value !== null && <progress aria-label={`${period}消费进度`} max={goal} value={Math.min(goal, value)} />}
    {bank !== null && estimate !== null && <div className="monthly-secondary">账单估算 {format(estimate)}</div>}
    {basis !== 'calendar_month' && startsOn && endsOn && <div className="monthly-secondary">
      统计期 {displayDate(startsOn)} 至 {displayDate(endsOn)}
    </div>}
    {children}
  </div>;
}

function BenefitItem({ row, saving, priority, expired, closed, edit, describe }: {
  row: Benefit; saving?: Saving; priority: boolean; expired: boolean; closed: boolean;
  edit: () => void; describe: (rule: OfferRule) => string;
}) {
  const { rule, progress, cashback, reward } = row;
  const requirements = [
    rule.requiresRegistration && '需报名', rule.requiresClaim && '需领券', rule.needsEligibility && '资格以银行为准',
    rule.threshold != null && `满 ${formatMoney(rule.threshold)} 可用`, rule.totalUses != null && `每月限 ${rule.totalUses} 次`,
  ].filter(Boolean);
  return <article className="monthly-benefit">
    <Flex align="center" gap={6} wrap>
      <span className="monthly-bank">{cardDisplayLabel(row.card)}</span>
      {priority && <Tag color="blue">{row.spendPriority ? '未达门槛' : '还有返现空间'}</Tag>}
      {expired && <Tag>已结束</Tag>}
    </Flex>
    <h4>{row.title}</h4>
    {progress && !row.linkedGoalId && <SpendProgress spend={progress} closed={closed} />}
    {cashback ? <>
      <div>按 {cashback.rate}% 估算 {formatMoney(cashback.earned)}
        {cashback.cap !== null && ` · 标准月上限 ${formatMoney(cashback.cap)}`}</div>
      <div className="monthly-secondary">可识别渠道消费 {formatMoney(cashback.spend)}
        {cashback.headroom !== null && (cashback.headroom > 0 ? ` · 剩余返现额度 ${formatMoney(cashback.headroom)}` : ' · 已达标准上限')}</div>
    </> : reward?.kind === 'up' ? <>
      {reward.spend == null ? <div className="monthly-secondary">暂无可识别的渠道明细</div> :
        <div>预计累计 {reward.tiers.map((item) => `${item.tier} ${item.earned.toFixed(2)} UP 金`).join(' / ')}</div>}
      <div className="monthly-secondary">按本卡估算。名下多张 UP 卡合计满 10 笔可兑换，每人每月累计上限 200、兑换上限 100 UP 金。</div>
    </> : <>
      {(rule.discount.type !== 'service' || rule.faceValue != null) && <div>{describe(rule)}</div>}
      {rule.estimateByChannel && <div className="monthly-secondary">暂无可识别的渠道明细</div>}
    </>}
    {rule.channels.length > 0 && <div>{rule.channels.map((channel) => paymentChannels[channel]).join(' / ')}</div>}
    {!!requirements.length && <div className="monthly-secondary">{requirements.join(' · ')}</div>}
    {rule.entry && <div className="monthly-secondary">{rule.entry}</div>}
    {saving && <SavingBreakdown row={saving} />}
    <Flex wrap gap={8} align="center" justify="space-between">
      <Flex wrap gap={8} align="center" className="monthly-secondary">
        {rule.endsOn && <span>{displayDate(rule.endsOn)} 截止</span>}
        {rule.sourceUrl && <a href={rule.sourceUrl} target="_blank" rel="noreferrer">查看原文</a>}
      </Flex>
      <Button size="small" onClick={edit}>
        {!saving ? '记录此项实省' : saving.pendingAmount > 0 ? '核对此项实省' : '编辑此项实省'}
      </Button>
    </Flex>
  </article>;
}

export function MonthlyProgress({ rows, savings, month, today, edit, describe, showCardOffers, sortControl }: {
  sortControl?: ReactNode;
  rows: Benefit[]; savings: Saving[]; month: string; today: string; edit: (key: string) => void;
  describe: (rule: OfferRule) => string; showCardOffers: () => void;
}) {
  const [filter, setFilter] = useState('all');
  const current = month === today.slice(0, 7);
  const byOfferAndCard = new Map(savings.map((row) => [`${row.offerId}:${row.cardId}`, row]));
  const items = rows.map((row) => {
    const { progress } = row;
    const actual = progress?.bank ?? progress?.estimate;
    const expired = !!row.rule.endsOn && row.rule.endsOn < today;
    const closed = expired || !current || (!!progress?.endsOn && progress.endsOn < today);
    const below = (!row.linkedGoalId || !!row.reward) && !!progress && actual != null && actual < progress.goal;
    const priority = !closed && (row.spendPriority || (!below && row.recommend));
    return { row, priority, expired, closed, below };
  });
  const below = items.filter((item) => item.below && (!current || !item.closed));
  const priority = items.filter((item) => item.priority);
  const visible = filter === 'below' ? below : filter === 'priority' ? priority : items;
  return <section className="monthly-panel monthly-progress" aria-label="权益进度">
    <Flex wrap gap={8} justify="space-between" align="center">
      <Flex gap={10} align="center"><h3>权益进度</h3>{sortControl}</Flex>
      {items.length > 0 && <Segmented size="small" value={filter} onChange={setFilter} options={[
        { label: `全部 ${items.length}`, value: 'all' },
        { label: `${current ? '待达标' : '未达标'} ${below.length}`, value: 'below' },
        ...(current ? [{ label: `可关注 ${priority.length}`, value: 'priority' }] : []),
      ]} />}
    </Flex>
    {items.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当月暂无匹配的月度权益">
      <Button onClick={showCardOffers}>查看我的卡优惠</Button>
    </Empty> : <>
      {items.some(({ row }) => row.cashback || row.reward) && <div className="monthly-secondary">预计返现和 UP 金均未计入实省合计。</div>}
      {!visible.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无符合筛选条件的权益" />}
      {visible.map(({ row, priority, expired, closed }) => {
        const key = `${row.offerId}:${row.card.id}`;
        return <BenefitItem key={key} row={row} saving={byOfferAndCard.get(key)} priority={priority} expired={expired}
          closed={closed} edit={() => edit(key)} describe={describe} />;
      })}
    </>}
  </section>;
}
