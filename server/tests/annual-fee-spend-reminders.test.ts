import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';

const db = vi.hoisted(() => ({
  card: { findMany: vi.fn() },
  billTransaction: { findMany: vi.fn() },
  cardSpendConfirmation: { findMany: vi.fn() },
}));

vi.mock('../src/lib/prisma', () => ({ prisma: db }));

import { collectAnnualFeeSpendReminderEvents } from '../src/modules/reminders/reminder.engine';

const rule = { id: 'a'.repeat(24), name: '年费消费达标', basis: 'calendar_month', currency: 'CNY',
  start: '2026-09', consecutive: 3, amount: 5000 };
const policy = { waiver: 'spend_or_points', annualFeeSpendRuleId: rule.id, spendRules: [rule], requiredPoints: 50_000 };
const card = { id: 2, bankName: '测试银行', nickname: '白金卡', cardLast4: '1234', annualFeePolicy: policy,
  statementDay: 15, businessPrimaryId: null, businessPrimary: null };
const monthEnd = fromYmd('2026-11-27');

function transaction(amount: number, description = '商户消费') {
  return { amount, description, currency: 'CNY', transactionDate: fromYmd('2026-11-23'), bill: { period: '2026-12' } };
}

beforeEach(() => {
  vi.resetAllMocks();
  db.card.findMany.mockResolvedValue([card]);
  db.billTransaction.findMany.mockResolvedValue([]);
  db.cardSpendConfirmation.findMany.mockResolvedValue([]);
});

describe('年费自然月消费推送', () => {
  it('月底前 3 天开始检查，按卡和自然月固定去重日期', async () => {
    await expect(collectAnnualFeeSpendReminderEvents(fromYmd('2026-11-26'))).resolves.toEqual([]);
    expect(db.card.findMany).not.toHaveBeenCalled();
    const [first] = await collectAnnualFeeSpendReminderEvents(monthEnd);
    const [last] = await collectAnnualFeeSpendReminderEvents(fromYmd('2026-11-30'));
    const [next] = await collectAnnualFeeSpendReminderEvents(fromYmd('2026-12-31'));
    expect(first).toMatchObject({ type: 'annual_fee_spend', refId: 2, title: '11月年费减免消费进度', fireDate: fromYmd('2026-11-01') });
    expect(first.body).toContain('本月进度待核对');
    expect(last.fireDate).toEqual(first.fireDate);
    expect(next.fireDate).toEqual(fromYmd('2026-12-01'));
  });

  it('按交易日估算自然月差额，并提示积分备选', async () => {
    db.card.findMany.mockResolvedValue([{ ...card, annualFeePolicy: { ...policy, availablePoints: 52_000 } }]);
    db.billTransaction.findMany.mockResolvedValue([transaction(4500), transaction(1000, '年费')]);
    const [event] = await collectAnnualFeeSpendReminderEvents(monthEnd);
    expect(event.body).toContain('测试银行 · 白金卡 · 尾号 1234');
    expect(event.body).toContain('本月账单估算 CNY ¥4,500.00，目标 CNY ¥5,000.00，还差 CNY ¥500.00');
    expect(event.body).toContain('银行确认最长连续 0/3 个月');
    expect(event.body).toContain('积分已足够抵扣');
    expect(event.body).not.toContain('计划内消费');
  });

  it('估算达标需核对，已有银行确认优先展示', async () => {
    db.billTransaction.findMany.mockResolvedValue([transaction(5800)]);
    const [estimated] = await collectAnnualFeeSpendReminderEvents(monthEnd);
    expect(estimated.body).toContain('本月账单估算 CNY ¥5,800.00，目标 CNY ¥5,000.00，已达标');
    expect(estimated.body).toContain('请在银行 App 核对本月有效消费');

    db.cardSpendConfirmation.findMany.mockResolvedValue([{ ruleId: rule.id, periodKey: 'calendar_month:2026-11:CNY', amount: 5000 }]);
    const [confirmed] = await collectAnnualFeeSpendReminderEvents(monthEnd);
    expect(confirmed.body).toContain('本月银行确认 CNY ¥5,000.00，目标 CNY ¥5,000.00，已达标');
    expect(confirmed.body).toContain('本月已计入连续达标');
  });

  it('连续消费按账单估算已达标时单列银行进度，并提示核对减免', async () => {
    db.billTransaction.findMany.mockResolvedValue([
      ...[9, 10, 11].map((month) => ({ ...transaction(5000), transactionDate: fromYmd(`2026-${String(month).padStart(2, '0')}-23`) })),
      { ...transaction(1000), transactionDate: fromYmd('2026-12-23') },
    ]);
    const [event] = await collectAnnualFeeSpendReminderEvents(fromYmd('2026-12-31'));
    expect(event.body).toContain('账单估算最长连续 3/3 个月，估算已达标。银行确认最长连续 0/3 个月');
    expect(event.body).toContain('请在银行 App 核对连续消费及年费减免进度');
    expect(event.body).not.toContain('计划内消费');
  });

  it('跳过关闭提醒、长期免年费、其他统计周期以及不在有效期内的规则', async () => {
    db.card.findMany.mockResolvedValue([
      { ...card, annualFeePolicy: { ...policy, monthlySpendReminder: false } },
      { ...card, annualFeePolicy: { ...policy, charge: 'free' } },
      { ...card, annualFeePolicy: { ...policy, spendRules: [{ ...rule, basis: 'statement_month' }] } },
      { ...card, annualFeePolicy: { ...policy, spendRules: [{ ...rule, end: '2026-10' }] } },
      { ...card, annualFeePolicy: { ...policy, spendRules: [{ ...rule, start: '2026-12' }] } },
      { ...card, annualFeePolicy: { ...policy, annualFeeSpendRuleId: undefined } },
    ]);
    await expect(collectAnnualFeeSpendReminderEvents(monthEnd)).resolves.toEqual([]);
    expect(db.billTransaction.findMany).not.toHaveBeenCalled();
  });
});
