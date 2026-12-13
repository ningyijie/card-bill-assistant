import { useState } from 'react';
import { Button, Flex, InputNumber, Tag } from 'antd';
import { formatMoney } from '../../lib/money';
import type { SpendGoal } from './MonthlyGoals';

export function ceilingLabel(goal: SpendGoal) {
  if (goal.balance == null) return '待核对';
  if (goal.balance === 0) return '已到上限';
  return (goal.balance > 0 ? '剩余 ' : '已超出 ') + formatMoney(Math.abs(goal.balance), goal.currency);
}

export function RewardCeiling({ goal, current, compare }: {
  goal: SpendGoal; current: boolean; compare?: () => void;
}) {
  const [planned, setPlanned] = useState<number | null>(null);
  const { ceiling, balance, bank, estimate, stage, currency } = goal;
  if (!ceiling) return null;
  const amount = bank ?? estimate;
  const money = (value: number) => formatMoney(value, currency);
  const after = balance == null || planned == null ? null : (Math.round(balance * 100) - Math.round(planned * 100)) / 100;
  return <>
    <div className={'monthly-spend' + (stage === 'near' || stage === 'full' ? ' cap-progress' : '')}>
      <Flex gap={4} wrap justify="space-between">
        <span>{goal.basis === 'statement_month' ? '账单月' : '自然月'} · {amount == null ? '参考上限' :
          (bank != null ? '银行确认 ' : '账单估算 ') + money(amount) + ' /'} {money(goal.goal)}</span>
        <strong className={stage === 'open' ? 'monthly-bank' : 'monthly-pending'}>{ceilingLabel(goal)}</strong>
      </Flex>
      {balance != null && amount != null && <progress aria-label="奖励上限使用进度" max={goal.goal} value={Math.min(amount, goal.goal)} />}
    </div>
    {bank != null && <span className="monthly-secondary">{goal.confirmedOn ? goal.confirmedOn + ' 核对' : '历史核对记录'}
      {estimate != null && ' · 账单估算 ' + money(estimate)}</span>}
    {goal.needsReview && <span className="monthly-pending">流水与上次核对不一致，请重新确认有效金额。</span>}
    {current && balance != null && <details>
      <summary>试算下一笔消费</summary>
      <Flex vertical gap={8}>
        <InputNumber value={planned} onChange={setPlanned} min={0} max={999999999.99} precision={2}
          aria-label="下一笔计划消费" placeholder="输入计划金额，不记账" suffix={currency} style={{ width: '100%' }} />
        <span role="status">{after == null || planned == null ? '假设这笔消费全部符合条件。'
          : balance <= 0 ? '本项奖励已到参考上限，可比较其他卡。'
            : after === 0 ? '这笔刚好到参考上限。'
              : after < 0 ? '本笔有 ' + money(-after) + ' 超过参考上限，可比较其他卡。'
                : '本笔后预计剩余 ' + money(after)}</span>
        {compare && <Button size="small" onClick={compare}>比较商户优惠</Button>}
      </Flex>
    </details>}
    <div className="monthly-secondary">仅限本项奖励，计入金额以银行为准。</div>
  </>;
}

export function CeilingStatus({ goal }: { goal: SpendGoal }) {
  if (!goal.stage) return <Tag>待核对</Tag>;
  return goal.stage === 'open' ? <Tag color="blue">奖励上限</Tag> :
    <Tag color="gold">{goal.stage === 'full' ? '已到上限' : '快封顶'}</Tag>;
}
