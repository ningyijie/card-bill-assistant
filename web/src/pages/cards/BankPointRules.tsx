import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Alert, Button, Card, Empty, Flex, Form, InputNumber, Modal, Select, Spin, Switch, Tag } from 'antd';
import { api } from '../../api/client';
import { useDataChanged } from '../../lib/dataChanged';
import { label, type ChannelRule, type PointGroup, type Rule } from '../offers/ChannelPoints';

type Group = Pick<PointGroup, 'bank' | 'cards'> & { channels: ChannelRule[] };
type Selection = { cardId: number; channel: string };
const fmt = (n: number) => n.toLocaleString('zh-CN');

function PointEditor({ groups, channels, initial, close, refresh }: {
  groups: Group[]; channels: string[]; initial: Selection; close: () => void; refresh: () => void;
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

export function BankPointRules() {
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<{ groups: Group[]; channels: string[] }>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  useDataChanged(refresh);
  useEffect(() => {
    let active = true;
    api.get<{ groups: Group[]; channels: string[] }>('/api/offers/channel-points')
      .then(result => { if (active) { setData(result); setError(''); } })
      .catch(() => { if (active) setError('积分规则加载失败，请重试'); });
    return () => { active = false; };
  }, [revision]);
  if (error) return <Alert type="error" title={error} action={<Button onClick={refresh}>重试</Button>} />;
  if (!data) return <Spin />;
  const { groups, channels } = data;
  const cardId = Number(params.get('cardId'));
  const selected = groups.find(g => g.cards.some(c => c.id === cardId));
  const channel = params.get('channel');
  const choose = (id: number, name?: string) => setParams({
    tab: 'points', cardId: String(id), ...(name ? { channel: name } : {}),
  }, { replace: true });
  const group = selected ?? groups.find(g => g.channels.length) ?? groups[0];
  if (!group) return <Empty description="暂无可设置通用积分的在用卡片，华夏 UP 卡单独计算成长金。" />;
  const id = group.cards[0].id;
  const next = channels.find(name => !group.channels.some(r => r.channel === name));
  return <Card size="small" style={{ maxWidth: 800, margin: '0 auto' }}>
    <Flex vertical gap={12}>
      <strong>选择银行与持卡人分组</strong>
      <Select aria-label="积分分组" style={{ width: '100%' }} value={id} onChange={value => choose(value)}
        options={groups.map(g => ({ value: g.cards[0].id, label: label(g) }))} />
      <div>同银行、同持卡人的在用卡自动共享各渠道上限。未填写持卡人时按单卡统计，华夏 UP 卡单独计算成长金。</div>
      {cardId > 0 && !selected && <Alert type="warning" title="原卡片已不在积分组，请重新选择。" />}
      <Flex wrap gap={8} align="center" justify="space-between">
        <strong>{group.bank} · {group.cards.length} 张卡{group.cards.length > 1 ? '共享' : ''}</strong>
        {next && <Button onClick={() => choose(id, next)}>添加渠道</Button>}
      </Flex>
      <Flex wrap gap={4}>{group.cards.map(c => <Tag key={c.id}>{c.nickname} {c.displayLast4}</Tag>)}</Flex>
      {!group.channels.length && <Empty description="暂无预设规则，可按银行规定添加渠道。" />}
      {group.channels.map(row => <Flex key={row.channel} align="center" justify="space-between" gap={8}
        style={{ borderTop: '1px solid var(--ant-color-border-secondary, #ddd)', paddingTop: 12 }}>
        <div>
          <strong>{row.channel} · 每月 {fmt(row.limit)} 分</strong>{' '}
          <Tag>{row.custom ? '自定义' : group.bank === '建设银行' ? '参考值' : '默认'}</Tag>
          <div>每元 {row.rate} 分 · {row.notify ? row.warnAt === 100 ? '仅封顶提醒' : row.warnAt + '% 预警及封顶提醒' : '提醒已关'}</div>
        </div>
        <Button aria-label={'调整' + row.channel + '上限'} onClick={() => choose(id, row.channel)}>调整</Button>
      </Flex>)}
      <span>按自然月估算。手机提醒需在通知设置中启用 Bark。</span>
    </Flex>
    {selected && channel && channels.includes(channel) && <PointEditor key={id + channel} groups={groups}
      channels={channels} initial={{ cardId: id, channel }} refresh={refresh} close={() => choose(id)} />}
  </Card>;
}
