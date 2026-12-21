import { Button, Empty, Flex, Tag } from 'antd';
import { cardDisplayLabel } from '../lib/cardDisplay';

import type { Benefit } from '../pages/offers/MonthlyProgress';
import type { SpendGoal } from '../pages/offers/MonthlyGoals';
import type { PointGroup } from '../pages/offers/ChannelPoints';

import { recommendations } from './priority';
import './workspace.css';

export function Advice({ goals, benefits, points, today, open }: {
  goals: SpendGoal[]; benefits: Benefit[]; points: PointGroup[]; today: string; open: (path: string) => void;
}) {
  const rows = recommendations(goals, benefits, today);
  const limits = points.flatMap(group => group.channels.filter(c => c.stage === 'full' || c.stage === 'near')
    .map(c => ({ group, c })));
  return <div className="nas-review">
    <Flex gap={8} wrap align="center" justify="space-between">
      <strong>今天刷哪张卡？</strong>
      <Button onClick={() => open('/offers')}>按商户搜优惠</Button>
    </Flex>
    <div className="monthly-secondary">按已有消费计划选择。年费、权益门槛和奖励空间依次排序，同级优先临近截止的目标。账单估算以银行核定为准。</div>
    {limits.map(({ group, c }) => <div className="nas-line" key={group.cards[0].id + c.channel}>
      <div><Tag color={c.stage === 'full' ? 'red' : 'orange'}>{c.channel}</Tag>{group.bank} · 尾号 {group.cards.map(c => c.displayLast4).join('、')}
        <div>{c.stage === 'full' ? '积分预计封顶，建议换银行或渠道' : '预计还可累计 ' + c.remaining + ' 分'}</div></div>
      <Button size="small" onClick={() => open('/use?focus=points&cardId=' + group.cards[0].id)}>查积分</Button>
    </div>)}
    {!rows.length && <Empty description="暂无可排序的消费目标"><Button onClick={() => open('/cards')}>设置目标</Button></Empty>}
    {[['优先考虑', 0, 3], ['需要核对', 4, 4], ['无需追赶', 5, 5]].map(([title, min, max]) => {
      const group = rows.filter(r => r.priority >= Number(min) && r.priority <= Number(max));
      if (!group.length) return null;
      const content = group.map(({ goal, reason }) => <div key={goal.card.id + ':' + goal.ruleId} className="nas-line">
        <div><strong>{cardDisplayLabel(goal.card)}</strong>
          <div className="monthly-secondary">{goal.name} · {goal.endsOn.slice(5)} 截止</div>
          <div>{reason}</div>
        </div>
        <Button size="small" onClick={() => open('/use?pane=progress&cardId=' + goal.card.id)}>进度</Button>
      </div>);
      return <section className="monthly-panel" key={title}>{min === 5 ?
        <details><summary>{title} · {group.length} 项</summary>{content}</details> : <><h3>{title}</h3>{content}</>}</section>;
    })}
  </div>;
}
