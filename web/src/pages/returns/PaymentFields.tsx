import { Input, InputNumber, Select } from 'antd';
import { basisLabels, money, type Basis, type Draft, type ReturnDefault } from './ledger';

const options = Object.entries(basisLabels).map(([value, label]) => ({ value, label }));
export function DefaultPayment({ batch, value, change }: {
  batch?: boolean; value: ReturnDefault; change: (mode: ReturnDefault) => void;
}) {
  return <div className="wide return-payment-default">
    <label>{batch ? '本批回款方式' : '默认回款方式'}
      <Select value={value.basis ?? 'auto'} options={[
        { value: 'auto', label: batch ? '跟随规则或自动判断' : '自动判断' }, ...options,
      ]} onChange={mode => change({ basis: mode === 'auto' ? undefined : mode as Basis, customExpected: undefined })} />
    </label>
    {value.basis === 'custom' ? <label>每笔应回金额
      <InputNumber prefix="¥" inputMode="decimal" min={0} max={21474836.47} precision={2} controls={false}
        value={value.customExpected ? value.customExpected / 100 : null}
        onChange={v => change({ basis: 'custom', customExpected: Math.round(Number(v) * 100) })} />
    </label> : <span className="monthly-secondary">{value.basis === 'paid' ? '按扣款金额登记，优惠单独统计。'
      : '有支付优惠按原价回款，缺少原价时按实付。'}</span>}
  </div>;
}

export function PaymentFields({ row, basis, expected, cards, update }: {
  row: Draft; basis: Basis; expected: number; cards: string[]; update: (patch: Partial<Draft>) => void;
}) {
  const discount = (row.gross ?? row.amount) - row.amount;
  return <details className="wide return-payment" open={row.gross !== undefined || row.basis === 'custom'}>
    <summary>{discount > 0 ? (row.discountLabel || '支付优惠') + ' ' + money(discount) : '订单原价与支付优惠'} · {basisLabels[basis]}回款</summary>
    <div className="return-payment-fields">
      <label>订单原价
        <InputNumber prefix="¥" inputMode="decimal" placeholder="同实付" min={0} max={21474836.47} precision={2} controls={false}
          value={row.gross ? row.gross / 100 : null} status={discount < 0 ? 'error' : undefined}
          onChange={v => update({ gross: v == null ? undefined : Math.round(v * 100) })} />
      </label>
      <label>本笔回款方式
        <Select value={basis} options={options} onChange={v => update({ basis: v as Basis, expected: v === 'custom' ? expected : undefined })} />
      </label>
      {discount > 0 && <>
        <label>优惠名称<Input maxLength={32} placeholder="红包、立减金等" value={row.discountLabel ?? ''}
          onChange={e => update({ discountLabel: e.target.value })} /></label>
        <label>计入本月实省<Select value={row.saving ?? 'auto'} onChange={saving => update({ saving })}
          options={[{ value: 'auto', label: '自动去重' }, { value: 'include', label: '确认单独计入' }, { value: 'exclude', label: '不计入' }]} /></label>
      </>}
      <div className="wide monthly-secondary">{discount < 0 ? '订单原价不能低于实付' : '预计净收益 ' + money(expected - row.amount)}
        {discount > 0 && row.saving !== 'exclude' && <div>{cards.includes(row.source)
          ? '优惠归属 · ' + row.source : row.source ? '未关联信用卡，优惠仅在回款中统计' : '请选择对应消费卡以归入每卡实省'}</div>}
      </div>
    </div>
  </details>;
}
