import { useState, type ReactNode } from 'react';
import dayjs from 'dayjs';
import { RightOutlined } from '../../skins/icons';
import { money } from './ledger';
import type { SpendingDay } from './dailySpending';
import './daily-spending.css';

type TitleGroup = SpendingDay['titles'][number];
type RenderPlan = (row: TitleGroup['rows'][number]) => ReactNode;

function Amounts({ sum }: { sum: SpendingDay['sum'] }) {
  return <>
    <strong className="rd-spent"><span>消费 </span>{money(sum.spent)}</strong>
    <span className="rd-recovery">
      <span className={sum.expected === sum.spent ? 'rd-same' : undefined}><span>应回 </span>{money(sum.expected)}</span>
      <span className={sum.received && sum.left ? undefined : 'rd-inactive'}><span>已回 </span>{money(sum.received)}</span>
      <span className={sum.overdue ? 'return-late' : !sum.left ? 'rd-paid' : undefined}>
        {sum.left ? <><span>待收 </span>{money(sum.left)}</> : '已收齐'}
      </span>
    </span>
    <RightOutlined className="rd-arrow" aria-hidden="true" />
  </>;
}

function TitleSpending({ group, renderPlan }: { group: TitleGroup; renderPlan: RenderPlan }) {
  const [open, setOpen] = useState(false);
  const { title, rows, sum } = group;
  const late = rows.filter(p => p.overdue).length;
  const due = rows.filter(p => p.dueToday).length;
  return <div className="rd-title">
    <button type="button" className="rd-row rd-title-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="rd-name">
        <span>{title}</span>
        {!!late && <span className="rd-status return-late">{rows.length === 1 ? rows[0].status : late + ' 笔逾期'}</span>}
        {!!due && <span className="rd-status rd-due">{rows.length === 1 ? '今日到期' : due + ' 笔今日到期'}</span>}
      </span>
      <span className="rd-count">{rows.length} 笔</span>
      <Amounts sum={sum} />
    </button>
    {open && <div className="rd-orders">{rows.map(renderPlan)}</div>}
  </div>;
}

export function DailySpending({ days, today, collapsed, toggle, renderPlan }: {
  days: SpendingDay[]; today: string; collapsed: string[]; toggle: (date: string) => void; renderPlan: RenderPlan;
}) {
  return <div className="return-daily">
    <div className="rd-row rd-head" aria-hidden="true">
      <span>消费日 / 交易标题</span><span>笔数</span><span>消费金额</span>
      <span>应回金额</span><span>已回金额</span><span>待收余额</span>
    </div>
    {days.map(({ date, count, sum, titles }) => {
      const open = !collapsed.includes(date);
      const day = dayjs(date);
      const label = day.format(date.slice(0, 4) === today.slice(0, 4) ? 'M月D日' : 'YYYY年M月D日');
      return <section className="rd-day" key={date} aria-label={date + ' 消费汇总'}>
        <button type="button" className="rd-row rd-day-toggle" aria-expanded={open} onClick={() => toggle(date)}>
          <span className="rd-date">
            <time dateTime={date}>{label} <span>{date === today ? '今天' : '周' + '日一二三四五六'[day.day()]}</span></time>
            <span className="rd-count">{count} 笔</span>
          </span>
          <Amounts sum={sum} />
        </button>
        {open && titles.map(group => <TitleSpending key={group.key} group={group} renderPlan={renderPlan} />)}
      </section>;
    })}
  </div>;
}
