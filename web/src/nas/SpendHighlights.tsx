import { useState } from 'react';
import { Link } from 'react-router';
import { Button, Flex } from 'antd';
import { cardDisplayLabel } from '../lib/cardDisplay';
import { useDataChanged } from '../lib/dataChanged';
import { useResource } from '../lib/useResource';
import { formatMoney } from '../lib/money';
import type { SpendGoal } from '../pages/offers/MonthlyGoals';
import { ceilingLabel } from '../pages/offers/RewardCeiling';

const storageKey = 'nas.dashboard.hideSpendHighlights';
export function useHighlightSetting() {
  const [visible, setVisible] = useState(() => {
    try { return localStorage.getItem(storageKey) !== '1'; } catch { return true; }
  });
  return [visible, (next: boolean) => {
    setVisible(next);
    try { localStorage.setItem(storageKey, next ? '0' : '1'); } catch { /* 浏览器禁用存储 */ }
  }] as const;
}

function status(goal: SpendGoal) {
  if (goal.ceiling) return ceilingLabel(goal);
  if (goal.remaining == null) return '待核对';
  return '还差 ' + (goal.byCount ? goal.remaining + ' 笔' : formatMoney(goal.remaining, goal.currency));
}

export function SpendHighlights({ hide }: { hide: () => void }) {
  const { data, refresh } = useResource<SpendGoal[]>('/api/offers/spend-highlights');
  useDataChanged(() => refresh());
  if (!Array.isArray(data) || !data.length) return null;
  return <section className="dm-card" aria-label="用卡提醒">
    <Flex align="center" justify="space-between">
      <strong className="dm-primary-txt">用卡提醒</strong>
      <Button size="small" type="text" onClick={hide} aria-label="隐藏用卡提醒">隐藏</Button>
    </Flex>
    {data.map((goal) => <Link key={goal.card.id + ':' + goal.ruleId} to={'/use?cardId=' + goal.card.id}>
      <Flex align="center" justify="space-between" gap={6} wrap style={{ paddingBlock: 6 }}>
        <span>{cardDisplayLabel(goal.card)} · {goal.name}</span>
        <span>{goal.endsOn.slice(5)} 止 · {goal.bank == null && goal.estimate != null ? '估算' : ''}{status(goal)} ›</span>
      </Flex>
    </Link>)}
  </section>;
}
