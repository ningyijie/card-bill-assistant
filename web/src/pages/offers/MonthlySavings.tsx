import { useState } from 'react';
import { Button, Empty, Flex, Modal, Tag, Typography } from 'antd';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import { displayDate, displayPeriod } from '../../lib/displayDate';
import { formatMoney } from '../../lib/money';
import { CreditCardOutlined, DownOutlined, RightOutlined, UpOutlined, WalletOutlined } from '../../skins/icons';
import type { OfferCard } from './types';

type DisplayCard = Pick<OfferCard, 'id' | 'bankName' | 'nickname' | 'displayLast4'>;
export type SavingTarget = { offerId: number; cardId: number; offer: { title: string }; card: DisplayCard };
export type Saving = SavingTarget & { amount: number; billRewardKeys: string[] | null; countedAmount: number;
  matchedAmount: number; pendingAmount: number };
export type BillReward = { key: string; cardKey: string; cardId: number | null; date: string; description: string;
  amount: number; currency: string; kind: 'cashback' | 'card_credit' };
export type CardSaving = { key: string; cardId: number | null; bankName: string; cardLast4: string | null; nickname: string | null;
  discount?: number; payments?: { id: number; date: string; label: string; amount: number; status: 'counted' | 'covered' | 'excluded' | 'review' }[];
  currency: string; total: number; cashback: number; cardCredit: number; manual: number; pending: number };
const sources = [
  { key: 'cashback', label: '返现' },
  { key: 'cardCredit', label: '刷卡金' },
  { key: 'manual', label: '手动补充' },
  { key: 'discount', label: '支付优惠' },
] as const;

const yuan = (amount: number) => formatMoney(amount, 'CNY');

export function SavingsOverview({ rows, month }: { rows: CardSaving[]; month: string }) {
  const totals = new Map<string, { total: number; cashback: number; cardCredit: number; manual: number; discount: number }>();
  for (const row of rows) {
    const amounts = totals.get(row.currency) ?? { total: 0, cashback: 0, cardCredit: 0, manual: 0, discount: 0 };
    amounts.total += Math.round(row.total * 100);
    for (const { key } of sources) amounts[key] += Math.round((row[key] ?? 0) * 100);
    totals.set(row.currency, amounts);
  }
  const currencies = [...totals.keys()].sort((a, b) => Number(b === 'CNY') - Number(a === 'CNY'));
  return <section className="monthly-totals" aria-label="月度实省汇总">
    {currencies.map((currency) => {
      const amounts = totals.get(currency)!;
      const canShowShares = amounts.total > 0 && sources.every(({ key }) => amounts[key] >= 0);
      return <div className="monthly-balance" key={currency}>
        <div className="monthly-total">
          <span><WalletOutlined /> {displayPeriod(month)}实省合计</span>
          <strong>{formatMoney(amounts.total / 100, currency)}</strong>
        </div>
        <div className="monthly-breakdown">
          <div className="monthly-sources monthly-four">
            {sources.map(({ key, label }) => <div key={key}>
              <span><i className={`monthly-${key}`} />{label}</span>
              <strong>{formatMoney(amounts[key] / 100, currency)}</strong>
            </div>)}
          </div>
          {canShowShares && <div className="monthly-shares" aria-hidden="true">
            {sources.map(({ key }) => amounts[key] > 0 && <i key={key} className={`monthly-${key}`} style={{ flex: amounts[key] }} />)}
          </div>}
        </div>
      </div>;
    })}
  </section>;
}

export function SavingBreakdown({ row }: { row: Saving }) {
  return <Flex wrap align="center" gap={4}>
    {row.matchedAmount > 0 && <Tag color="green">账单已含 {yuan(row.matchedAmount)}</Tag>}
    {row.pendingAmount > 0 && <Tag color="gold">待核对 {yuan(row.pendingAmount)}</Tag>}
    {row.countedAmount > 0 && <span className="monthly-secondary">手动补计 {yuan(row.countedAmount)}</span>}
  </Flex>;
}

function SavingLine({ row, edit, showCard }: { row: Saving; edit: (row: Saving) => void; showCard?: boolean }) {
  return <div className="monthly-line">
    <div>
      <strong>{row.offer.title} · {yuan(row.amount)}</strong>
      {showCard && <div className="monthly-secondary">{cardDisplayLabel(row.card)}</div>}
      <SavingBreakdown row={row} />
    </div>
    <Button size="small" onClick={() => edit(row)}>{row.pendingAmount > 0 ? '核对入账' : '编辑实省'}</Button>
  </div>;
}

function SavingsDetails({ month, row, entries, savings, edit, close }: {
  month: string; row: CardSaving; entries: BillReward[]; savings: Saving[]; edit: (row: Saving) => void; close: () => void;
}) {
  return <Modal open title={cardDisplayLabel(row)} footer={null} onCancel={close} className="monthly-details">
    <div className="monthly-line"><strong>{displayPeriod(month)}实省合计</strong><strong>{formatMoney(row.total, row.currency)}</strong></div>
    <div className="monthly-sources monthly-four">
      {sources.map(({ key, label }) => <div key={key}>
        <span>{label}</span><strong>{formatMoney(row[key] ?? 0, row.currency)}</strong>
      </div>)}
    </div>
    {!!entries.length && <section>
      <h4>账单优惠明细</h4>
      {entries.map((entry) => <div key={entry.key} className="monthly-line">
        <div>
          <div>{entry.description}</div>
          <div className="monthly-secondary">{displayDate(entry.date)} · {entry.kind === 'cashback' ? '返现' : '刷卡金'}</div>
        </div>
        <Typography.Text type={entry.amount < 0 ? 'danger' : 'success'} strong>
          {formatMoney(entry.amount, row.currency)}
        </Typography.Text>
      </div>)}
    </section>}
    {!!savings.length && <section>
      <h4>手动优惠记录</h4>
      {savings.map((saving) => <SavingLine key={saving.offerId} row={saving} edit={edit} />)}
    </section>}
    {!!row.payments?.length && <section>
      <h4>回款消费中的支付优惠</h4>
      {row.payments.map(p => <div key={p.id} className="monthly-line">
        <div>{displayDate(p.date)} · {p.label} {yuan(p.amount)}
          <div className="monthly-secondary">{{ counted: '已计入', covered: '账单或手动记录已含', excluded: '已排除',
            review: '疑似重复，暂未计入。请编辑消费核对' }[p.status]}</div>
        </div>
        <a href={'/returns?plan=' + p.id}>查看消费</a>
      </div>)}
    </section>}
    {!entries.length && !savings.length && !row.payments?.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当月暂无实省记录" />}
  </Modal>;
}

export function MonthlySavings({ month, rows, savings, entries, edit }: {
  month: string; rows: CardSaving[]; savings: Saving[]; entries: BillReward[]; edit: (row: Saving) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [detailKey, setDetailKey] = useState<string>();
  const detail = rows.find((row) => row.key === detailKey);
  const pending = savings.filter((saving) => saving.pendingAmount > 0);
  const pendingPayments = rows.flatMap(row => (row.payments ?? []).filter(p => p.status === 'review').map(p => ({ row, p })));
  const reviewCount = pending.length + pendingPayments.length;
  const counted = savings.filter((saving) => !saving.pendingAmount);
  const shown = expanded ? rows : rows.slice(0, 6);
  return <div className="monthly-savings">
    {!!reviewCount && <section className="monthly-panel monthly-review">
      <h3>待核对 · {reviewCount} 条</h3>
      <div className="monthly-secondary">以下待核对金额暂未计入实省。</div>
      {pendingPayments.map(({ row, p }) => <div className="monthly-line" key={p.id}>
        <div><strong>{p.label} · {yuan(p.amount)}</strong>
          <div className="monthly-secondary">{cardDisplayLabel(row)} · {displayDate(p.date)} · 疑似重复</div>
        </div>
        <Button size="small" onClick={() => setDetailKey(row.key)}>核对明细</Button>
      </div>)}
      {pending.map((saving) => <SavingLine key={`${saving.cardId}:${saving.offerId}`} row={saving} edit={edit} showCard />)}
    </section>}
    <section className="monthly-panel">
      <h3>每卡实省</h3>
      {!rows.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无卡片实省数据" /> :
        <table className="monthly-cards" aria-label="每卡实省">
          <thead><tr>
            <th>卡片</th>
            {sources.map(({ key, label }) => <th className="monthly-part" key={key}>{label}</th>)}
            <th>实省合计</th>
          </tr></thead>
          <tbody>{shown.map((row) => <tr key={row.key}>
            <td>
              <button type="button" className="monthly-card-name" onClick={() => setDetailKey(row.key)}
                aria-label={`查看${cardDisplayLabel(row)}${row.currency}实省明细`}>
                <CreditCardOutlined />
                <span>{row.bankName}（{row.cardLast4 || '----'}）{row.nickname && <small>{row.nickname}</small>}</span>
              </button>
            </td>
            {sources.map(({ key }) => <td className="monthly-part" key={key}>
              {row[key] ? formatMoney(row[key], row.currency) : '—'}
            </td>)}
            <td>
              <span className="monthly-card-amount"><strong>{formatMoney(row.total, row.currency)}</strong><RightOutlined /></span>
              {row.pending > 0 && <div className="monthly-pending">待核对 {yuan(row.pending)}</div>}
            </td>
          </tr>)}</tbody>
        </table>}
      {rows.length > 6 && <Button type="link" block onClick={() => setExpanded(!expanded)}
        icon={expanded ? <UpOutlined /> : <DownOutlined />}>{expanded ? '收起' : `展开其余 ${rows.length - shown.length} 行`}</Button>}
    </section>
    {!!counted.length && <details className="monthly-panel monthly-records">
      <summary>手动优惠记录 · {counted.length} 条</summary>
      {counted.map((item) => <SavingLine key={`${item.cardId}:${item.offerId}`} row={item} edit={edit} showCard />)}
    </details>}
    {detail && <SavingsDetails month={month} row={detail}
      entries={entries.filter((entry) => entry.cardKey === detail.key && entry.date.startsWith(month))}
      savings={detail.currency === 'CNY' ? savings.filter((item) => item.cardId === detail.cardId) : []}
      edit={(item) => { setDetailKey(undefined); edit(item); }} close={() => setDetailKey(undefined)} />}
  </div>;
}
