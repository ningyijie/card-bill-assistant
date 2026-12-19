import { useRef, useState } from 'react';
import { Alert, Button, Flex, Modal } from 'antd';
import { api } from '../../api/client';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import { DownOutlined, SortAscendingOutlined, UpOutlined } from '../../skins/icons';
import type { SavingTarget } from './MonthlySavings';
type OrderItem = { offerId: string | number; card: SavingTarget['card']; title: string };

const keyOf = (row: OrderItem) => `${row.offerId}:${row.card.id}`;

export function orderedBenefits<T extends OrderItem>(rows: T[], order: string[]) {
  const rank = new Map(order.map((key, index) => [key, index]));
  return [...rows].sort((a, b) => (rank.get(keyOf(a)) ?? order.length) - (rank.get(keyOf(b)) ?? order.length));
}

// 其他月份才有的项目保留原有位置。本月新出现的项目默认追加到末尾。
export function mergeBenefitOrder(previous: string[], rows: OrderItem[]) {
  const next = rows.map(keyOf);
  const visible = new Set(next);
  let index = 0;
  const merged = previous.map((key) => visible.has(key) ? next[index++] : key);
  return [...merged, ...next.slice(index)];
}

export function BenefitOrder({ rows, order, onSaved, goals = false }: {
  rows: OrderItem[]; order: string[]; goals?: boolean; onSaved: () => void;
}) {
  const [draft, setDraft] = useState<OrderItem[] | null>(null);
  const [reset, setReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);
  function move(from: number, to: number) {
    if (!draft || from === to || busy) return;
    const next = [...draft];
    next.splice(to, 0, next.splice(from, 1)[0]);
    setDraft(next);
    setReset(false);
    requestAnimationFrame(() => list.current?.children[to]?.scrollIntoView?.({ block: 'nearest' }));
  }
  async function save() {
    if (!draft || busy) return;
    setError('');
    setBusy(true);
    try {
      await api.put('/api/offers/monthly-benefits/order', { order: reset ? order.filter((key) => key.startsWith('g') !== goals) : mergeBenefitOrder(order, draft) });
      setDraft(null);
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '排序保存失败，请重试');
    } finally {
      setBusy(false);
    }
  }
  if (rows.length < 2 && !order.length) return null;
  return <>
    <Button size="small" aria-label={goals ? '调整用卡顺序' : '自定义排序'} icon={<SortAscendingOutlined />} onClick={() => {
      setError('');
      setReset(false);
      setDraft(orderedBenefits(rows, order));
    }}>{goals ? '调整顺序' : '自定义排序'}</Button>
    <Modal open={!!draft} width={640} title={goals ? '调整用卡顺序' : '调整权益顺序'} onCancel={() => !busy && setDraft(null)}
      closable={!busy} footer={<Flex gap={8} wrap>
        <Button disabled={busy} onClick={() => { setDraft(rows); setReset(true); }}>恢复默认</Button>
        <span style={{ flex: 1 }} />
        <Button disabled={busy} onClick={() => setDraft(null)}>取消</Button>
        <Button type="primary" loading={busy} onClick={() => void save()}>保存排序</Button>
      </Flex>}>
      <p className="monthly-secondary">{reset ? '保存后，所有月份将恢复默认排序。' :
        goals ? '本期优先显示未达标和待核对的项目，其次是笔数已达标但仍有奖励空间的项目。同组内按你保存的顺序显示，每月沿用。' :
        '这里列出所选月份的全部项目。可拖动或用按钮调整，保存后每月沿用。'}</p>
      <div className="benefit-order-list" ref={list}>
        {draft?.map((row, index) => {
          const name = `${cardDisplayLabel(row.card)} ${row.title}`;
          return <div className="benefit-order-row" key={keyOf(row)} draggable={!busy}
            onDragStart={(event) => { drag.current = index; event.dataTransfer.setData('text/plain', String(index)); }}
            onDragEnd={() => { drag.current = null; }} onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              if (drag.current !== null) move(drag.current, index);
              drag.current = null;
            }}>
            <div><div className="monthly-bank">{index + 1} · {cardDisplayLabel(row.card)}</div>{row.title}</div>
            <Flex gap={4}>
              <Button disabled={busy || !index} aria-label={`置顶 ${name}`} onClick={() => move(index, 0)}>置顶</Button>
              <Button disabled={busy || !index} aria-label={`上移 ${name}`} icon={<UpOutlined />} onClick={() => move(index, index - 1)} />
              <Button disabled={busy || index === draft.length - 1} aria-label={`下移 ${name}`} icon={<DownOutlined />} onClick={() => move(index, index + 1)} />
            </Flex>
          </div>;
        })}
      </div>
      {error && <Alert type="error" title={error} />}
    </Modal>
  </>;
}
