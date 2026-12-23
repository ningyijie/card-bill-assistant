import { useState } from 'react';
import { AutoComplete, Button, Flex, Input, InputNumber } from 'antd';
import { DownOutlined } from '../../skins/icons';
import { normal, type BatchReturn, type Draft, type SharedReturn, type preview } from './ledger';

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

export function BatchSchedule({ accounts, defaults, schedule, hasRules, change }: {
  accounts: string[]; defaults: BatchReturn; schedule?: BatchReturn; hasRules: boolean;
  change: (next?: BatchReturn) => void;
}) {
  const value = schedule ?? defaults;
  const fixed = value.due !== undefined;
  return <section className="return-batch" aria-label="本批回款设置">
    <div className="return-batch-field">
      <Flex align="center" justify="space-between" wrap>
        <span>回款时间</span>
        <Button type="link" size="small" onClick={() => change({ ...value, due: fixed ? undefined : '' })}>
          {fixed ? '按天数' : '指定日期'}
        </Button>
      </Flex>
      {fixed ? <Input type="date" aria-label="本批回款日" value={value.due}
        onChange={e => change({ ...value, due: e.target.value })} />
        : <InputNumber aria-label="默认回款天数" prefix="消费后" suffix="天" controls={false}
          min={0} max={3650} precision={0} inputMode="numeric" value={value.days}
          onChange={n => change({ ...value, days: n ?? 0 })} />}
    </div>
    <label className="return-batch-field">本批收款卡（可选）
      <DestinationField accounts={accounts} value={value.destination} onChange={destination => change({ ...value, destination })} />
    </label>
    {(hasRules || schedule) && <Flex className="monthly-secondary" align="center" justify="space-between" gap={4} wrap>
      <span>{!schedule ? '标题规则优先，修改上方任一项后整批统一。'
        : value.due === '' ? '请选择本批共同的回款日。' : '整批生效，含追加截图。单独调整的除外。'}</span>
      <Button size="small" type="link" onClick={() => change(schedule ? undefined : defaults)}>
        {schedule ? '恢复默认' : '整批统一'}
      </Button>
    </Flex>}
  </section>;
}

export function SharedSchedule({ page, items, accounts, uniform, change }: {
  page: number; items: Checked[]; accounts: string[]; uniform: boolean; change: (value: SharedReturn) => void;
}) {
  const [open, setOpen] = useState(false);
  const shared = items[0].value.shared!;
  const custom = !!shared.due || shared.destination !== undefined;
  const title = '第 ' + page + ' 张 · ' + items.length + ' 笔';
  if (uniform && !custom && !open) return <button type="button" className="return-schedule" onClick={() => setOpen(true)}>
    <span>{title}</span><span>单独设置此图</span>
  </button>;
  const cards = new Set(items.map(({ value }) => normal(value.destination)));
  const dates = new Set(items.map(({ value }) => value.due));
  const mixed = (dates.size > 1 && !shared.due) || (cards.size > 1 && shared.destination === undefined);
  return <section className="return-draft return-shared" aria-label={'第 ' + page + ' 张回款设置'}>
    <Flex className="wide" align="center" justify="space-between" wrap gap={4}>
      <strong>{title}回款设置</strong>
      {(custom || uniform) && <Button type="link" size="small" onClick={() => {
        setOpen(false);
        if (custom) change({});
      }}>{!uniform ? '恢复自动' : custom ? '跟随本批' : '收起'}</Button>}
    </Flex>
    <label>预计回款日<Input type="date" min={items.map(item => item.value.date).sort().at(-1)}
      value={shared.due ?? (dates.size === 1 ? items[0].value.due : '')}
      onChange={e => change({ ...shared, due: e.target.value || undefined })} /></label>
    <label>收款卡（可选）<DestinationField accounts={accounts}
      value={shared.destination ?? (cards.size === 1 ? items[0].value.destination : '')}
      placeholder={cards.size > 1 ? '多张卡，选卡统一' : undefined}
      onChange={destination => change({ ...shared, destination })} /></label>
    <div className="wide monthly-secondary">
      {mixed ? '本图各笔设置不同，可在这里统一。' : '仅应用到本图，单独调整的字段不受影响。'}
    </div>
  </section>;
}

export function Schedule({ row, checked, accounts, uniform, update }: {
  row: Draft; checked: Checked; accounts: string[]; uniform: boolean; update: (patch: Partial<Draft>) => void;
}) {
  const [open, setOpen] = useState(false);
  const { value } = checked;
  const rule = uniform ? undefined : checked.rule;
  const manual = row.destinationEdited || row.due;
  const canReset = (row.shared || uniform) && manual;
  const fields = <>
    <label>预计回款日<Input type="date" min={row.date} value={value.due}
      onChange={e => update({ due: e.target.value || undefined })} /></label>
    <label>收款卡（可选）<DestinationField accounts={accounts} value={value.destination}
      onChange={destination => update({ destination, destinationEdited: true })} /></label>
    {(rule || canReset) && <Flex className="wide return-rule-note" align="center" wrap gap={6}>
      {rule && <span>匹配「{rule.keyword}」· 消费后 {rule.days} 天</span>}
      {canReset
        ? <Button type="link" size="small" onClick={() => update({ due: undefined, destinationEdited: false, destination: '' })}>
          {row.shared ? '跟随本图' : '跟随本批'}
        </Button>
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
