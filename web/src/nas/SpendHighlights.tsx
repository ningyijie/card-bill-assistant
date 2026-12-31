import { Attention } from './Attention';
import { Funding, useFunds } from './Funds';
import { SpendSummary, type Summary } from './SpendSummary';
import { CreditCardOutlined, ThunderboltOutlined, WalletOutlined, FileTextOutlined, SearchOutlined } from '../skins/icons';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button, Flex } from 'antd';
import { cardDisplayLabel } from '../lib/cardDisplay';
import { useDataChanged } from '../lib/dataChanged';
import { useResource } from '../lib/useResource';
import { formatMoney } from '../lib/money';
import type { SpendGoal } from '../pages/offers/MonthlyGoals';
import { recommendations, type LinkedReward } from './priority';
import './workspace.css';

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

type Plan = {
  date: string; total: number; pending: number; full: number; rewards: LinkedReward[]; goals: SpendGoal[];
  claims: { cardId: number; bank: string; tail: string; month: string; kind: 'up' | 'tourism' }[];
  returns: { left: number; due: number; late: number; pending: number; received: number };
};

export function SpendHighlights({ hide }: { hide: () => void }) {
  const funds=useFunds();
  const summary=useResource<Summary>('/api/returns/spending?summary=1');
  const { data, error, refresh } = useResource<Plan>('/api/offers/day-plan');
  useDataChanged(() => Promise.all([refresh(),summary.refresh()]));
  const plan = data?.returns ? data : null;
  const rows = plan ? recommendations(plan.goals, plan.rewards, plan.date).filter(item => item.priority < 5).slice(0, 2) : [];
  return <section className="dm-card nas-review today-hub" aria-label="用卡提醒">
    <div className="today-funds"><Funding state={funds} /></div>
    <div className="nas-actions">
      <Link to="/bills?import=screenshot"><FileTextOutlined aria-hidden="true" />导入账单</Link><Link to="/returns?add=plans"><CreditCardOutlined aria-hidden="true" />记消费</Link>
      <Link to="/returns?add=receipts"><WalletOutlined aria-hidden="true" />记回款</Link><Link to="/offers"><SearchOutlined aria-hidden="true" />搜优惠</Link>
      <Link to="/use?pane=advice"><ThunderboltOutlined aria-hidden="true" />智能选卡</Link>
    </div>
    <div className="today-spending">
      {!!summary.data?.trend?.length&&<SpendSummary data={summary.data} home/>}
      {summary.error&&<Link to="/spending">消费统计暂不可用，查看消费分析 ›</Link>}
    </div>

    {plan && <Flex className="nas-totals" wrap gap={16}>
      <Link to="/returns?view=open">待回款 <strong>{formatMoney(plan.returns.left / 100)}</strong></Link>
      <Link to="/returns?view=receipts">本月匹配到账 <strong>{formatMoney(plan.returns.received / 100)}</strong></Link>
      <Link to="/use?pane=savings">本月实省 <strong>{formatMoney(plan.total)}</strong></Link>
    </Flex>}
    <div className="today-inbox">
      <Flex align="center" justify="space-between">
        <strong className="dm-primary-txt">今日关注</strong>
        <Button size="small" type="text" onClick={hide} aria-label="隐藏用卡提醒">隐藏</Button>
      </Flex>
      {error && <Button onClick={refresh}>重新加载今日关注</Button>}
      {plan&&<Attention plan={plan} funds={funds.info} uncertain={summary.data?.trend?.at(-1)?.pending??0}
        total={summary.data?.trend?.at(-1)?.total}/>}
      {rows.map(({ goal, reason }) => <Link key={goal.card.id + ':' + goal.ruleId} to={'/use?cardId=' + goal.card.id}>
        <Flex align="center" justify="space-between" gap={6} wrap>
          <span>{cardDisplayLabel(goal.card)} · {goal.name}</span>
          <span>{goal.endsOn.slice(5)} 止 · {reason} ›</span>
        </Flex>
      </Link>)}
    </div>
  </section>;
}
