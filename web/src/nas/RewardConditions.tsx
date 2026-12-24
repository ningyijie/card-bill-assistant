import { useEffect, useState } from 'react';
import { Button, Checkbox, Form, Input, InputNumber, Select } from 'antd';
import dayjs from 'dayjs';
import { useResource } from '../lib/useResource';

type Card = {
  id: number;
  code?: string;
  p: Record<string, unknown>;
  canShare?: boolean;
  conflicts?: string[];
  sources?: Record<string, string>;
};
type Hints = { status: 'none' | 'multi' | 'read' | 'unavailable'; limit?: number; approved?: string; date?: string; conflict?: boolean };
const months = Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: (i + 1) + ' 月' }));
const assets = [
  { value: 'low', label: '不超过 5 万' },
  { value: 'mid', label: '超过 5 万至 20 万' },
  { value: 'high', label: '超过 20 万' },
];

export function RewardConditions({ card, today }: { card: Card; today: string }) {
  const yue = card.code === 'citic-yue';
  const form = Form.useFormInstance();
  const [read, setRead] = useState(yue && !card.p.limit);
  const [fresh, setFresh] = useState(!!card.p.approved);
  const { data, error, loading, refresh } = useResource<Hints>(read ? '/api/offers/portfolio/' + card.id + '/statement-hints' : null);
  const fields = Form.useWatch([], form) ?? card.p;
  const { approved, limit } = fields;
  const elapsed = typeof approved === 'string' && approved
    ? dayjs(today).startOf('month').diff(dayjs(approved).startOf('month'), 'month') : -1;
  const needsAssets = yue && !(fresh && elapsed >= 0 && elapsed < 3);

  useEffect(() => {
    if (data?.limit && !card.p.limit && !form.isFieldTouched('limit') && !form.getFieldValue('limit'))
      form.setFieldValue('limit', data.limit);
    if (fresh && data?.approved && !card.p.approved && !form.isFieldTouched('approved') && !form.getFieldValue('approved'))
      form.setFieldValue('approved', data.approved);
  }, [card, data, form, fresh]);

  const source = (key: string, required: boolean) => {
    if (fields[key] == null || fields[key] === '')
      return card.conflicts?.includes(key) ? '资料冲突，请核对' : required ? '待补充' : '选填';
    return fields[key] !== card.p[key] ? '手动填写' : card.sources?.[key];
  };
  const notice = error || data?.status === 'unavailable' ? '暂时无法读取账单，可手动填写'
    : data?.status === 'multi' ? '合并账单无法区分卡片，请手动核对'
    : data?.status === 'none' ? '本卡暂无可读取的邮件账单'
    : data?.conflict ? '账单存在多组数值，冲突项请手填'
    : data?.limit ? data.date + ' 账单固定额度 ¥' + data.limit.toLocaleString('zh-CN')
    : data?.status === 'read' ? '账单未标明固定额度，请手动核对' : '';
  const birthday = <Form.Item name="birthday" label="生日月份" extra={source('birthday', yue)}
    rules={[{ required: yue, message: '请选择生日月份' }]}>
    <Select options={months} placeholder="选择月份" allowClear={!yue} />
  </Form.Item>;
  const asset = <Form.Item name="assets" label="日均资产档" extra={source('assets', needsAssets)}
    rules={[{ required: needsAssets, message: '请选择本月日均资产档' }]}>
    <Select options={assets} placeholder="选择本月档位" allowClear={!needsAssets} />
  </Form.Item>;
  const sharing = <div className="wl-help">{card.canShare
    ? '同一持卡人共用生日月。资产档按银行沿用，变化时再改。'
    : '未识别到完整持卡人姓名，资料仅用于本卡。可在「我的卡片」补全持卡人。'}</div>;

  if (!yue) return <>
    {card.code === 'hxb-up' && <Form.Item name="tier" label="UP 等级" extra={source('tier', true)}
      rules={[{ required: true, message: '请选择 UP 等级' }]}>
      <Select options={[{ label: '白金卡', value: 'white' }, { label: '金卡', value: 'gold' }]} />
    </Form.Item>}
    <details className="wl-optional">
      <summary>持卡人资料（选填）</summary>
      <div className="wl-pair">{birthday}{asset}</div>
      {sharing}
    </details>
  </>;

  return <>
    <div className="wl-hints">
      <b>悦卡阶梯积分</b>
      <div>固定额度按卡核对，资料无误即可确认。</div>
      <div className="wl-read">
        <span>{loading ? '正在读取最近一期邮件账单…' : notice}</span>
        <Button type="link" size="small" disabled={loading} onClick={() => read ? void refresh() : setRead(true)}>
          {read ? '重新读取' : '核对账单'}
        </Button>
      </div>
    </div>
    <div className="wl-pair">
      <Form.Item name="limit" label="固定额度（元）" rules={[{ required: true, message: '请补充固定额度' }]}
        extra={data?.limit && data.limit === limit ? '账单已识别' : source('limit', true)}>
        <InputNumber min={0.01} max={100000000} precision={2} placeholder="不含临时额度" />
      </Form.Item>
      {birthday}
    </div>
    {asset}
    {sharing}
    <Checkbox checked={fresh} onChange={event => setFresh(event.target.checked)}>已确认符合新户资格</Checkbox>
    {fresh && <Form.Item name="approved" label="新户核卡日" preserve={false}
      extra={data?.approved && approved === data.approved ? '来自本卡账单，请核对' : source('approved', true)}
      rules={[{ required: true, message: '请核对新户核卡日' }]}>
      <Input type="date" max={today} />
    </Form.Item>}
    {!fresh && data?.approved && <div className="wl-help">账单核卡日 {data.approved}，确认新户资格后可带入。</div>}
  </>;
}
