import { money, totals, type balances, type Ledger } from './ledger';
import { returnTiming } from './returnTiming';
import './return-overview.css';

function Bar({ value, peak }: { value: number; peak: number }) {
  return <span className="ro-bar" aria-hidden="true">
    <i style={{ width: (peak ? 100 * value / peak : 0) + '%' }} />
  </span>;
}

export function ReturnOverview({ rows, data, showSchedule }: {
  rows: ReturnType<typeof balances>; data: Ledger; showSchedule: (date?: string) => void;
}) {
  const sum = totals(rows);
  const ratio = sum.expected ? 100 * sum.received / sum.expected : 0;
  const percent = !sum.expected ? '—' : sum.left && ratio > 99.9 ? '>99.9%' : ratio.toFixed(1) + '%';
  const { next, upcoming, settledCount, avgDays, avgPlannedDays } = returnTiming(rows, data.receipts, data.today);
  const soon = upcoming.slice(0, 3);
  const peak = Math.max(0, ...soon.map(day => day.amount));
  const longest = Math.max(avgDays ?? 0, avgPlannedDays ?? 0);
  const when = next && (next.days === 0 ? '今天' : next.days === 1 ? '明天' : next.days + ' 天后');

  return <section className="return-balance" aria-label="回款概览">
    <div className="ro-balance">
      <div>
        <span>待收余额 · {rows.filter(p => p.left).length} 笔</span>
        <strong>{money(sum.left)}</strong>
      </div>
      <div className="ro-ring" role="img" aria-label={'回款进度 ' + (sum.expected ? percent : '暂无数据')}>
        <svg viewBox="0 0 80 80" aria-hidden="true">
          <circle cx="40" cy="40" r="36" stroke="currentColor" opacity=".18" />
          <circle cx="40" cy="40" r="36" pathLength="100" stroke="#6ce2c0" strokeDasharray={ratio + ' 100'} />
        </svg>
        <b>{percent}</b>
        <span>已回</span>
      </div>
      <div className="ro-outstanding">
        <div>今日待收<b>{money(sum.due)}</b></div>
        <div>逾期未收<b className={sum.overdue ? 'ro-late' : undefined}>{money(sum.overdue)}</b></div>
      </div>
    </div>
    <div className="ro-details">
      <div className="monthly-sources">
        <div><span>消费总额</span><strong>{money(sum.spent)}</strong></div>
        <div><span>应回金额</span><strong>{money(sum.expected)}</strong></div>
        <div><span>已匹配回款</span><strong>{money(sum.received)}</strong></div>
      </div>
      {!!rows.length && <div className="ro-charts">
        <div className="ro-forecast">
          <div className="ro-heading">
            <strong>预计到账</strong>
            {next && <span>下次 · {when}</span>}
            <button type="button" onClick={() => showSchedule()}>按卡查看 ›</button>
          </div>
          {soon.length ? soon.map(day =>
            <button type="button" className="ro-stat" key={day.date} onClick={() => showSchedule(day.date)}
              aria-label={day.date + ' 预计到账 ' + money(day.amount) + '，查看 ' + day.count + ' 笔待收'}>
              <time dateTime={day.date}>{day.date.slice(5).replace('-', '/')}</time>
              <Bar value={day.amount} peak={peak} />
              <b>{money(day.amount)}</b>
            </button>
          ) : <span className="monthly-secondary">{sum.left ? '剩余款项均已逾期' : '本范围已全部收齐'}</span>}
        </div>
        <div className="ro-duration">
          <div className="ro-heading"><strong>平均回款用时</strong><span>已收齐 {settledCount} 笔</span></div>
          <div className="ro-stat">
            <span>预计</span><Bar value={avgPlannedDays ?? 0} peak={longest} /><b>{avgPlannedDays} 天</b>
          </div>
          <div className="ro-stat">
            <span>实际</span><Bar value={avgDays ?? 0} peak={longest} /><b>{avgDays === null ? '暂无收齐记录' : avgDays + ' 天'}</b>
          </div>
          <span className="monthly-secondary">预计按全部 {rows.length} 笔计算，实际从消费算到收齐。</span>
        </div>
      </div>}
    </div>
  </section>;
}
