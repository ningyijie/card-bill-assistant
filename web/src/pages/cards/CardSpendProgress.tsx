import { useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Flex, InputNumber, Modal, Spin, Tag, Typography } from 'antd';
import { api } from '../../api/client';
import type { CardSpendProgress as Progress, CardSpendProgressResponse } from '../../api/types';
import { formatMoney } from '../../lib/money';
import { spendBasisLabels } from './CardSpendRules';

type Period = Progress['periods'][number];

function AnnualFeeEligibility({ annualFee }: { annualFee: NonNullable<CardSpendProgressResponse['annualFee']> }) {
  const { met, points, spend } = annualFee;
  const estimatedMet = spend !== null && spend.estimated >= spend.required;
  const formatPoints = (quantity: number) => quantity.toLocaleString('zh-CN');
  return (
    <Card size="small" title="年费减免条件">
      <Flex vertical gap={8}>
        <Flex wrap gap={8} align="center">
          <Tag color={met ? 'green' : estimatedMet ? 'blue' : undefined}>
            {met ? '已满足年费减免条件' : estimatedMet ? '估算已达标' : '待达标'}
          </Tag>
          {points && <Typography.Text type="secondary">满足下面任意一项即可</Typography.Text>}
        </Flex>
        {points && (
          <div>
            <Typography.Text strong>积分兑换 </Typography.Text>
            {points.target !== null && <span>需 {formatPoints(points.target)} 积分 · </span>}
            {points.expired ? '兑换已截止'
              : points.met ? '积分门槛已达到'
                : points.remaining === null ? '待填写积分'
                  : `还差 ${formatPoints(points.remaining)} 积分`}
            {points.deadline && <Typography.Text type="secondary"> · 截止 {points.deadline}</Typography.Text>}
          </div>
        )}
        <div><Typography.Text strong>消费达标 </Typography.Text>{spend?.name ?? '待关联消费规则'}</div>
        {spend && <Flex wrap gap={8}>
          <Tag color="blue">账单估算最长连续 {spend.estimated}/{spend.required} 期{met && estimatedMet && ' · 估算已达标'}</Tag>
          <Tag color={spend.met ? 'green' : undefined}>
            银行确认最长连续 {spend.confirmed}/{spend.required} 期{spend.met && ' · 已达标'}
          </Tag>
        </Flex>}
        <Typography.Text type="secondary">退款到账情况在「减免记录」中查看。</Typography.Text>
      </Flex>
    </Card>
  );
}

export function CardSpendProgress({ cardId, cardLabel, onClose }: { cardId: number; cardLabel?: string; onClose: () => void }) {
  const path = `/api/cards/${cardId}/spend-progress`;
  const [data, setData] = useState<CardSpendProgressResponse | null>(null);
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [editing, setEditing] = useState<{
    ruleId: string; period: Period; byCount: boolean; value: number | null;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [showAnnualFeeConfirmation, setShowAnnualFeeConfirmation] = useState(false);

  useEffect(() => {
    let active = true;
    setLoadError('');
    void api.get<CardSpendProgressResponse>(path).then(
      (items) => { if (active) setData(items); },
      (err: unknown) => { if (active) setLoadError(err instanceof Error ? err.message : '读取消费进度失败'); },
    );
    return () => { active = false; };
  }, [path, revision]);

  async function save(value: number | null) {
    if (!editing) return;
    setSaving(true);
    setSaveError('');
    try {
      const confirmation = editing.byCount ? { count: value } : { amount: value };
      await api.put(`${path}/${editing.ruleId}`, { periodKey: editing.period.key, ...confirmation });
      setEditing(null);
      setRevision((value) => value + 1);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存银行确认失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open title={data?.annualFee ? '年费达标进度' : '消费达标进度'} width={720} footer={null} onCancel={onClose}>
      <Flex vertical gap={12} style={{ maxHeight: '70vh', overflowY: 'auto' }}>
        {cardLabel && <Typography.Text strong>{cardLabel}</Typography.Text>}
        <Typography.Text type="secondary">
          已核对的未出账截图按交易日估算，账单月仅预估当前未出账期。正式账单按银行账期统计，最终资格以银行为准。
        </Typography.Text>
        {loadError && <Alert type="error" title={loadError}
          action={<Button size="small" onClick={() => setRevision((value) => value + 1)}>重试</Button>} />}
        {saveError && <Alert type="error" title={saveError} />}
        {data === null && !loadError && <Spin />}
        {data?.annualFee && <AnnualFeeEligibility annualFee={data.annualFee} />}
        {data?.tracks.length === 0 && !data.annualFee && <Empty description="暂无消费跟踪规则" />}
        {data?.tracks.map(({ rule, periods, bankStreak, estimatedStreak }) => {
          const isAnnualFee = rule.id === data.annualFee?.spend?.ruleId;
          const required = rule.consecutive ?? 1;
          const byCount = rule.metric === 'count';
          const target = byCount ? rule.count : rule.amount;
          const money = (amount: number) => formatMoney(amount, rule.currency);
          const display = (value: number) => byCount ? `${value} 笔` : money(value);
          const confirmLabel = byCount ? '银行确认笔数' : '银行确认金额';
          return (
            <Card key={rule.id} size="small" title={rule.name} extra={<Tag>{spendBasisLabels[rule.basis]}</Tag>}>
              <Flex vertical gap={10}>
                <Flex wrap gap={6} justify="space-between" align="center">
                  <Typography.Text strong>
                    {rule.ceiling ? '每期参考上限' : rule.basis === 'date_range' ? '累计目标' : '每期目标'} {display(target)}
                  </Typography.Text>
                  {isAnnualFee && <Button type="link" size="small" disabled={saving} aria-expanded={showAnnualFeeConfirmation}
                    onClick={() => {
                      if (showAnnualFeeConfirmation && editing?.ruleId === rule.id) setEditing(null);
                      setShowAnnualFeeConfirmation(!showAnnualFeeConfirmation);
                    }}>{showAnnualFeeConfirmation ? '收起银行确认编辑' : '编辑银行确认记录'}</Button>}
                </Flex>
                {rule.cashback && <Typography.Text>达标后次月返现 {rule.cashback.rate}%，最高 {money(rule.cashback.cap)}</Typography.Text>}
                {!isAnnualFee && required > 1 && (
                  <Flex wrap gap={8}>
                    <Tag color={bankStreak >= required ? 'green' : undefined}>银行确认最长连续 {bankStreak}/{required} 期</Tag>
                    {estimatedStreak > bankStreak && <Tag color="blue">含估算最长连续 {estimatedStreak}/{required} 期</Tag>}
                  </Flex>
                )}
                {[...periods].reverse().map((period) => {
                  const isEditing = editing?.ruleId === rule.id && editing.period.key === period.key;
                  const confirmed = byCount ? period.bankCount ?? null : period.bankAmount;
                  const estimate = byCount ? period.estimatedCount ?? null : period.estimatedAmount;
                  const remaining = isAnnualFee ? estimate === null ? null : Math.max(0, target - estimate) : period.remaining;
                  const canEdit = period.canConfirm && (!isAnnualFee || showAnnualFeeConfirmation);
                  return (
                    <Card key={period.key} size="small">
                      <Flex vertical gap={6}>
                        <Flex wrap gap={8} justify="space-between" align="center">
                          <Typography.Text strong>{period.label}</Typography.Text>
                          {canEdit && !isEditing && <Button type="link" size="small" disabled={saving}
                            onClick={() => {
                              setSaveError('');
                              setEditing({ ruleId: rule.id, period, byCount, value: confirmed });
                            }}>{byCount ? '确认笔数' : '确认金额'}</Button>}
                        </Flex>
                        {rule.basis === 'statement_month' && (
                          <Typography.Text type="secondary">{period.startsOn} 至 {period.endsOn}</Typography.Text>
                        )}
                        <Flex wrap gap={8}>
                          {estimate !== null && <Tag color="blue">账单估算 {display(estimate)}</Tag>}
                          {remaining === null
                            ? <Typography.Text type="secondary">
                              {period.canConfirm ? isAnnualFee ? '暂无账单明细' : '暂无账单明细或银行确认' : '尚未开始'}
                            </Typography.Text>
                            : <Typography.Text>
                              {rule.ceiling ? period.needsReview ? '流水已变化，请重新核对'
                                : remaining > 0 ? '剩余 ' + display(remaining)
                                  : (confirmed ?? estimate ?? 0) > target ? '已超出 ' + display((confirmed ?? estimate ?? 0) - target) : '已到上限'
                                : remaining > 0 ? `还差 ${display(remaining)}`
                                : isAnnualFee ? '估算达标' : confirmed !== null ? '银行确认已达标' : '估算已达标，待银行核对'}
                            </Typography.Text>}
                          {confirmed !== null && <Tag color={!isAnnualFee || confirmed >= target ? 'green' : undefined}>
                            银行确认 {display(confirmed)}{period.confirmedOn && ` · ${period.confirmedOn}`}
                          </Tag>}
                        </Flex>
                        {byCount && period.lastTransactionOn && (
                          <Typography.Text type="secondary">最近一笔已导入交易 {period.lastTransactionOn}</Typography.Text>
                        )}
                        {isEditing && (
                          <Flex wrap gap={8}>
                            <InputNumber aria-label={`${period.label} ${confirmLabel}`} value={editing.value}
                              min={0} max={byCount ? 100_000 : 999_999_999.99} precision={byCount ? 0 : 2} disabled={saving}
                              placeholder={confirmLabel} style={{ width: 152 }}
                              onChange={(value) => setEditing({ ...editing, value })} />
                            <Button type="primary" loading={saving} disabled={editing.value === null}
                              onClick={() => void save(editing.value)}>保存</Button>
                            {confirmed !== null && <Button disabled={saving} onClick={() => void save(null)}>清除确认</Button>}
                            <Button disabled={saving} onClick={() => setEditing(null)}>取消</Button>
                          </Flex>
                        )}
                      </Flex>
                    </Card>
                  );
                })}
              </Flex>
            </Card>
          );
        })}
      </Flex>
    </Modal>
  );
}
