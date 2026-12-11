import { useState } from 'react';
import { Alert, Button, Card, Collapse, Empty, Flex, Select, Spin, Table, Tag, Typography } from 'antd';
import type { TransactionMonthAmounts, TransactionMonthOverview } from '../api/types';
import { cardDisplayLabel } from '../lib/cardDisplay';
import { useDataChanged } from '../lib/dataChanged';
import { formatMoney } from '../lib/money';
import { useResource } from '../lib/useResource';

type MonthCard = TransactionMonthOverview['cards'][number];
const metrics = [
  { key: 'spending', label: '消费支出' }, { key: 'refunds', label: '消费退款' },
  { key: 'cashback', label: '返现' }, { key: 'cardCredit', label: '刷卡金' }, { key: 'net', label: '净消费' },
] as const;
type RankMetric = 'spending' | 'net' | 'cashback' | 'cardCredit' | 'purchaseCount';

function CurrencySummary({ summary }: { summary: TransactionMonthAmounts }) {
  return <Flex gap={8} wrap align="center">
    <Tag>{summary.currency}</Tag>
    {metrics.map(({ key, label }) => <Typography.Text key={key} strong={key === 'net'}>
      {label} {formatMoney(summary[key], summary.currency)}
    </Typography.Text>)}
    <Typography.Text type="secondary">消费 {summary.purchaseCount} 笔</Typography.Text>
  </Flex>;
}

function CardRows({ rows, showRank, onSelect }: { rows: MonthCard[]; showRank: boolean; onSelect: (cardId: number) => void }) {
  return <Table<MonthCard> rowKey="key" dataSource={rows} pagination={false} size="small" scroll={{ x: 760 }}
    columns={[
      ...(showRank ? [{ title: '排名', width: 60, render: (_: unknown, _row: MonthCard, index: number) => index + 1 }] : []),
      { title: '卡片', width: 195, render: (_, row) => row.cardId == null ? cardDisplayLabel(row)
        : <Button type="link" size="small" onClick={() => onSelect(row.cardId!)}>{cardDisplayLabel(row)}</Button> },
      { title: '笔数', width: 74, dataIndex: 'purchaseCount', align: 'right' },
      ...metrics.map(({ key, label }) => ({ title: label, key, width: 108, align: 'right' as const,
        render: (_: unknown, row: MonthCard) => formatMoney(row[key], row.currency) })),
    ]} />;
}

export function CardUsageSummary({ month, ranking, onSelect }: { month: string; ranking: boolean; onSelect: (id: number) => void }) {
  const url = `/api/transactions/monthly-overview?month=${encodeURIComponent(month)}`;
  const { data, loading, error, refresh } = useResource<TransactionMonthOverview>(url);
  const [currencyFilter, setCurrency] = useState<string>();
  const [rankMetric, setRankMetric] = useState<RankMetric>('spending');
  useDataChanged(refresh);
  if (error) return <Alert type="error" title={error} action={<Button size="small" onClick={() => void refresh()}>重试</Button>} />;
  if (loading && !data) return <Spin />;
  if (!data?.currencies.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选月份暂无交易明细" />;

  const currencies = data.currencies.map(({ currency }) => currency).sort();
  const currency = currencyFilter && currencies.includes(currencyFilter) ? currencyFilter
    : currencies.includes('CNY') ? 'CNY' : currencies[0];
  const rows = ranking ? data.cards.filter((row) => row.currency === currency && (row.purchaseCount > 0 || row[rankMetric] !== 0))
    .sort((left, right) => right[rankMetric] - left[rankMetric] || left.key.localeCompare(right.key))
    : [...data.cards].sort((left, right) => left.currency.localeCompare(right.currency) || right.spending - left.spending || left.key.localeCompare(right.key));

  return <Flex vertical gap={10}>
    <Card size="small" title="月度汇总">
      <Flex vertical gap={8}>
        {data.currencies.map((summary) => <CurrencySummary key={summary.currency} summary={summary} />)}
        <Typography.Text type="secondary">净消费为消费支出扣除消费退款、返现和刷卡金后的金额。</Typography.Text>
      </Flex>
    </Card>
    {ranking ? <Card size="small" title="按卡片排行" extra={<Flex wrap gap={6}>
      <Select size="small" aria-label="排行币种" value={currency} options={currencies.map((code) => ({ value: code, label: code }))}
        onChange={setCurrency} />
      <Select<RankMetric> size="small" aria-label="排行指标" value={rankMetric} onChange={setRankMetric} options={[
        { value: 'spending', label: '消费金额' }, { value: 'net', label: '净消费' }, { value: 'purchaseCount', label: '消费笔数' },
        { value: 'cashback', label: '返现金额' }, { value: 'cardCredit', label: '刷卡金金额' },
      ]} />
    </Flex>}><CardRows rows={rows} showRank onSelect={onSelect} /></Card>
      : <Collapse size="small" items={[{ key: 'cards', label: '卡片汇总', children: <CardRows rows={rows} showRank={false} onSelect={onSelect} /> }]} />}
  </Flex>;
}
