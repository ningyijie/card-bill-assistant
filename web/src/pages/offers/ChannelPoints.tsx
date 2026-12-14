import { useState } from 'react';
import { Alert, Button, Flex, Form, InputNumber, Modal, Select, Switch, Tag } from 'antd';
import { api } from '../../api/client';
import { cardDisplayLabel, withCardNickname } from '../../lib/cardDisplay';

type Rule = { limit: number; rate: number; warnAt: number; notify: boolean };
type Channel = Rule & { channel: string; custom: boolean; preset: boolean; earned: number | null;
  remaining: number | null; stage: 'full' | 'near' | 'open' | null };
export type PointGroup = { bank: string; cards: { id: number; bankName: string; displayLast4: string; nickname: string | null }[];
  channels: Channel[] };
type Selection = { cardId: number; channel: string };
const fmt = (n: number) => n.toLocaleString('zh-CN');
const label = ({ bank, cards }: PointGroup) => cards.length === 1 ? cardDisplayLabel(cards[0])
  : bank + ' · ' + cards.map((card) => withCardNickname(card.displayLast4, card.nickname)).join('、') + ' 合计';

function PointEditor({ groups, channels, initial, close, refresh }: {
  groups: PointGroup[]; channels: string[]; initial: Selection; close: () => void; refresh: () => void;
}) {
  const [{ cardId, channel }, setSelection] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const group = groups.find((item) => item.cards[0].id === cardId);
  const existing = group?.channels.find((row) => row.channel === channel);
  async function save(rule: Rule | null) {
    if (busy || !group) return;
    setBusy(true);
    try {
      await api.put('/api/offers/channel-points', { cardId, channel, rule });
      refresh();
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存积分上限失败');
    } finally {
      setBusy(false);
    }
  }
  return <Modal open title="渠道积分上限" footer={null} onCancel={busy ? undefined : close}>
    <Flex vertical gap={10}>
      <Select aria-label="选择积分卡片" value={cardId} disabled={busy} showSearch optionFilterProp="label"
        options={groups.map((item) => ({ label: label(item), value: item.cards[0].id }))}
        onChange={(id) => { setSelection({ cardId: id, channel }); setError(''); }} />
      <Select aria-label="选择积分渠道" value={channel} disabled={busy} onChange={(value) => {
        setSelection({ cardId, channel: value }); setError('');
      }} options={channels.map((value) => {
        const row = group?.channels.find((item) => item.channel === value);
        return { value, label: value + (row ? ' · ' + fmt(row.limit) + ' 分' : ' · 未设置') };
      })} />
      {group && <div className="monthly-secondary">
        {group.cards.length > 1 && '该组卡片共用此上限。'}
        {group.bank === '建设银行' ? '按笔四舍五入。微信 1 万分为个人参考值，请按当期规则调整。'
          : '按笔向下取整。'}{group.bank === '华夏银行' && '华夏 UP 卡单独计算成长金。'}
      </div>}
      <Form<Rule> layout="vertical" key={cardId + channel} disabled={busy} onFinish={save}
        initialValues={existing ?? { rate: 1, warnAt: 90, notify: true }}>
        <Form.Item name="limit" label="自然月上限（分）" rules={[{ required: true, message: '请填写积分上限' }]}>
          <InputNumber style={{ width: '100%' }} min={1} max={100_000_000} precision={0} />
        </Form.Item>
        <Flex gap={12}>
          <Form.Item name="rate" label="每元积分" style={{ flex: 1 }} rules={[{ required: true, message: '请填写积分倍率' }]}>
            <InputNumber style={{ width: '100%' }} min={0.01} max={100} precision={2} step={0.1} />
          </Form.Item>
          <Form.Item name="warnAt" label="预警比例" style={{ flex: 1 }} rules={[{ required: true, message: '请填写比例' }]}>
            <InputNumber style={{ width: '100%' }} min={1} max={100} precision={0} suffix="%" />
          </Form.Item>
        </Flex>
        <Flex align="center" gap={8}>
          <Form.Item name="notify" valuePropName="checked" noStyle><Switch aria-label="渠道积分提醒" /></Form.Item>
          Bark 手机提醒
        </Flex>
        <p className="monthly-secondary">每月预警和封顶各提醒一次。设为 100% 只提醒封顶。修改后各月按新规则估算。</p>
        {error && <Alert type="error" title={error} />}
        <Flex wrap gap={8} justify="end">
          {existing?.custom && <Button onClick={() => void save(null)}>{existing.preset ? '恢复默认' : '移除此渠道'}</Button>}
          <Button onClick={close}>取消</Button>
          <Button htmlType="submit" type="primary" loading={busy} disabled={!group}>保存上限</Button>
        </Flex>
      </Form>
    </Flex>
  </Modal>;
}

export function ChannelPoints({ groups, channels, current, refresh, focus = false }: {
  focus?: boolean;
  groups: PointGroup[]; channels: string[]; current: boolean; refresh: () => void;
}) {
  const [expanded, setExpanded] = useState(focus);
  const [editing, setEditing] = useState<Selection>();
  if (!groups.length || !channels.length) return null;
  const rows = groups.flatMap((group) => group.channels.map((row) => ({
    group, row, urgent: row.stage === 'full' || row.stage === 'near', ratio: row.earned === null ? -1 : row.earned / row.limit,
  }))).sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.ratio - a.ratio);
  const visible = expanded ? rows : rows.filter(({ row, urgent }, index) => urgent || (index < 3 && row.earned !== null));
  return <section className="monthly-panel monthly-points" aria-label="渠道积分" style={{ order: focus || (current && rows[0]?.urgent) ? -1 : 0 }}>
    <Flex wrap gap={8} justify="space-between" align="center">
      <h3>渠道积分</h3>
      <Button size="small" onClick={() => setEditing({
        cardId: (rows[0]?.group ?? groups[0]).cards[0].id, channel: rows[0]?.row.channel ?? channels[0],
      })}>设置上限</Button>
    </Flex>
    {!visible.length && <span className="monthly-secondary">{rows.length
      ? '本月暂无可识别的渠道消费，可展开查看已设置的上限。' : '可按支付渠道设置每月积分上限和预警比例。'}</span>}
    {visible.map(({ group, row }) => {
      const cardId = group.cards[0].id;
      const { channel, earned, remaining, limit, stage } = row;
      return <article className="monthly-point" key={cardId + channel}>
        <Flex wrap gap={6} align="center">
          <strong>{channel}</strong>
          {stage === 'full' ? <Tag color="red">{current ? '预计封顶 · 可换卡' : '预计已封顶'}</Tag>
            : stage === 'near' && <Tag color="orange">接近上限</Tag>}
          {!row.notify && <Tag>提醒已关</Tag>}
          <Button type="link" size="small" style={{ marginInlineStart: 'auto' }} aria-label={'调整' + label(group) + channel + '上限'}
            onClick={() => setEditing({ cardId, channel })}>调整</Button>
        </Flex>
        <div className="monthly-secondary">{label(group)}
          {group.bank === '建设银行' && channel === '微信' && !row.custom && ' · 个人参考上限'}
        </div>
        {earned === null ? <span>暂无明细 · 上限 {fmt(limit)} 分</span> : <div className="monthly-spend" data-stage={stage}>
          <Flex wrap justify="space-between" gap={4}>
            <span>估算 {fmt(earned)} / {fmt(limit)} 分</span>
            {remaining !== null && <strong>剩余 {fmt(remaining)} 分</strong>}
          </Flex>
          <progress aria-label={group.bank + channel + '积分进度'} value={earned} max={limit} />
        </div>}
      </article>;
    })}
    {(expanded || rows.length > visible.length) && <Button size="small" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? '收起渠道' : '查看全部 ' + rows.length + ' 项上限'}
    </Button>}
    {rows.length > 0 && <div className="monthly-secondary">
      同银行、同持卡人合计，未填持卡人时按单卡计算。按自然月可识别的人民币交易估算，未计银行总上限及部分商户限制。手机提醒需启用 Bark。
    </div>}
    {editing && <PointEditor groups={groups} channels={channels} initial={editing} refresh={refresh} close={() => setEditing(undefined)} />}
  </section>;
}
