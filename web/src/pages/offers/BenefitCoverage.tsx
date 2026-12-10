import { useRef, useState } from 'react';
import { Alert, Button, Card, Collapse, Flex, Select, Tag, Typography } from 'antd';
import { api } from '../../api/client';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import { useResource } from '../../lib/useResource';
import type { CatalogOffer, OfferCard, OfferSource } from './types';

interface Coverage {
  cardId: number;
  product: string;
  official: { status: string; message?: string };
  sources: OfferSource[];
}

function sourceStatus(item: Coverage) {
  if (!item.product) return { label: '待补充卡产品名称' };
  const failed = item.sources.find((source) => source.error);
  if (failed) return { label: '官网读取失败', detail: failed.error, source: failed };
  if (item.sources.length && item.sources.every((source) => !source.enabled)) return { label: '官网自动同步已关闭' };
  const read = item.sources.find((source) => source.lastSuccess);
  if (read) return { label: '官网已同步，暂无可收录权益', source: read };
  if (item.sources.length) return { label: '官网来源待同步', source: item.sources[0] };
  if (item.official.status === 'unavailable') return { label: '官网读取失败', detail: item.official.message };
  if (item.official.status === 'not_found' || item.official.status === 'ambiguous') {
    return { label: '官网卡种待核对', detail: item.official.message };
  }
  if (item.official.status === 'ready' || item.official.status === 'needs_review') return { label: '暂无可收录权益' };
  return { label: '官网资料待同步' };
}

export function BenefitCoverage({ cards, offers, today, selected, onSelect, onSynced }: {
  cards: OfferCard[]; offers: CatalogOffer[]; today: string; selected: number | undefined;
  onSelect: (id: number | undefined) => void; onSynced: () => void;
}) {
  const { data, error, refresh } = useResource<Coverage[]>('/api/offers/benefit-coverage');
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ warning: boolean; message: string }>();
  const counts = new Map<number, number>();
  for (const { review, rule, applicableCardIds } of offers) {
    if (review !== 'ready' || rule.kind !== 'benefit' || (rule.startsOn && rule.startsOn > today)
      || (rule.endsOn && rule.endsOn < today)) continue;
    for (const id of applicableCardIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const covered = cards.filter(({ id }) => counts.has(id)).length;
  const byCard = new Map(data?.map((item) => [item.cardId, item]));

  async function sync() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      const { checked, failed } = await api.post<{ checked: number; failed: string[] }>('/api/offers/benefits/refresh');
      setFeedback(failed.length ? { warning: true, message: `检查了 ${checked} 个官网来源，${failed.length} 个读取失败` }
        : { warning: false, message: checked ? `已检查 ${checked} 个官网来源` : '请先在卡片管理补充卡产品名称' });
      onSynced();
      await refresh();
    } catch (reason) {
      setFeedback({ warning: true, message: reason instanceof Error ? reason.message : '官网权益同步失败' });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return <Card size="small">
    <Flex vertical gap={8}>
      <Flex wrap gap={8} align="center" justify="space-between">
        <Typography.Text strong>{covered} / {cards.length} 张卡已收录权益</Typography.Text>
        <Flex gap={8} wrap>
          <Select<number> size="small" allowClear value={selected} onChange={onSelect} aria-label="按信用卡筛选权益"
            placeholder="全部持有卡片" style={{ minWidth: 168 }} options={cards.map((card) => ({ value: card.id, label: cardDisplayLabel(card) }))} />
          <Button size="small" loading={busy} disabled={!cards.length} onClick={() => void sync()}>同步全部持有卡官网</Button>
        </Flex>
      </Flex>
      {feedback && <Alert type={feedback.warning ? 'warning' : 'success'} title={feedback.message} />}
      {error && <Alert type="error" title={error} action={<Button size="small" onClick={() => void refresh()}>重试</Button>} />}
      {data && cards.length > 0 && <Collapse size="small" items={[{ key: 'coverage', label: `逐卡查看收录状态（${cards.length - covered} 张暂无权益）`,
        children: <Flex vertical gap={8}>{cards.map((card) => {
          const item = byCard.get(card.id);
          const count = counts.get(card.id);
          const state = !count && item && sourceStatus(item);
          return <Flex key={card.id} wrap gap={6} align="center">
            <Button size="small" type="link" onClick={() => onSelect(card.id)}>{cardDisplayLabel(card)}</Button>
            {count ? <Tag color="green">已收录 {count} 项</Tag> : <Tag>{state ? state.label : '暂无权益'}</Tag>}
            {state && state.detail && <Typography.Text type="secondary">{state.detail}</Typography.Text>}
            {state && state.source && <a href={state.source.url} target="_blank" rel="noreferrer">官网原文</a>}
          </Flex>;
        })}</Flex>,
      }]} />}
    </Flex>
  </Card>;
}
