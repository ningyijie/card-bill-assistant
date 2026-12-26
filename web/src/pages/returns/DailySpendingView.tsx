import { useState, type ReactNode } from 'react';
import dayjs from 'dayjs';
import { RightOutlined } from '../../skins/icons';
import { dayOffset, money } from './ledger';
import type { SpendingDay } from './dailySpending';
import type { ReceiptBatch } from './receiptBatch';
import './daily-spending.css';

type TitleGroup = SpendingDay['titles'][number];
type View = {
  byDue: boolean;
  renderPlan: (row: TitleGroup['rows'][number]) => ReactNode;
  register: (batch: ReceiptBatch) => void;
};

function Amounts({ sum, byDue }: { sum: SpendingDay['sum']; byDue: boolean }) {
  return <>
    <strong className="rd-spent"><span>{byDue ? '应回 ' : '消费 '}</span>{money(byDue ? sum.expected : sum.spent)}</strong>
    <span className="rd-recovery">
      {!byDue && <span className={sum.expected === sum.spent ? 'rd-same' : undefined}><span>应回 </span>{money(sum.expected)}</span>}
      <span className={sum.received && sum.left ? undefined : 'rd-inactive'}><span>已回 </span>{money(sum.received)}</span>
      <span className={sum.overdue ? 'return-late' : !sum.left ? 'rd-paid' : undefined}>
        {sum.left ? <><span>待收 </span>{money(sum.left)}</> : sum.received < sum.expected ? '含结损' : '已收齐'}
      </span>
    </span>
    <RightOutlined className="rd-arrow" aria-hidden="true" />
  </>;
}

function TitleSpending({ group, date, byDue, renderPlan, register }: View & { group: TitleGroup; date: string }) {
  const [open, setOpen] = useState(false);
  const { title, rows, sum } = group;
  const late = rows.filter(p => p.overdue).length;
  const due = rows.filter(p => p.dueToday).length;
  return <div className="rd-title">
    <div className="rd-line">
      <button type="button" className="rd-row rd-title-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="rd-name">
          <span>{title}</span>
          {!byDue && !!late && <span className="rd-status return-late">{rows.length === 1 ? rows[0].status : late + ' 笔逾期'}</span>}
          {!byDue && !!due && <span className="rd-status rd-due">{rows.length === 1 ? '今日到期' : due + ' 笔今日到期'}</span>}
        </span>
        <span className="rd-count">{rows.length} 笔</span>
        <Amounts sum={sum} byDue={byDue} />
      </button>
      {!!sum.left && <button type="button" className="rd-register" onClick={() => register({ label: date + ' · ' + title, rows })}>
        {byDue ? '按卡登记' : '批量登记'}
      </button>}
    </div>
    {open && <div className="rd-orders">{rows.map(renderPlan)}</div>}
  </div>;
}

export function DailySpending({ days, today, collapsed, toggle, ...view }: View & {
  days: SpendingDay[]; today: string; collapsed: string[]; toggle: (date: string) => void;
}) {
  const { byDue, register } = view;
  return <div className={'return-daily' + (byDue ? ' rd-schedule' : '')}>
    <div className="rd-line rd-head" aria-hidden="true">
      <div className="rd-row">
        <span>{byDue ? '预计回款日 / 收款卡' : '消费日 / 交易标题'}</span><span>笔数</span>{!byDue && <span>消费金额</span>}
        <span>应回金额</span><span>已回金额</span><span>待收余额</span>
      </div>
      <span>登记到账</span>
    </div>
    {days.map(({ date, count, sum, titles }) => {
      const open = !collapsed.includes(date);
      const day = dayjs(date);
      const label = day.format(date.slice(0, 4) === today.slice(0, 4) ? 'M月D日' : 'YYYY年M月D日');
      const offset = dayOffset(date, today);
      const timing = offset === 0 ? '今天' : byDue && sum.left
        ? offset < 0 ? '逾期 ' + -offset + ' 天' : offset + ' 天后'
        : '周' + '日一二三四五六'[day.day()];
      return <section className="rd-day" key={date} aria-label={date + (byDue ? ' 预计回款汇总' : ' 消费汇总')}>
        <div className="rd-line rd-day-line">
          <button type="button" className="rd-row rd-day-toggle" data-due={byDue ? date : undefined}
            aria-expanded={open} onClick={() => toggle(date)}>
            <span className="rd-date">
              <time dateTime={date}>{label} <span className={byDue && sum.overdue ? 'return-late' : undefined}>{timing}</span></time>
              <span className="rd-count">{count} 笔</span>
            </span>
            <Amounts sum={sum} byDue={byDue} />
          </button>
          {!!sum.left && <button type="button" className="rd-register" onClick={() => register({
            label: date + (byDue ? ' 预计回款' : ' 全部消费'), rows: titles.flatMap(group => group.rows),
          })}>整日登记</button>}
        </div>
        {open && titles.map(group => <TitleSpending key={group.key} group={group} date={date} {...view} />)}
      </section>;
    })}
  </div>;
}
