import { useState } from 'react';
import { Alert, App, Checkbox, Input, Modal } from 'antd';
import { api } from '../../api/client';
import { money } from './ledger';
import { receiptPreview, type ReceiptBatch } from './receiptBatch';
import './batch-receipt.css';

export function BatchReceipt({ batch, today, onClose, onSaved }: {
  batch: ReceiptBatch; today: string; onClose: () => void; onSaved: () => void;
}) {
  const { message } = App.useApp();
  const [date, setDate] = useState(today);
  const [excluded, setExcluded] = useState(new Set<number>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { pending, cards, entries, amount, count, min, error: invalid } = receiptPreview(batch, excluded, date, today);
  const mixedDue = pending.some(row => row.due !== pending[0].due);

  function select(rows: ReceiptBatch['rows'], checked: boolean) {
    const next = new Set(excluded);
    for (const row of rows) {
      if (checked) next.delete(row.id);
      else next.add(row.id);
    }
    setError('');
    setExcluded(next);
  }

  async function save() {
    if (busy || invalid) return;
    setBusy(true);
    setError('');
    try {
      await api.post('/api/returns/receipts', entries);
    } catch (e) {
      setError(e instanceof Error ? e.message : '请刷新列表，核对到账后再试');
      setBusy(false);
      return;
    }
    message.success('已收齐 ' + count + ' 笔消费，本次到账 ' + money(amount));
    onSaved();
  }

  return <Modal open width={560} title="批量登记到账" mask={{ closable: false }}
    onCancel={() => { if (!busy) onClose(); }} onOk={save} okText={'确认登记 ' + count + ' 笔'} cancelText="取消"
    okButtonProps={{ loading: busy, disabled: !!invalid }} cancelButtonProps={{ disabled: busy }}
    styles={{ body: { maxHeight: '60dvh', overflowY: 'auto' } }}
    footer={buttons => <>
      {(invalid || error) && <Alert type="error" title={invalid || error} style={{ textAlign: 'left' }} />}
      <div className="return-batch-total" aria-live="polite">
        <span>本次到账 · {entries.length} 条流水</span><strong>{money(amount)}</strong>
      </div>
      {buttons}
    </>}>
    <div className="return-form return-batch-receipt" inert={busy}>
      <strong>{batch.label}</strong>
      <label className="return-batch-date">实际到账日
        <Input type="date" aria-label="实际到账日" min={min || undefined} max={today} value={date}
          onChange={event => { setDate(event.target.value); setError(''); }} />
      </label>
      <div className="monthly-secondary">按收款卡合并流水，每笔登记剩余待收金额。只收到一部分时，请取消勾选并逐笔登记。</div>
      <Checkbox checked={!!count && count === pending.length} indeterminate={count > 0 && count < pending.length}
        onChange={event => select(pending, event.target.checked)}>全选待收（{count}/{pending.length}）</Checkbox>
      {cards.map(card => {
        const name = card.destination || '未指定收款卡';
        return <section key={card.key} className="return-batch-card" aria-label={name}>
          <div className="return-batch-heading">
            {cards.length > 1
              ? <Checkbox checked={card.count === card.rows.length} indeterminate={card.count > 0 && card.count < card.rows.length}
                onChange={event => select(card.rows, event.target.checked)}>{name}</Checkbox>
              : <strong>{name}</strong>}
            <span>{card.entries.length > 1 && card.entries.length + ' 条流水 · '}{money(card.sum)}</span>
          </div>
          {card.rows.map(row => <Checkbox key={row.id} className="return-batch-item" checked={!excluded.has(row.id)}
            onChange={event => select([row], event.target.checked)}>
            <span className="return-batch-info">
              <span>{row.description}</span>
              <span className="monthly-secondary">{row.date} 消费{row.source && ' · ' + row.source}
                {mixedDue && ' · ' + row.due + ' 应回'}
                {!!row.received && ' · 已回 ' + money(row.received)}</span>
            </span>
            <strong>{money(row.left)}</strong>
          </Checkbox>)}
        </section>;
      })}
    </div>
  </Modal>;
}
