import { useState, type ReactNode } from 'react';
import { Button, Flex, Switch, Tag } from 'antd';
import { api } from '../../api/client';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import { displayDate } from '../../lib/displayDate';
import { CardSpendProgress } from '../cards/CardSpendProgress';
import type { CardSpendRuleFields } from '../../api/types';
import { CeilingStatus, RewardCeiling } from './RewardCeiling';
import { SpendProgress, type Benefit, type Spend } from './MonthlyProgress';
import { RewardReview } from './RewardReview';
import { MonthlyRewardEstimate } from './MonthlyRewardEstimate';
import type { SavingTarget } from './MonthlySavings';

export type SpendGoal = Spend & {
  automatic?: boolean;
  card: SavingTarget['card']; ruleId: string; name: string; annual: boolean; annualStatus: string | null;
  ceiling?: CardSpendRuleFields['ceiling']; balance?: number | null; stage?: 'near' | 'full' | 'open' | null;
  confirmedOn?: string | null; lastTransactionOn?: string | null; needsReview?: boolean;
  remaining: number | null; priority: boolean; reminder: boolean; startsOn: string; endsOn: string;
};

// 只调整本期展示顺序，退款或进入新周期后重新按进度分组。
function goalRank(goal: SpendGoal, benefits: Benefit[]) {
  if (goal.annualStatus || goal.stage === 'full') return 2;
  if (goal.remaining !== 0) return 0;
  // 笔数达标后仍有返现或 UP 金空间，排在完全达标的项目之前。
  const hasRoom = benefits.some(({ card, linkedGoalId, reward }) =>
    card.id === goal.card.id && linkedGoalId === goal.ruleId && reward &&
    (reward.kind === 'tourism' ? (reward.spendRemaining ?? 0) > 0
      : reward.tiers.some(tier => tier.spendRemaining > 0)));
  return hasRoom ? 1 : 2;
}

function ClaimReminder({ cardId, enabled, up, refresh }: {
  cardId: number; enabled: boolean; up: boolean; refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = up ? '次月 2 日兑换提醒' : '次月 10 日领取提醒';
  async function change(next: boolean) {
    setBusy(true);
    setError('');
    try {
      await api.put('/api/offers/reward-claims/' + cardId, { enabled: next });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '更新领取提醒失败');
    } finally {
      setBusy(false);
    }
  }
  return <Flex wrap gap={8} align="center" className="monthly-secondary">
    <Switch size="small" aria-label={title} checked={enabled} loading={busy} onChange={change} />
    {title} · Bark
    {error && <span role="alert">{error}</span>}
  </Flex>;
}

export function MonthlyGoals({ goals, current, onRefresh, sortControl, open, benefits, mutedClaimCards }: {
  mutedClaimCards?: number[];
  sortControl?: ReactNode; open?: (to: string, id?: number, section?: 'product') => void; benefits: Benefit[];
  goals: SpendGoal[]; current: boolean; onRefresh: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [details, setDetails] = useState<SpendGoal['card']>();
  const ordered = current ? goals.map(goal => ({ goal, rank: goalRank(goal, benefits) }))
    .sort((a, b) => a.rank - b.rank).map(item => item.goal) : goals;
  const priority = new Set(goals.filter((goal) => goal.priority).map(({ card }) => card.id)).size;
  if (!goals.length) return <div className="monthly-panel monthly-secondary">
    暂无本期消费目标。可在「卡片管理 → 编辑卡片 → 年费与消费跟踪」设置自然月或账单月目标。
    {open && <Button type="link" onClick={() => open('/cards')}>管理卡片</Button>}
  </div>;
  return <section className="monthly-panel" aria-label="消费达标">
    <Flex wrap gap={8} align="center" justify="space-between">
      <Flex wrap gap={8} align="center">
        <h3>{current ? '本期用卡' : '当期用卡'}</h3>{sortControl}
        {priority > 0 && <Tag color="blue">{priority} 张卡优先用</Tag>}
      </Flex>
      {goals.length > 3 && <Button size="small" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起' : `查看全部 ${goals.length} 项`}
      </Button>}
    </Flex>
    <div className="monthly-goals">
      {(expanded ? ordered : ordered.slice(0, 3)).map((goal) => {
        const { card, ruleId, priority, annualStatus, endsOn, reminder } = goal;
        const linked = benefits.filter((item) => item.linkedGoalId === ruleId && item.card.id === card.id);
        const otherBenefits = linked.filter((item) => !item.reward);
        const reward = linked.find((item) => item.reward)?.reward;
        const needsTier = linked.some(({ reward }) => reward?.kind === 'up' && reward.tiers.length > 1);
        const cap = goal.ceiling;
        const reminderText = cap ? [cap.warnAt != null && cap.warnAt + '% 预警', cap.notifyFull && '到顶提醒'].filter(Boolean).join(' · ') : '';
        return <article key={`${card.id}:${ruleId}`} className="monthly-goal" data-priority={priority}>
          <Flex wrap justify="space-between" align="center" gap={6}>
            <strong>{cardDisplayLabel(card)}</strong>
            {cap ? <CeilingStatus goal={goal} /> : priority ? <Tag color="blue">未达门槛</Tag> : !annualStatus && goal.remaining === null && <Tag>待核对</Tag>}
          </Flex>
          <Flex wrap justify="space-between" gap={4}>
            <span>{goal.annual && !goal.name.includes('年费') && '年费 · '}{goal.name}</span>
            <span className="monthly-secondary">{displayDate(endsOn)} 截止</span>
          </Flex>
          {cap ? <RewardCeiling goal={goal} current={current} compare={open && (() => open('/offers'))} />
            : <SpendProgress spend={goal} closed={!current || !!annualStatus} countGate={linked.some((item) => !!item.reward)}>
              {linked.map((item) => <MonthlyRewardEstimate key={item.offerId} benefit={item} current={current} />)}
            </SpendProgress>}
          {linked.map(item => item.review && <div key={item.offerId}>
            <RewardReview benefit={item} month={goal.startsOn.slice(0, 7)} />
          </div>)}
          {goal.lastTransactionOn && <span className="monthly-secondary">最近交易 {displayDate(goal.lastTransactionOn)}</span>}
          {otherBenefits.length > 0 && <span className="monthly-secondary">关联权益 · {otherBenefits.map((item) => item.title).join('、')}</span>}
          {annualStatus && <span className="monthly-met">年费条件 · {annualStatus}</span>}
          {current && reward && mutedClaimCards && <ClaimReminder cardId={card.id} enabled={!mutedClaimCards.includes(card.id)}
            up={reward.kind === 'up'} refresh={onRefresh} />}
          <Flex wrap justify="space-between" align="center" gap={6}>
            <span className="monthly-secondary">{goal.automatic ? '按卡片权益自动跟踪' : current && (!reminder ? (reward ? '已关闭达标提醒' : '已关闭提醒')
              : cap ? reminderText || '已关闭提醒' : annualStatus ? '无需催达标' : !goal.annual && goal.remaining === 0 ? (reward ? '无需催达标' : '本期无需提醒') : '截止前 3 天起提醒')}</span>
            <Flex wrap gap={6}>
              {open && (goal.automatic || needsTier) && <Button size="small" onClick={() => open('/cards', card.id, 'product')}>
                {needsTier ? '填写卡等级' : '编辑卡片'}
              </Button>}
              {open && !goal.automatic && <Button size="small" onClick={() => open('/cards', card.id)}>改规则</Button>}
              {open && current && <Button size="small" onClick={() => open('/bills?import=screenshot&cardId=' + card.id)}>补流水</Button>}
              {!goal.automatic && <Button size="small" onClick={() => setDetails(card)}>查看与核对</Button>}
            </Flex>
          </Flex>
        </article>;
      })}
    </div>
    {current && <div className="monthly-secondary">
      {priority > 0 && '有计划内消费时，可优先考虑未达标且临近截止的卡。'}
      账单月按当前账期统计，缺少明细时请先核对。有效消费以银行为准。
    </div>}
    {details && <CardSpendProgress cardId={details.id} cardLabel={cardDisplayLabel(details)}
      onClose={() => { setDetails(undefined); onRefresh(); }} />}
  </section>;
}
