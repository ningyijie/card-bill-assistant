import { useState } from 'react';
import { Alert, Button, Flex, Modal, Spin } from 'antd';
import { Link } from 'react-router';
import { useResource } from '../lib/useResource';
import { formatMoney } from '../lib/money';
import type { Summary } from '../pages/offers/MonthlyBenefits';
import { recommendations } from './priority';

const shanghai = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });

export function CardOverview({ id, label }: { id: number; label: string }) {
  const [open, setOpen] = useState(false);
  const today = shanghai.format(new Date());
  const { data, loading, error, refresh } = useResource<Summary>(open ? '/api/offers/monthly-benefits?month=' + today.slice(0, 7) : null);
  const savings = data?.cardSavings.filter(r => r.cardId === id) ?? [];
  const goals = recommendations(data?.spendGoals?.filter(g => g.card.id === id) ?? [], data?.rows ?? [], today);
  const points = data?.pointGroups?.find(group => group.cards.some(c => c.id === id));
  return <>
    <Button type="link" size="small" onClick={() => setOpen(true)}>用卡概览</Button>
    {open && <Modal open title={label} footer={null} onCancel={() => setOpen(false)}>
      {loading && <Spin />}
      {error && <Alert title={error} action={<Button onClick={refresh}>重试</Button>} />}
      {data && <div className="nas-review">
        <strong>本月实省 {savings.map(r => formatMoney(r.total, r.currency)).join(' · ') || '暂无记录'}</strong>
        {goals.map(({ goal, reason }) => <div key={goal.ruleId}>{goal.name} · {reason}</div>)}
        {!goals.length && <div>暂无本期目标</div>}
        {points && <div>{points.bank} · {points.cards.length} 张卡参与积分统计
          {points.channels.map(c => <div key={c.channel}>{c.channel} · {c.stage === 'full' ? '预计封顶' :
            c.remaining == null ? '待核对' : '预计剩余 ' + c.remaining + ' 分'}</div>)}</div>}
      </div>}
      <Flex wrap gap={14} style={{ marginTop: 16 }}>
        <Link to={'/use?pane=savings&cardId=' + id}>实省明细</Link>
        <Link to={'/cards?tab=points&cardId=' + id} onClick={() => setOpen(false)}>积分规则</Link>
        <Link to={'/transactions?cardId=' + id}>交易明细</Link>
        <Link to={'/bills?cardId=' + id}>查看账单</Link>
      </Flex>
    </Modal>}
  </>;
}
