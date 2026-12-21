import { useState } from 'react';
import { Alert, Button, Flex, Spin } from 'antd';
import { useResource } from '../lib/useResource';
import { formatMoney } from '../lib/money';
import type { CardSaving } from '../pages/offers/MonthlySavings';

type Statement = { month: string; cardSavings: CardSaving[]; fees: { cardId: number; amount: number }[] };
const money = (n: number) => formatMoney(n / 100, 'CNY');
export function incomeReport(months: Statement[], cardId?: number) {
  const banks = new Map<string, number>();
  let cost = 0;
  let total = 0;
  const trend = months.map(({ month, cardSavings, fees }) => {
    for (const fee of fees) if (!cardId || fee.cardId === cardId) cost += Math.round(fee.amount * 100);
    let saved = 0;
    for (const row of cardSavings) {
      if (row.currency !== 'CNY' || (cardId && cardId !== row.cardId)) continue;
      const value = Math.round(row.total * 100);
      banks.set(row.bankName, (banks.get(row.bankName) ?? 0) + value);
      saved += value;
    }
    total += saved;
    return { month, saved };
  });
  return { cost, total, trend, ranking: [...banks].sort((a,b) => b[1] - a[1]) };
}

export function Earnings({ month, cardId, changeMonth, rows }: {
  month: string; cardId?: number; changeMonth: (month: string) => void; rows: CardSaving[];
}) {
  const year = month.slice(0, 4);
  const [expanded, setExpanded] = useState(false);
  const { data, error, loading, refresh } = useResource<Statement[]>(expanded ? '/api/offers/earnings?year=' + year : null);
  const report = incomeReport(Array.isArray(data) ? data : [], cardId);
  const max = Math.max(1, ...report.trend.map(r => Math.abs(r.saved)));
  return <section className="monthly-panel nas-review">
    <Flex justify="space-between" align="center" wrap gap={8}>
      <strong>收益统计 · {month}</strong>
      <Button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起年度统计' : year + ' 年趋势与净收益'}</Button>
    </Flex>
    {expanded && loading && <Spin />}
    {expanded && error && <Alert title={error} action={<Button onClick={refresh}>重试</Button>} />}
    {expanded && data && <>
      <Flex wrap gap={16}><span>年度实省 {money(report.total)}</span><span>年费净支出 {money(report.cost)}</span>
        <strong>净收益 {money(report.total - report.cost)}</strong></Flex>
      <div className="nas-chart">{report.trend.map(({ month: key, saved }) =>
        <button key={key} onClick={() => changeMonth(key)} aria-pressed={key === month}>
          <span>{key.slice(5)}月</span><progress max={max} value={Math.max(0,saved)} /><span>{money(saved)}</span>
        </button>)}</div>
      <Flex wrap gap={16}>{report.ranking.map(([bank, value], i) => <span key={bank}>{i + 1}. {bank} {money(value)}</span>)}</Flex>
      <div className="monthly-secondary">仅统计人民币。年费按扣费月归属，扣除已匹配退款，手动确认已退的按全退计算。点击月份查看明细。</div>
    </>}
    {!expanded && rows.some(r => r.pending > 0) && <span>待核对的优惠未计入实省</span>}
  </section>;
}
