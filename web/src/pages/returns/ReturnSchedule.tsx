import { useState } from 'react';
import { AutoComplete, Button, Flex, Input } from 'antd';
import { DownOutlined } from '../../skins/icons';
import { normal, type Draft, type SharedReturn, type preview } from './ledger';

export function DestinationField({ accounts, value, onChange, placeholder }: {
  accounts: string[]; value: string; onChange: (value: string) => void; placeholder?: string;
}) {
  return <AutoComplete allowClear value={value} maxLength={80}
    placeholder={placeholder ?? (accounts.length ? '选择或输入' : '可填储蓄卡简称')}
    suffix={accounts.length ? <DownOutlined style={{ pointerEvents: 'none' }} /> : null}
    options={accounts.map(value => ({ value }))}
    onChange={text => onChange(text || '')} />;
}

type Checked = ReturnType<typeof preview>[number];

export function SharedSchedule({ page, items, accounts, change }: {
  page: number; items: Checked[]; accounts: string[]; change: (value: SharedReturn) => void;
}) {
  const shared = items[0].value.shared!;
  const cards = new Set(items.map(({ value }) => normal(value.destination)));
  const dates = new Set(items.map(({ value }) => value.due));
  const mixed = (dates.size > 1 && !shared.due) || (cards.size > 1 && shared.destination === undefined);
  return <section className="return-draft return-shared" aria-label={'第 ' + page + ' 张回款设置'}>
    <Flex className="wide" align="center" justify="space-between" wrap gap={4}>
      <strong>第 {page} 张 · {items.length} 笔回款设置</strong>
      {(shared.due || shared.destination !== undefined) &&
        <Button type="link" size="small" onClick={() => change({})}>恢复自动</Button>}
    </Flex>
    <label>预计回款日<Input type="date" min={items.map(item => item.value.date).sort().at(-1)}
      value={shared.due ?? (dates.size === 1 ? items[0].value.due : '')}
      onChange={e => change({ ...shared, due: e.target.value || undefined })} /></label>
    <label>收款卡（可选）<DestinationField accounts={accounts}
      value={shared.destination ?? (cards.size === 1 ? items[0].value.destination : '')}
      placeholder={cards.size > 1 ? '多张卡，选卡统一' : undefined}
      onChange={destination => change({ ...shared, destination })} /></label>
    <div className="wide monthly-secondary">
      {mixed ? '当前按各笔规则计算，选择后可统一设置。' : '仅应用到本图，单独调整的字段不受影响。'}
    </div>
  </section>;
}

export function Schedule({ row, checked, accounts, update }: {
  row: Draft; checked: Checked; accounts: string[]; update: (patch: Partial<Draft>) => void;
}) {
  const [open, setOpen] = useState(false);
  const { value, rule } = checked;
  const manual = row.destinationEdited || row.due;
  const fields = <>
    <label>预计回款日<Input type="date" min={row.date} value={value.due}
      onChange={e => update({ due: e.target.value || undefined })} /></label>
    <label>收款卡（可选）<DestinationField accounts={accounts} value={value.destination}
      onChange={destination => update({ destination, destinationEdited: true })} /></label>
    {(rule || (row.shared && manual)) && <Flex className="wide return-rule-note" align="center" wrap gap={6}>
      {rule && <span>匹配「{rule.keyword}」· 消费后 {rule.days} 天</span>}
      {row.shared && manual
        ? <Button type="link" size="small" onClick={() => update({ due: undefined, destinationEdited: false, destination: '' })}>跟随本图</Button>
        : rule && <>
          {rule.destination && value.destination !== rule.destination && <Button type="link" size="small"
            onClick={() => update({ destination: rule.destination, destinationEdited: true })}>使用规则收款卡</Button>}
          {row.due && <Button type="link" size="small" onClick={() => update({ due: undefined })}>按规则重算日期</Button>}
        </>}
    </Flex>}
  </>;
  if (!row.shared) return fields;
  return <>
    <button type="button" className="wide return-schedule" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span>{value.due || '日期待填'} · {value.destination || '未指定收款卡'}</span>
      <span>{open ? '收起' : manual ? '已单独调整' : '单独调整'}</span>
    </button>
    {open && fields}
  </>;
}
