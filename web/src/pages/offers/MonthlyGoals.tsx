import { useState } from 'react';
import { Button, Flex, Tag } from 'antd';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import { displayDate } from '../../lib/displayDate';
import { CardSpendProgress } from '../cards/CardSpendProgress';
import { SpendProgress, type Spend } from './MonthlyProgress';
import type { SavingTarget } from './MonthlySavings';

export type SpendGoal = Spend & {
  card: SavingTarget['card']; ruleId: string; name: string; annual: boolean; annualStatus: string | null;
  remaining: number | null; priority: boolean; reminder: boolean; startsOn: string; endsOn: string;
};

export function MonthlyGoals({ goals, current, onRefresh }: {
  goals: SpendGoal[]; current: boolean; onRefresh: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [details, setDetails] = useState<SpendGoal['card']>();
  const priority = new Set(goals.filter((goal) => goal.priority).map(({ card }) => card.id)).size;
  if (!goals.length) return current ? <div className="monthly-panel monthly-secondary">
    暂无本期消费目标。可在「卡片管理 → 编辑卡片 → 年费与消费跟踪」设置自然月或账单月目标。
  </div> : null;
  return <section className="monthly-panel" aria-label="消费达标">
    <Flex wrap gap={8} align="center" justify="space-between">
      <Flex wrap gap={8} align="center">
        <h3>{current ? '本期消费达标' : '当月消费达标'}</h3>
        {priority > 0 && <Tag color="blue">{priority} 张卡优先用</Tag>}
      </Flex>
      {goals.length > 3 && <Button size="small" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起' : `查看全部 ${goals.length} 项`}
      </Button>}
    </Flex>
    <div className="monthly-goals">
      {(expanded ? goals : goals.slice(0, 3)).map((goal) => {
        const { card, ruleId, priority, annualStatus, endsOn, reminder } = goal;
        return <article key={`${card.id}:${ruleId}`} className="monthly-goal" data-priority={priority}>
          <Flex wrap justify="space-between" align="center" gap={6}>
            <strong>{cardDisplayLabel(card)}</strong>
            {priority ? <Tag color="blue">优先用</Tag> : !annualStatus && goal.remaining === null && <Tag>待核对</Tag>}
          </Flex>
          <Flex wrap justify="space-between" gap={4}>
            <span>{goal.annual && !goal.name.includes('年费') && '年费 · '}{goal.name}</span>
            <span className="monthly-secondary">{displayDate(endsOn)} 截止</span>
          </Flex>
          <SpendProgress spend={goal} closed={!current || !!annualStatus} />
          {annualStatus && <span className="monthly-met">年费条件 · {annualStatus}</span>}
          <Flex wrap justify="space-between" align="center" gap={6}>
            <span className="monthly-secondary">{current && (!reminder ? '已关闭提醒'
              : !goal.annual && goal.remaining === 0 ? '本期无需提醒' : '截止前 3 天起提醒')}</span>
            <Button size="small" onClick={() => setDetails(card)}>查看与核对</Button>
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
