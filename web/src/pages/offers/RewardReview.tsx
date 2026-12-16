import { useState } from 'react';
import { Alert, Button, DatePicker, Flex, Form, Input, InputNumber, Modal, Popconfirm, Select, Tag, Typography } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { api } from '../../api/client';
import { cardDisplayLabel } from '../../lib/cardDisplay';
import { notifyDataChanged } from '../../lib/dataChanged';
import { formatMoney } from '../../lib/money';
import type { Benefit } from './MonthlyProgress';

export type Review = {
  purchases: number; refunds: number; suspects: number[];
  rows: { id: number; day: string; amount: number; description: string; currency: string;
    provisional: boolean; excluded: boolean; counted: boolean }[];
};
type Supplement = { date: Dayjs; channel: string; merchant: string; amount: number };

export function RewardReview({ benefit, month }: { benefit: Benefit; month: string }) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { review, reward, card } = benefit;
  if (!review || !reward) return null;
  const suspects = new Set(review.suspects);
  const channels = ['财付通', '支付宝', ...(reward.kind === 'up' ? ['云闪付'] : [])];
  async function save(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      setAdding(false);
      if (!await notifyDataChanged()) setError('已保存，请刷新页面核对最新进度。');
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试');
    } finally {
      setBusy(false);
    }
  }
  function supplement({ date, amount, channel, merchant }: Supplement) {
    void save(async () => {
      const description = channel + '-' + merchant.trim();
      const { added } = await api.post<{ added: number }>('/api/transactions/supplement',
        { date: date.format('YYYY-MM-DD'), amount, description, cardId: card.id });
      if (!added) throw new Error('已有相同流水，未重复添加。若之前已排除，请在列表中恢复。');
    });
  }
  return <>
    <Button size="small" type="link" onClick={() => setOpen(true)}>
      核对流水{suspects.size ? ' · 有疑似重复' : ''}
    </Button>
    <Modal open={open} footer={null} title={cardDisplayLabel(card) + ' · ' + month}
      onCancel={() => { if (!busy) { setOpen(false); setAdding(false); setError(''); } }}
      styles={{ body: { maxHeight: '72dvh', overflowY: 'auto' } }}>
      <Flex vertical gap={10}>
        <Flex wrap gap={6} align="center" justify="space-between">
          <strong>渠道净额 {formatMoney((Math.round(review.purchases * 100) - Math.round(review.refunds * 100)) / 100)}</strong>
          <Button size="small" disabled={busy} onClick={() => { setAdding(!adding); setError(''); }}>{adding ? '取消补录' : '补录一笔'}</Button>
        </Flex>
        <span>消费 {formatMoney(review.purchases)} − 退款 {formatMoney(review.refunds)}</span>
        <Typography.Text type="secondary">按本卡自然月统计。排除会同步调整用卡统计，原记录可恢复。已创建的回款计划需单独核对。</Typography.Text>
        {suspects.size > 0 && <Alert type="warning" title="有同日同额、商户名称相近的截图流水。请对照银行明细，只排除多录的一笔。" />}
        {error && <Alert type="error" title={error} />}
        {adding && <Form<Supplement> layout="vertical" onFinish={supplement} initialValues={{ channel: '财付通' }}>
          <Form.Item name="date" label="交易日期" rules={[{ required: true, message: '请选择日期' }]}>
            <DatePicker defaultPickerValue={dayjs(month + '-01')} inputReadOnly
              disabledDate={date => date.format('YYYY-MM') !== month || date.isAfter(dayjs(), 'day')} />
          </Form.Item>
          <Form.Item name="channel" label="支付渠道" rules={[{ required: true }]}>
            <Select options={channels.map(value => ({ value, label: value === '财付通' ? '微信支付（财付通）' : value }))} />
          </Form.Item>
          <Form.Item name="merchant" label="商户名称" rules={[{ required: true, whitespace: true, message: '请输入账单上的商户名称' }]}>
            <Input maxLength={500} placeholder="填写渠道后面的商户全称" />
          </Form.Item>
          <Form.Item name="amount" label="金额（元，退款填负数）" rules={[{ required: true, message: '请输入金额' }]}>
            <InputNumber precision={2} />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={busy}>保存未出账流水</Button>
        </Form>}
        {review.rows.length === 0 && <span>本月还没有流水</span>}
        {review.rows.map(row => <div key={row.id} className="reward-review-row">
          <Flex wrap gap={6} justify="space-between">
            <span>{row.day.slice(5)} · {row.description}</span>
            <strong>{formatMoney(row.amount, row.currency)}</strong>
          </Flex>
          <Flex wrap gap={6} align="center" justify="space-between">
            <span>
              {suspects.has(row.id) && <Tag color="orange">疑似重复</Tag>}
              <Typography.Text type="secondary">{row.provisional ? '未出账补录' : '账单'} · {row.excluded ? '已排除' :
                row.counted ? row.amount < 0 ? '退款已扣减' : '消费已计入' : '未计入渠道金额'}</Typography.Text>
            </span>
            {row.provisional && <Popconfirm title={row.excluded ? '恢复这笔未出账流水？' : '从统计中排除这笔流水？'}
              description={row.description + ' ' + formatMoney(row.amount, row.currency)} okText="确认" cancelText="取消"
              onConfirm={() => save(() => api.put('/api/transactions/' + row.id + '/exclusion', { cardId: card.id, excluded: !row.excluded }))}>
              <Button size="small" disabled={busy}>{row.excluded ? '恢复' : '排除'}</Button>
            </Popconfirm>}
          </Flex>
        </div>)}
      </Flex>
    </Modal>
  </>;
}
