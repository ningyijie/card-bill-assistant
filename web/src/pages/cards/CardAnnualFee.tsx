import { Button, Card, Checkbox, Col, Collapse, ConfigProvider, DatePicker, Flex, Form, Input, InputNumber, Row, Select, Space, Typography } from 'antd';
import dayjs from 'dayjs';
import type { ReactNode } from 'react';
import type { AnnualFeeSettlement, CardAnnualFeePolicy, CardSpendRule } from '../../api/types';
import { formatMoney } from '../../lib/money';
import { CardSpendRuleEditor, CardSpendRules, createCardSpendRuleId, spendBasisLabels } from './CardSpendRules';

const charges = {
  annual: '按年收取',
  firstYearFree: '首年免，之后按年收取',
  free: '长期免年费',
  other: '其他收费方式',
} as const;

const waivers = {
  none: '无减免条件',
  count: '刷满次数免年费',
  points: '积分抵扣',
  either: '刷卡次数或积分（二选一）',
  spend: '消费金额达标',
  spend_or_points: '积分抵扣或消费达标（任选其一）',
  other: '其他减免条件',
} as const;

const feeEditorTheme = { token: { motion: false } };

export const annualFeeSettlementLabels: Record<AnnualFeeSettlement, string> = {
  automatic: '满足条件自动减免',
  automaticRefund: '先扣费，银行自动退回',
  apply: '先扣费，需申请退回',
  none: '不支持减免',
};

export async function validateAnnualFeePolicy(_: unknown, policy?: CardAnnualFeePolicy | null) {
  if (policy?.currency && !/^[A-Z]{3}$/.test(policy.currency)) throw new Error('币种应为 3 位字母，如 CNY');
  for (const rule of policy?.spendRules ?? []) {
    const validTarget = rule.metric === 'count' ? Number.isInteger(rule.count) && rule.count > 0 : rule.amount >= 0.01;
    if (!validTarget) throw new Error(rule.metric === 'count' ? '请填写目标消费笔数' : '请填写目标消费金额');
    if (!rule.start || (rule.basis === 'date_range' && !rule.end)) throw new Error('请选择消费跟踪的统计时间');
    if (!rule.name.trim() || !/^[A-Z]{3}$/.test(rule.currency)) throw new Error('请填写消费跟踪规则名称和币种');
    if (rule.cashback && (rule.cashback.rate < 0.01 || rule.cashback.rate > 100 || rule.cashback.cap < 0.01)) {
      throw new Error('请填写有效的返现比例和返现上限');
    }
    if (rule.end && rule.end < rule.start) throw new Error('消费跟踪的截止时间不能早于开始时间');
  }
}

export function CardAnnualFeeFields({ id, value, onChange, chargeDate, showTracking }: {
  showTracking?: boolean;
  id?: string;
  value?: CardAnnualFeePolicy | null;
  onChange?: (value: CardAnnualFeePolicy | null) => void;
  chargeDate?: ReactNode;
}) {
  const policy: CardAnnualFeePolicy = value ?? {};
  const { waiver } = policy;
  const showCount = waiver === 'count' || waiver === 'either';
  const showPoints = waiver === 'points' || waiver === 'either' || waiver === 'spend_or_points';
  const showSpend = waiver === 'spend' || waiver === 'spend_or_points';
  const rules = policy.spendRules ?? [];
  const annualRule = showSpend ? rules.find((rule) => rule.id === policy.annualFeeSpendRuleId) : undefined;
  const otherRules = rules.filter((rule) => rule.id !== annualRule?.id);
  const canAddRule = rules.length < 12;
  const currency = policy.currency?.match(/^[A-Z]{3}$/)?.[0] ?? 'CNY';
  const draftRule: CardSpendRule = {
    id: 'annual-fee-new', name: '年费消费达标', basis: 'calendar_month', amount: 0,
    start: '', consecutive: 1, currency,
  };

  const update = (fields: Partial<CardAnnualFeePolicy>) => {
    const next = { ...policy, ...fields };
    onChange?.(Object.values(next).some((entry) => entry !== undefined && entry !== '') ? next : null);
  };
  const updateAnnualRule = (rule: CardSpendRule) => {
    if (annualRule) {
      update({ spendRules: rules.map((item) => item.id === annualRule.id ? rule : item) });
    } else if (canAddRule) {
      const id = createCardSpendRuleId();
      update({ spendRules: [...rules, { ...rule, id }], annualFeeSpendRuleId: id });
    }
  };
  const updateOtherRules = (other: CardSpendRule[]) => {
    const next = [...other];
    if (annualRule) next.splice(rules.indexOf(annualRule), 0, annualRule);
    update({
      spendRules: next.length > 0 ? next : undefined,
      annualFeeSpendRuleId: next.some((rule) => rule.id === policy.annualFeeSpendRuleId)
        ? policy.annualFeeSpendRuleId : undefined,
    });
  };

  const countFields = (
    <Row gutter={12}>
      <Col xs={12} sm={8}>
        <Form.Item label="需刷次数" htmlFor="annual-fee-required-count">
          <InputNumber id="annual-fee-required-count" value={policy.requiredCount ?? null} min={1} max={100_000}
            precision={0} style={{ width: '100%' }} suffix="笔"
            onChange={(requiredCount) => update({ requiredCount: requiredCount ?? undefined })} />
        </Form.Item>
      </Col>
      <Col xs={12} sm={8}>
        <Form.Item label="银行已确认次数" htmlFor="annual-fee-confirmed-count">
          <InputNumber id="annual-fee-confirmed-count" value={policy.confirmedCount ?? null} min={0} max={100_000}
            precision={0} style={{ width: '100%' }} placeholder="未核对" suffix="笔"
            onChange={(confirmedCount) => update({ confirmedCount: confirmedCount ?? undefined })} />
        </Form.Item>
      </Col>
      <Col xs={24} sm={8}>
        <Form.Item label="本期刷卡截止日" htmlFor="annual-fee-cycle-end">
          <DatePicker id="annual-fee-cycle-end" value={policy.cycleEnd ? dayjs(policy.cycleEnd) : null}
            style={{ width: '100%' }} format="YYYY-MM-DD"
            onChange={(date) => {
              const cycleEnd = date?.format('YYYY-MM-DD');
              const today = dayjs().format('YYYY-MM-DD');
              const newCycle = policy.cycleEnd && policy.cycleEnd < today && cycleEnd && cycleEnd >= today;
              update({ cycleEnd, ...(newCycle ? { confirmedCount: undefined } : {}) });
            }} />
        </Form.Item>
      </Col>
    </Row>
  );
  const pointsFields = (
    <Row gutter={12}>
      <Col xs={12} sm={8}>
        <Form.Item label="所需积分" htmlFor="annual-fee-required-points">
          <InputNumber id="annual-fee-required-points" value={policy.requiredPoints ?? null} min={1} max={1_000_000_000}
            precision={0} style={{ width: '100%' }} onChange={(requiredPoints) => update({ requiredPoints: requiredPoints ?? undefined })} />
        </Form.Item>
      </Col>
      <Col xs={12} sm={8}>
        <Form.Item label="当前可用积分" htmlFor="annual-fee-available-points">
          <InputNumber id="annual-fee-available-points" value={policy.availablePoints ?? null} min={0} max={1_000_000_000}
            precision={0} style={{ width: '100%' }} placeholder="未核对"
            onChange={(availablePoints) => update({ availablePoints: availablePoints ?? undefined })} />
        </Form.Item>
      </Col>
      {(waiver === 'spend_or_points' || policy.pointsDeadline) && (
        <Col xs={24} sm={8}>
          <Form.Item label="积分兑换截止日" htmlFor="annual-fee-points-deadline">
            <DatePicker id="annual-fee-points-deadline" value={policy.pointsDeadline ? dayjs(policy.pointsDeadline) : null}
              style={{ width: '100%' }} format="YYYY-MM-DD"
              onChange={(date) => update({ pointsDeadline: date?.format('YYYY-MM-DD') })} />
          </Form.Item>
        </Col>
      )}
    </Row>
  );

  return (
    <ConfigProvider theme={feeEditorTheme}>
      <Flex id={id} vertical gap={12} className="cards-annual-fee-editor">
        <div>
          <Row gutter={12}>
            <Col xs={chargeDate ? 12 : 24} sm={chargeDate ? 8 : 12}>
              <Form.Item label="收费方式" htmlFor="annual-fee-charge">
                <Select<CardAnnualFeePolicy['charge']> id="annual-fee-charge" value={policy.charge} placeholder="未设置" allowClear
                  options={Object.entries(charges).map(([key, label]) => ({ value: key as keyof typeof charges, label }))}
                  onChange={(charge) => update({ charge })} />
              </Form.Item>
            </Col>
            {chargeDate && <Col xs={12} sm={8}>{chargeDate}</Col>}
            <Col xs={24} sm={chargeDate ? 8 : 12}>
              <Form.Item label="标准年费" htmlFor="annual-fee-amount">
                <Space.Compact block>
                  <InputNumber id="annual-fee-amount" value={policy.amount ?? null} min={0} max={999_999_999.99}
                    precision={2} style={{ width: '100%' }} onChange={(amount) => update({ amount: amount ?? undefined })} />
                  <Input id="annual-fee-currency" aria-label="币种" value={policy.currency ?? ''} maxLength={3} placeholder="币种"
                    className="cards-annual-fee-currency"
                    onChange={(event) => update({ currency: event.target.value.trim().toUpperCase() || undefined })} />
                </Space.Compact>
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item label="减免条件" htmlFor="annual-fee-waiver">
                <Select<CardAnnualFeePolicy['waiver']> id="annual-fee-waiver" value={waiver} placeholder="未设置" allowClear
                  options={Object.entries(waivers).map(([key, label]) => ({ value: key as keyof typeof waivers, label }))}
                  onChange={(waiver) => update({ waiver })} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item label="办理方式" htmlFor="annual-fee-settlement">
                <Select<AnnualFeeSettlement> id="annual-fee-settlement" value={policy.settlement} placeholder="未设置" allowClear
                  options={Object.entries(annualFeeSettlementLabels).map(([value, label]) => ({ value, label }))}
                  onChange={(settlement) => update({ settlement })} />
              </Form.Item>
            </Col>
          </Row>
          {(waiver === 'either' || waiver === 'spend_or_points') && (
            <Typography.Text type="secondary">满足以下任一条件即可减免。</Typography.Text>
          )}
        </div>
        {showCount && <Card size="small" title="刷卡次数">{countFields}</Card>}
        {showPoints && <Card size="small" title="积分抵扣">{pointsFields}</Card>}
        {showSpend && (
          <Card size="small" title="消费达标" extra={annualRule &&
            <Button size="small" type="text" onClick={() => update({
              annualFeeSpendRuleId: undefined,
              spendRules: otherRules.length ? otherRules : undefined,
            })}>移除消费条件</Button>}>
            {(annualRule || canAddRule) && (
              <CardSpendRuleEditor rule={annualRule ?? draftRule} annualFee draft={!annualRule} onChange={updateAnnualRule} />
            )}
            {otherRules.length > 0 && (
              <Collapse ghost size="small" items={[{ key: 'reuse', label: '关联已有消费规则', children: (
                <Form.Item label="用于减免年费的消费规则" htmlFor="annual-fee-spend-rule">
                  <Select id="annual-fee-spend-rule" value={policy.annualFeeSpendRuleId} allowClear
                    placeholder="从本卡的消费跟踪规则中选择"
                    options={rules.filter((rule) => !rule.ceiling).map((rule) => ({
                      value: rule.id, label: `${rule.name.trim() || '未命名规则'} · ${spendBasisLabels[rule.basis]}`,
                    }))}
                    onChange={(annualFeeSpendRuleId) => update({ annualFeeSpendRuleId })} />
                </Form.Item>
              ) }]} />
            )}
            {annualRule && annualRule.basis !== 'date_range' && policy.charge !== 'free' && (
              <Flex vertical gap={4}>
                <Checkbox checked={policy.monthlySpendReminder !== false}
                  onChange={(event) => update({ monthlySpendReminder: event.target.checked ? undefined : false })}>
                  {annualRule.basis === 'statement_month' ? '出账日前手机提醒' : '月底手机提醒'}
                </Checkbox>
                <Typography.Text type="secondary">{annualRule.basis === 'statement_month' ? '出账日' : '月底'}前 3 天起，通过已启用的通知渠道发送一次。</Typography.Text>
              </Flex>
            )}
          </Card>
        )}
        <Collapse size="small" defaultActiveKey={showTracking ? ['tracking'] : []} items={[
          { key: 'more', label: '补充年费信息', children: (
            <>
              {!showCount && (!waiver || policy.requiredCount != null || policy.confirmedCount != null || policy.cycleEnd) && countFields}
              {!showPoints && (!waiver || policy.requiredPoints != null || policy.availablePoints != null || policy.pointsDeadline) && pointsFields}
              <Form.Item label="规则备注" htmlFor="annual-fee-notes">
                <Input.TextArea id="annual-fee-notes" value={policy.notes ?? ''} maxLength={400} autoSize={{ minRows: 1, maxRows: 3 }}
                  placeholder="例如，仅指定渠道消费计入减免"
                  onChange={(event) => update({ notes: event.target.value || undefined })} />
              </Form.Item>
            </>
          ) },
          { key: 'tracking', label: '其他消费跟踪', children: (
            <CardSpendRules rules={otherRules} currency={currency} canAdd={canAddRule} onChange={updateOtherRules} />
          ) },
        ]} />
      </Flex>
    </ConfigProvider>
  );
}

export function CardAnnualFeeSummary({ policy, onEdit, onTrack, onSpendProgress }: {
  policy: CardAnnualFeePolicy;
  onEdit: () => void;
  onTrack?: () => void;
  onSpendProgress?: () => void;
}) {
  const expired = policy.cycleEnd && policy.cycleEnd < dayjs().format('YYYY-MM-DD');
  const hasSpendWaiver = policy.waiver === 'spend' || policy.waiver === 'spend_or_points';
  const spendRule = hasSpendWaiver ? policy.spendRules?.find((rule) => rule.id === policy.annualFeeSpendRuleId) : undefined;
  const pointsExpired = policy.waiver === 'spend_or_points' && policy.pointsDeadline
    && policy.pointsDeadline < dayjs().format('YYYY-MM-DD');
  const { requiredCount: count, confirmedCount, requiredPoints: points, availablePoints, amount, currency } = policy;
  const remainingCount = count != null && confirmedCount != null ? Math.max(0, count - confirmedCount) : null;
  const remainingPoints = points != null && availablePoints != null ? Math.max(0, points - availablePoints) : null;
  const labels = [
    policy.charge && (amount != null || policy.charge !== 'free') && charges[policy.charge],
    policy.waiver && waivers[policy.waiver],
    amount == null && currency && `币种 ${currency}`,
  ].filter(Boolean).join(' · ');
  const countStatus = expired ? '本期刷卡减免已截止'
    : count == null ? null : remainingCount == null ? `需刷 ${count} 笔 · 进度待核对`
      : remainingCount === 0 ? '刷卡次数已达标' : `还差 ${remainingCount} 笔`;
  const countText = [
    countStatus,
    confirmedCount != null && (count == null ? `银行已确认 ${confirmedCount} 笔` : `银行确认 ${confirmedCount}/${count} 笔`),
    policy.cycleEnd && `截止 ${policy.cycleEnd}`,
  ].filter(Boolean).join(' · ');
  const pointsText = points == null
    ? availablePoints == null ? null : `当前可用 ${availablePoints.toLocaleString('zh-CN')} 积分`
    : `需 ${points.toLocaleString('zh-CN')} 积分`;
  const feeText = amount != null && `标准年费 ${currency
    ? formatMoney(amount, currency)
    : amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return (
    <div className="cards-annual-fee-summary">
      <div className="cards-annual-fee-heading">
        <Typography.Text strong>{feeText || (policy.charge === 'free' ? charges.free : '年费与减免')}</Typography.Text>
        <div>
          <Button type="link" size="small" onClick={onEdit}>编辑年费</Button>
          {onTrack && <Button type="link" size="small" onClick={onTrack}>减免记录</Button>}
          {onSpendProgress && (hasSpendWaiver || Boolean(policy.spendRules?.length)) && (
            <Button type="link" size="small" onClick={onSpendProgress}>{hasSpendWaiver ? '年费达标进度' : '消费达标进度'}</Button>
          )}
        </div>
      </div>
      {labels && <Typography.Text type="secondary">{labels}</Typography.Text>}
      {policy.settlement && <div>{annualFeeSettlementLabels[policy.settlement]}</div>}
      {spendRule && spendRule.basis !== 'date_range' && (
        <div>连续 {spendRule.consecutive ?? 1} 个{spendBasisLabels[spendRule.basis]}，每月消费至少 {spendRule.metric === 'count'
          ? `${spendRule.count} 笔` : formatMoney(spendRule.amount, spendRule.currency)}</div>
      )}
      {countText && <div>{countText}</div>}
      {pointsText && (
        <div>
          {pointsText}
          {pointsExpired ? ' · 积分兑换已截止'
            : remainingPoints != null && (remainingPoints === 0 ? ' · 积分已足够，按银行要求办理抵扣'
            : ` · 还差 ${remainingPoints.toLocaleString('zh-CN')} 积分`)}
        </div>
      )}
      {policy.notes && <Typography.Text type="secondary">{policy.notes}</Typography.Text>}
    </div>
  );
}
