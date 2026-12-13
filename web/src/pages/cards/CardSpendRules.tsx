import { Button, Card, Checkbox, Col, Collapse, DatePicker, Flex, Form, Input, InputNumber, Row, Segmented, Select } from 'antd';
import dayjs from 'dayjs';
import type { CardSpendBasis, CardSpendRule, CardSpendRuleFields } from '../../api/types';

export const spendBasisLabels: Record<CardSpendBasis, string> = {
  statement_month: '账单月',
  calendar_month: '自然月',
  date_range: '指定日期范围',
};

export function createCardSpendRuleId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function CardSpendRuleEditor({ rule, onChange, annualFee = false, draft = false }: {
  rule: CardSpendRule;
  onChange: (rule: CardSpendRule) => void;
  annualFee?: boolean;
  draft?: boolean;
}) {
  const update = (patch: Partial<CardSpendRuleFields>) => onChange({ ...rule, ...patch });
  const byCount = rule.metric === 'count';
  const target = byCount ? rule.count : rule.amount;
  const cashback = rule.cashback;
  const ceiling = rule.ceiling;
  const changePurpose = (purpose: string) => {
    if (purpose === 'minimum') return update({ ceiling: undefined });
    if (byCount || range || cashback || annualFee) return;
    update({ ceiling: { warnAt: 90, notifyFull: true, showAmounts: false }, consecutive: 1,
      start: rule.start || dayjs().format('YYYY-MM'), name: rule.name.trim() || '积分奖励上限' });
  };
  const range = rule.basis === 'date_range';
  const format = range ? 'YYYY-MM-DD' : 'YYYY-MM';
  const changeMetric = (metric: 'amount' | 'count') => {
    if (metric === 'count' && rule.metric !== 'count') {
      const { amount, ...fields } = rule;
      onChange({ ...fields, currency: /^[A-Z]{3}$/.test(rule.currency) ? rule.currency : 'CNY', metric, count: 0 });
    } else if (metric === 'amount' && rule.metric === 'count') {
      const { count, ...fields } = rule;
      onChange({ ...fields, metric, amount: 0 });
    }
  };
  const details = (
    <Row gutter={12}>
      <Col xs={24} sm={12}>
        <Form.Item label="跟踪名称" htmlFor={`name-${rule.id}`} required={!draft && !annualFee}>
          <Input id={`name-${rule.id}`} value={rule.name} maxLength={48} placeholder="如 优享白年费返还"
            onChange={(event) => update({ name: event.target.value })} />
        </Form.Item>
      </Col>
      {!ceiling && <Col xs={12} sm={6}>
        <Form.Item label="统计方式" htmlFor={`metric-${rule.id}`}>
          <Select id={`metric-${rule.id}`} value={rule.metric ?? 'amount'}
            options={[{ value: 'amount', label: '消费金额' }, { value: 'count', label: '消费笔数' }]}
            onChange={changeMetric} />
        </Form.Item>
      </Col>}
      {(!byCount || cashback) && (
        <Col xs={12} sm={6}>
          <Form.Item label={byCount ? '返现币种' : '统计币种'} htmlFor={`currency-${rule.id}`} required={!draft && !annualFee}>
            <Input id={`currency-${rule.id}`} value={rule.currency} maxLength={3}
              onChange={(event) => update({ currency: event.target.value.toUpperCase() })} />
          </Form.Item>
        </Col>
      )}
      {!range && (
        <Col xs={24} sm={12}>
          <Form.Item label="截止月份（可选）" htmlFor={`end-${rule.id}`}>
            <DatePicker id={`end-${rule.id}`} picker="month" format={format}
              style={{ width: '100%' }} value={rule.end ? dayjs(rule.end) : null}
              onChange={(date) => update({ end: date?.format(format) })} />
          </Form.Item>
        </Col>
      )}
      {!ceiling && (!annualFee || cashback) && (
        <Col span={24}>
          <Form.Item>
            <Checkbox checked={Boolean(cashback)} onChange={(event) => update({
              cashback: event.target.checked ? { rate: 0, cap: 0 } : undefined,
              ...(byCount && !/^[A-Z]{3}$/.test(rule.currency) ? { currency: 'CNY' } : {}),
            })}>记录达标后的次月返现</Checkbox>
          </Form.Item>
        </Col>
      )}
      {cashback && (
        <>
          <Col xs={12}>
            <Form.Item label="次月返现比例" htmlFor={`cashback-rate-${rule.id}`} required>
              <InputNumber id={`cashback-rate-${rule.id}`} min={0.01} max={100} precision={2} suffix="%"
                style={{ width: '100%' }} value={cashback.rate || null}
                onChange={(rate) => update({ cashback: { ...cashback, rate: rate ?? 0 } })} />
            </Form.Item>
          </Col>
          <Col xs={12}>
            <Form.Item label="次月返现上限" htmlFor={`cashback-cap-${rule.id}`} required>
              <InputNumber id={`cashback-cap-${rule.id}`} min={0.01} max={999_999_999.99} precision={2} suffix={rule.currency}
                style={{ width: '100%' }} value={cashback.cap || null}
                onChange={(cap) => update({ cashback: { ...cashback, cap: cap ?? 0 } })} />
            </Form.Item>
          </Col>
        </>
      )}
    </Row>
  );

  return (
    <>
      {!annualFee && <Form.Item label="跟踪用途" extra={!ceiling && (range || byCount || cashback)
        ? '封顶仅支持按月统计金额，需关闭次月返现。' : ceiling ? '只提醒剩余空间和到顶换卡，不在月底催达标。' : undefined}>
        <Segmented block value={ceiling ? 'ceiling' : 'minimum'} onChange={changePurpose}
          options={[{ value: 'minimum', label: '消费达标' },
            { value: 'ceiling', label: '奖励封顶', disabled: range || byCount || !!cashback }]} />
      </Form.Item>}
      <Row gutter={12}>
        <Col xs={12} sm={6}>
          <Form.Item label="统计周期" htmlFor={`basis-${rule.id}`}>
            <Select id={`basis-${rule.id}`} value={rule.basis}
              options={Object.entries(spendBasisLabels).filter(([key]) => !ceiling || key !== 'date_range').map(([value, label]) => ({ value, label }))}
              onChange={(basis: CardSpendBasis) => update({
                basis,
                ...(range !== (basis === 'date_range') ? { start: '', end: undefined } : {}),
              })} />
          </Form.Item>
        </Col>
        <Col xs={12} sm={6}>
          <Form.Item label={ceiling ? '每期参考上限' : byCount ? '目标消费笔数' : range ? '目标消费金额'
            : annualFee && rule.basis === 'calendar_month' ? '每月消费金额' : '每期目标金额'}
            htmlFor={`amount-${rule.id}`} required={!draft}>
            <InputNumber id={`amount-${rule.id}`} min={byCount ? 1 : 0.01}
              max={byCount ? 100_000 : 999_999_999.99} precision={byCount ? 0 : 2}
              suffix={byCount ? '笔' : rule.currency === 'CNY' ? '元' : rule.currency}
              style={{ width: '100%' }} value={target || null}
              onChange={(value) => onChange(byCount ? { ...rule, count: value ?? 0 } : { ...rule, amount: value ?? 0 })} />
          </Form.Item>
        </Col>
        {!range && !ceiling && (
          <Col xs={12} sm={6}>
            <Form.Item label={annualFee && rule.basis === 'calendar_month' ? '连续月数' : '连续达标期数'}
              htmlFor={`consecutive-${rule.id}`}>
              <InputNumber id={`consecutive-${rule.id}`} min={1} max={24} precision={0}
                style={{ width: '100%' }} value={rule.consecutive ?? 1}
                onChange={(consecutive) => update({ consecutive: consecutive ?? 1 })} />
            </Form.Item>
          </Col>
        )}
        <Col xs={12} sm={6}>
          <Form.Item label={range ? '开始日期' : rule.basis === 'statement_month' ? '首个账单月' : '开始月份'}
            htmlFor={`start-${rule.id}`} required={!draft}>
            <DatePicker id={`start-${rule.id}`} picker={range ? 'date' : 'month'} format={format}
              placeholder={range ? '选择开始日期' : '选择开始月份'}
              style={{ width: '100%' }} value={rule.start ? dayjs(rule.start) : null}
              onChange={(date) => update({ start: date?.format(format) ?? '' })} />
          </Form.Item>
        </Col>
        {range && (
          <Col xs={24} sm={6}>
            <Form.Item label="截止日期" htmlFor={`end-${rule.id}`} required={!draft}>
              <DatePicker id={`end-${rule.id}`} format={format}
                style={{ width: '100%' }} value={rule.end ? dayjs(rule.end) : null}
                onChange={(date) => update({ end: date?.format(format) })} />
            </Form.Item>
          </Col>
        )}
      </Row>
      {annualFee || ceiling ? (
        <Collapse ghost size="small" items={[{ key: 'details', label: '更多消费设置', children: details }]} />
      ) : details}
      {ceiling && <Flex vertical gap={8}>
        <Checkbox checked={rule.monthlyReminder !== false}
          onChange={(e) => update({ monthlyReminder: e.target.checked ? undefined : false })}>开启封顶提醒</Checkbox>
        {rule.monthlyReminder !== false && <>
          <Flex align="center" wrap gap={8}>
            <Checkbox checked={ceiling.warnAt !== null} onChange={(e) => update({ ceiling: {
              ...ceiling, warnAt: e.target.checked ? 90 : null } })}>接近上限时预警</Checkbox>
            {ceiling.warnAt !== null && <InputNumber aria-label="预警比例" min={1} max={99} precision={0} suffix="%"
              value={ceiling.warnAt} onChange={(n) => update({ ceiling: { ...ceiling, warnAt: n ?? 90 } })} />}
          </Flex>
          <Checkbox checked={ceiling.notifyFull} onChange={(e) => update({ ceiling: {
            ...ceiling, notifyFull: e.target.checked } })}>达到上限时提醒换卡</Checkbox>
          <Checkbox checked={ceiling.showAmounts} onChange={(e) => update({ ceiling: {
            ...ceiling, showAmounts: e.target.checked } })}>推送包含卡尾和余量</Checkbox>
        </>}
      </Flex>}
      {!annualFee && !range && !ceiling && <Checkbox checked={rule.monthlyReminder !== false}
        onChange={(event) => update({ monthlyReminder: event.target.checked ? undefined : false })}>
        {rule.basis === 'statement_month' ? '出账日' : '月底'}前 3 天起，未达标或缺少明细时提醒一次
      </Checkbox>}
    </>
  );
}

export function CardSpendRules({ rules, currency, canAdd, onChange }: {
  rules: CardSpendRule[];
  currency?: string;
  canAdd: boolean;
  onChange: (rules: CardSpendRule[]) => void;
}) {
  function addRule() {
    onChange([...rules, { id: createCardSpendRuleId(), name: '', basis: 'statement_month', amount: 0,
      currency: currency || 'CNY', start: '', consecutive: 1 }]);
  }

  return (
    <Flex vertical gap={12}>
      {rules.map((rule) => (
        <Card key={rule.id} size="small" title={rule.name.trim() || '消费跟踪规则'}
          extra={<Button danger type="text" size="small" onClick={() => onChange(rules.filter((item) => item.id !== rule.id))}>移除</Button>}>
          <CardSpendRuleEditor rule={rule} onChange={(next) => onChange(rules.map((item) => item.id === rule.id ? next : item))} />
        </Card>
      ))}
      <Button type="dashed" block disabled={!canAdd} onClick={addRule}>添加消费跟踪规则</Button>
    </Flex>
  );
}
