import { useEffect, useState } from 'react';
import './bank-points.css';
import { BankOutlined, PlusOutlined, SearchOutlined } from '../../skins/icons';
import { Link, useSearchParams } from 'react-router';
import { Alert, Button, Empty, Flex, Form, Input, InputNumber, Modal, Popconfirm, Select, Spin, Switch } from 'antd';
import { api } from '../../api/client';
import { useDataChanged } from '../../lib/dataChanged';
import { channelTarget, label, type ChannelRule, type PointGroup, type Rule } from '../offers/ChannelPoints';

type Group = Pick<PointGroup, 'bank' | 'cards'> & { channels: ChannelRule[] };

const fmt = (n: number) => n.toLocaleString('zh-CN');

const shortLabel = (g: Group) => g.bank + ' · ' + g.cards.map(c => c.displayLast4).join(' / ');

function PointEditor({ group, channel, close, refresh }: {
  group: Group; channel: string; close: () => void; refresh: () => void;
}) {
  const cardId = group.cards[0].id;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const existing = group.channels.find((row) => row.channel === channel);
  async function save(rule: Rule | null) {
    if (busy) return;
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
  return <Modal open title={group.bank + ' · ' + channel + '积分'} footer={null} width={460}
    className="bp-editor" closable={!busy} maskClosable={false} onCancel={busy ? undefined : close}>
    <div className="bp-note">{group.cards.length > 1 ? '共享上限' : '适用卡片'} · {group.cards.map(c => c.displayLast4).join('、')}</div>
    <p className="bp-note">{group.bank === '建设银行' ? '按笔四舍五入。微信 1 万分为个人参考值，请按当期规则调整。' : '按笔向下取整。'}</p>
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
        <div className="bp-reminder">
          <Flex justify="space-between" align="center">
            <strong>Bark 手机提醒</strong>
            <Form.Item name="notify" valuePropName="checked" noStyle><Switch aria-label="渠道积分提醒" /></Form.Item>
          </Flex>
          <Form.Item noStyle shouldUpdate>{({ getFieldsValue }) => {
            const rule = getFieldsValue();
            const { limit, rate, warnAt, notify } = rule;
            const threshold = Math.ceil(limit * warnAt / 100);
            return <div className="bp-note">{limit > 0 && rate >= 0.01 && <div>{channelTarget(rule)} · 按渠道合格消费估算</div>}{!notify ? '此渠道不发送预警和封顶提醒。' :
              !limit || !warnAt ? '填写上限和比例后可预览提醒时间。' :
              (threshold < limit ? '累计 ' + fmt(threshold) + ' 分预警，' : '仅在') + fmt(limit) + ' 分提醒封顶。'}</div>;
          }}</Form.Item>
        </div>
        <p className="bp-note">每种提醒每月最多一次。保存后，历史月份也按新规则估算。</p>
        {error && <Alert type="error" title={error} />}
        <Flex wrap gap={8} justify="end">
          {existing?.custom && <Popconfirm title={existing.preset ? '恢复此渠道的默认规则？' : '移除此渠道的积分规则？'}
            onConfirm={() => save(null)}><Button type="text" danger={!existing.preset} style={{ marginRight: 'auto' }}>
              {existing.preset ? '恢复默认' : '移除此渠道'}</Button></Popconfirm>}
          <Button onClick={close}>取消</Button>
          <Button htmlType="submit" type="primary" loading={busy}>保存上限</Button>
        </Flex>
      </Form>
  </Modal>;
}

export function BankPointRules() {
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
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
  const unused = channels.filter(name => !group.channels.some(r => r.channel === name));
  const results = groups.filter(g => label(g).toLowerCase().includes(search.trim().toLowerCase()));
  const switchGroup = (key: number) => { setSearch(''); setAdding(false); choose(key); };
  return <div className="bp-layout">
    <aside className="bp-picker">
      <strong>银行与卡片</strong>
      <Input allowClear prefix={<SearchOutlined />} placeholder="搜索银行、卡名或尾号" aria-label="搜索积分分组"
        value={search} onChange={e => setSearch(e.target.value)} />
      <div className="bp-list">
        {results.map(g => <button type="button" key={g.cards[0].id} aria-pressed={id === g.cards[0].id}
          onClick={() => switchGroup(g.cards[0].id)}>
          <strong>{g.bank}</strong><span>{g.channels.length ? g.channels.length + ' 个渠道' : '未设置'}</span>
          <small>{g.cards.map(c => c.displayLast4).join(' · ')}</small>
        </button>)}
        {!results.length && <div className="bp-note">未找到匹配卡片</div>}
      </div>
    </aside>
    <div className="bp-content">
      <section className="bp-bank">
        <Flex align="center" gap={10} wrap>
          <BankOutlined className="bp-icon" />
          <div className="bp-title">
            <strong>{group.bank}</strong>
            <div className="bp-note">{group.cards.length > 1 ? group.cards.length + ' 张卡共享' : '单卡统计'} · 每月 1 日重置</div>
          </div>
          <Link to={'/use?focus=points&cardId=' + id}>查看进度 ›</Link>
        </Flex>
        <div className="bp-mobile">
          <Select aria-label="积分分组" showSearch optionFilterProp="label" value={id} onChange={switchGroup}
            optionRender={option => <div className="bp-option">{option.label}</div>}
            options={groups.map(g => ({ value: g.cards[0].id, label: label(g) }))}
            labelRender={() => '切换银行或卡片'} />
        </div>
        <Flex wrap gap={6}>{group.cards.map(c => <span className="bp-chip" key={c.id}>{c.nickname || '尾号'} {c.displayLast4}</span>)}</Flex>
        {cardId > 0 && !selected && <Alert type="warning" title="此卡不适用通用渠道积分，请查看上方专属奖励条件。" />}
      </section>
      <section className="bp-rules">
        <Flex wrap gap={8} align="center" justify="space-between">
          <strong>渠道上限 <span className="bp-note">· {group.channels.length} 项</span></strong>
          {!!unused.length && <Button icon={<PlusOutlined />} type="primary" onClick={() => setAdding(true)}>添加渠道</Button>}
        </Flex>
        {!group.channels.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有积分规则，请按银行规定添加渠道。" />}
        {group.channels.map(row => <div key={row.channel} className="bp-row">
          <div className="bp-name"><strong>{row.channel}</strong>
            <span>{row.custom ? '自定义' : group.bank === '建设银行' ? '参考值' : '默认'}</span>
          </div>
          <div className="bp-amount"><strong>{fmt(row.limit)}</strong> 分/月<div className="bp-note">{channelTarget(row)}</div></div>
          <div className="bp-detail">每元 {row.rate} 分 · {row.notify ? row.warnAt === 100 ? '仅封顶提醒' : row.warnAt + '% 预警，封顶提醒' : '提醒已关'}</div>
          <Button aria-label={'调整' + row.channel + '上限'} onClick={() => choose(id, row.channel)}>调整</Button>
        </div>)}
      </section>
      <div className="bp-note">同银行、同持卡人的在用卡共享上限。未填持卡人时按单卡统计，华夏 UP 卡单独计算成长金。
        手机提醒需先在<Link to="/settings">通知设置</Link>启用 Bark。</div>
    </div>
    {adding && <Modal open title="添加积分渠道" footer={null} onCancel={() => setAdding(false)}>
      <p className="bp-note">{shortLabel(group)}</p>
      <Flex wrap gap={10}>{unused.map(name => <Button key={name} onClick={() => { setAdding(false); choose(id, name); }}>{name}</Button>)}</Flex>
    </Modal>}
    {selected && channel && channels.includes(channel) && <PointEditor key={id + channel} group={group}
      channel={channel} refresh={refresh} close={() => choose(id)} />}
  </div>;
}
