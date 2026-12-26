import { Link } from 'react-router';
import { Flex } from 'antd';
import { useResource } from '../lib/useResource';
import { money } from '../pages/returns/ledger';
import './spending.css';

export type MonthSummary = {
  month: string; total: number; credit: number; debit: number; refunds: number; paid: number;
  advance: number; loss: number; realized: number; pending: number; creditRows: number; debitRows: number;
};
export type Summary = { trend: MonthSummary[]; outstanding: number };
export const hasDetails = (s: MonthSummary) => !!(s.creditRows || s.debitRows || s.loss);

export function SpendSummary({ data, home }: { data: Summary; home?: boolean }) {
  const s = data.trend[data.trend.length - 1];
  const previous = data.trend[data.trend.length - 2];
  const delta = previous && hasDetails(previous) && hasDetails(s)
    && !!s.creditRows === !!previous.creditRows && !!s.debitRows === !!previous.debitRows ? s.total - previous.total : null;
  const missing = [!s.creditRows && '信用卡', !s.debitRows && '储蓄卡'].filter(Boolean).join('和');
  return <section className="sp-panel sp-summary">
    <Flex justify="space-between" align="center" wrap gap={6}>
      <strong>{home ? '本月' : s.month + ' · '}真实消费</strong>
      {home ? <Link to="/spending">消费分析 ›</Link> : <Link to="/returns">回款跟踪 ›</Link>}
    </Flex>
    <Flex align="center" gap={12} wrap>
      <strong className="sp-total">{hasDetails(s) ? money(s.total) : '暂无消费明细'}</strong>
      {delta !== null && <span className="sp-muted">{!delta ? '与上月持平' : '比上月' + (delta > 0 ? '多 ' : '少 ') + money(Math.abs(delta))}</span>}
    </Flex>
    <div className="sp-stats">
      <div>信用卡净消费<b>{s.creditRows ? money(s.credit) : '—'}</b></div>
      <div>储蓄卡净消费<b>{s.debitRows ? money(s.debit) : '—'}</b></div>
      <div>已剔除垫资<b>{money(s.advance)}</b></div>
      <div>全部待收<b>{money(data.outstanding)}</b></div>
    </div>
    {!home && <div className="sp-muted">
      消费实付 {money(s.paid)} − 垫资 {money(s.advance)} − 退款 {money(s.refunds)} ＋ 已确认损失 {money(s.loss)}。
      本月结清差额 {money(s.realized)} 单独展示。回款、转账、还款、奖励均不计消费。
    </div>}
    {(missing || !!s.pending) && <div className="sp-muted">{missing && '缺少' + missing + '明细，仅汇总已知记录。'}
      {!!s.pending && <Link to={'/spending?month=' + s.month + '&filter=pending'}>{s.pending} 笔待核对，金额可能变化 ›</Link>}
    </div>}
  </section>;
}

export function SpendingHome() {
  const { data, error } = useResource<Summary>('/api/returns/spending?summary=1');
  if (error) return <Link to="/spending">消费统计暂不可用，查看消费分析 ›</Link>;
  return data?.trend?.length ? <SpendSummary data={data} home /> : null;
}
