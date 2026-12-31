import { useState } from 'react';
import { DownOutlined, UpOutlined } from '../../skins/icons';
import { MerchantRisk } from './MerchantRisk';
import { money, paymentStats, totals, type balances, type Ledger } from './ledger';
import { returnTiming } from './returnTiming';
import './return-overview.css';

function Bar({ value, peak }: { value: number; peak: number }) {
  return <span className="ro-bar" aria-hidden="true">
    <i style={{ width: (peak ? 100 * value / peak : 0) + '%' }} />
  </span>;
}

function Gains({ rows }: { rows: ReturnType<typeof balances> }) {
  if (!rows.some(p => p.gross || p.expected !== p.amount)) return null;
  const stats = paymentStats(rows);
  const peak = Math.max(0, ...stats.months.map(([, m]) => Math.abs(m.realized)));
  return <div className="ro-gains">
    <div className="monthly-sources">
      <div><span>累计支付优惠</span><strong>{money(stats.discount)}</strong></div>
      <div><span>预计净收益</span><strong>{money(stats.estimated)}</strong></div>
      <div><span>已实现净收益</span><strong>{money(stats.realized)}</strong></div>
    </div>
    <details>
      <summary>月度净收益与消费卡优惠</summary>
      <p className="monthly-secondary">按所选消费归入消费月。预计净收益为应回减实付，收齐后计入已实现。支付优惠不重复加到净收益中。</p>
      <div className="ro-charts">
        <div><strong>消费月 · 已实现净收益</strong>
          {stats.months.map(([month, m]) => <div className="ro-stat" key={month}>
            <time>{month}</time><Bar value={Math.abs(m.realized)} peak={peak} /><b className={m.realized < 0 ? 'return-late' : ''}>{money(m.realized)}</b>
          </div>)}
        </div>
        <div><strong>消费卡 · 支付优惠</strong>
          {!stats.cards.length && <span className="monthly-secondary">暂无支付优惠</span>}
          {stats.cards.map(([name, value]) => <div className="ro-card-gain" key={name}><span>{name}</span><b>{money(value)}</b></div>)}
        </div>
      </div>
    </details>
  </div>;
}

const compactKey = 'nas.returns.compact';
export function ReturnOverview({ rows, data, showSchedule, onDue }: {
  onDue: () => void;
  rows: ReturnType<typeof balances>; data: Ledger; showSchedule: (date?: string) => void;
}) {
  const [compact, setCompact] = useState(() => {
    try { return localStorage.getItem(compactKey) === '1'; } catch { return false; }
  });
  function toggle() {
    setCompact(!compact);
    try { localStorage.setItem(compactKey, compact ? '0' : '1'); } catch { /* 本次浏览生效 */ }
  }
  const sum = totals(rows);
  const ratio = sum.expected ? 100 * sum.received / sum.expected : 0;
  const percent = !sum.expected ? '—' : sum.left && ratio > 99.9 ? '>99.9%' : ratio.toFixed(1) + '%';
  const { next, upcoming, settledCount, avgDays, avgPlannedDays } = returnTiming(rows, data.receipts, data.today);
  const soon = upcoming.slice(0, 3);
  const peak = Math.max(0, ...soon.map(day => day.amount));
  const longest = Math.max(avgDays ?? 0, avgPlannedDays ?? 0);
  const when = next && (next.days === 0 ? '今天' : next.days === 1 ? '明天' : next.days + ' 天后');

  return <section className="return-balance" data-compact={compact} aria-label="回款概览">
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
      <div className="ro-tools">
        <button type="button" onClick={onDue}>查看到期未收 ›</button>
        <button type="button" aria-expanded={!compact} onClick={toggle}>
          {compact ? <>展开分析 <DownOutlined /></> : <>收起分析 <UpOutlined /></>}
        </button>
      </div>
    </div>
    <div className="ro-details">
      <div className="monthly-sources">
        <div><span>消费总额</span><strong>{money(sum.spent)}</strong></div>
        <div><span>应回金额</span><strong>{money(sum.expected)}</strong></div>
        <div><span>已匹配回款</span><strong>{money(sum.received)}</strong></div>
      </div>
      {rows.some(p => p.closed) && <div className="monthly-secondary">已结损未到账 {money(sum.expected - sum.received - sum.left)}，已停止催收。仅未收回的实付本金计入消费。</div>}
      <MerchantRisk rows={rows} data={data} />
      <Gains rows={rows} />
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
          ) : <span className="monthly-secondary">{sum.left ? '剩余款项均已逾期' : sum.received < sum.expected ? '已结清，含结损记录' : '本范围已全部收齐'}</span>}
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
