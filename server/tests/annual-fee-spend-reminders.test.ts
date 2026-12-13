import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';

const db = vi.hoisted(() => ({
  card: { findMany: vi.fn() }, bill: { findMany: vi.fn() },
  billTransaction: { findMany: vi.fn() },
  appSetting: { findMany: vi.fn() },
  cardSpendConfirmation: { findMany: vi.fn() },
}));

vi.mock('../src/lib/prisma', () => ({ prisma: db }));

import { loadSpendHighlights, capSnapshotKey } from '../src/modules/bills/card-spend-service';
import { spendRulesSchema } from '../src/modules/bills/card-spend-tracking';
import { collectCardSpendReminderEvents } from '../src/modules/reminders/reminder.engine';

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
  db.appSetting.findMany.mockResolvedValue([]);
  db.card.findMany.mockResolvedValue([card]);
  db.bill.findMany.mockResolvedValue([]);
  db.billTransaction.findMany.mockResolvedValue([]);
  db.cardSpendConfirmation.findMany.mockResolvedValue([]);
});

describe('年费自然月消费推送', () => {
  it('月底前 3 天开始检查，按卡和自然月固定去重日期', async () => {
    await expect(collectCardSpendReminderEvents(fromYmd('2026-11-26'))).resolves.toEqual([]);
    expect(db.billTransaction.findMany).not.toHaveBeenCalled();
    const [first] = await collectCardSpendReminderEvents(monthEnd);
    const [last] = await collectCardSpendReminderEvents(fromYmd('2026-11-30'));
    const [next] = await collectCardSpendReminderEvents(fromYmd('2026-12-31'));
    expect(first).toMatchObject({ type: 'annual_fee_spend', refId: 2, title: '11月年费减免消费进度', fireDate: fromYmd('2026-11-01') });
    expect(first.body).toContain('本月进度待核对');
    expect(last.fireDate).toEqual(first.fireDate);
    expect(next.fireDate).toEqual(fromYmd('2026-12-01'));
  });

  it('按交易日估算自然月差额，并提示积分备选', async () => {
    db.card.findMany.mockResolvedValue([{ ...card, annualFeePolicy: { ...policy, availablePoints: 52_000 } }]);
    db.billTransaction.findMany.mockResolvedValue([transaction(4500), transaction(1000, '年费')]);
    const [event] = await collectCardSpendReminderEvents(monthEnd);
    expect(event.body).toContain('测试银行 · 白金卡 · 尾号 1234');
    expect(event.body).toContain('本月账单估算 CNY ¥4,500.00，目标 CNY ¥5,000.00，还差 CNY ¥500.00');
    expect(event.body).toContain('银行确认最长连续 0/3 个月');
    expect(event.body).toContain('积分已足够抵扣');
    expect(event.body).not.toContain('计划内消费');
  });

  it('估算达标需核对，已有银行确认优先展示', async () => {
    db.billTransaction.findMany.mockResolvedValue([transaction(5800)]);
    const [estimated] = await collectCardSpendReminderEvents(monthEnd);
    expect(estimated.body).toContain('本月账单估算 CNY ¥5,800.00，目标 CNY ¥5,000.00，已达标');
    expect(estimated.body).toContain('请在银行 App 核对本月有效消费');

    db.cardSpendConfirmation.findMany.mockResolvedValue([{ ruleId: rule.id, periodKey: 'calendar_month:2026-11:CNY', amount: 5000 }]);
    const [confirmed] = await collectCardSpendReminderEvents(monthEnd);
    expect(confirmed.body).toContain('本月银行确认 CNY ¥5,000.00，目标 CNY ¥5,000.00，已达标');
    expect(confirmed.body).toContain('本月已计入连续达标');
  });

  it('连续消费按账单估算已达标时单列银行进度，并提示核对减免', async () => {
    db.billTransaction.findMany.mockResolvedValue([
      ...[9, 10, 11].map((month) => ({ ...transaction(5000), transactionDate: fromYmd(`2026-${String(month).padStart(2, '0')}-23`) })),
      { ...transaction(1000), transactionDate: fromYmd('2026-12-23') },
    ]);
    const [event] = await collectCardSpendReminderEvents(fromYmd('2026-12-31'));
    expect(event.body).toContain('账单估算最长连续 3/3 个月，估算已达标。银行确认最长连续 0/3 个月');
    expect(event.body).toContain('请在银行 App 核对连续消费及年费减免进度');
    expect(event.body).not.toContain('计划内消费');
  });

  it('跳过关闭提醒、长期免年费、未到提醒窗口以及不在有效期内的规则', async () => {
    db.card.findMany.mockResolvedValue([
      { ...card, annualFeePolicy: { ...policy, monthlySpendReminder: false } },
      { ...card, annualFeePolicy: { ...policy, charge: 'free' } },
      { ...card, annualFeePolicy: { ...policy, spendRules: [{ ...rule, basis: 'statement_month' }] } },
      { ...card, annualFeePolicy: { ...policy, spendRules: [{ ...rule, end: '2026-10' }] } },
      { ...card, annualFeePolicy: { ...policy, spendRules: [{ ...rule, start: '2026-12' }] } },
      { ...card, annualFeePolicy: { ...policy, annualFeeSpendRuleId: undefined, spendRules: [] } },
    ]);
    await expect(collectCardSpendReminderEvents(monthEnd)).resolves.toEqual([]);
    expect(db.billTransaction.findMany).not.toHaveBeenCalled();
  });
});

describe('每卡每期消费提醒', () => {
  it('独立账单月跨年且共用主卡出账日，按账期去重并优先采用银行确认', async () => {
    const statement = { ...rule, basis: 'statement_month', start: '2027-01' };
    db.card.findMany.mockResolvedValue([{ ...card, businessPrimaryId: 3, businessPrimary: { statementDay: 1 },
      annualFeePolicy: { spendRules: [statement] } }]);
    db.cardSpendConfirmation.findMany.mockResolvedValue([{ ruleId: rule.id, periodKey: 'statement_month:2027-01:CNY', amount: 4900.01 }]);
    await expect(collectCardSpendReminderEvents(fromYmd('2026-12-28'))).resolves.toEqual([]);
    const [event] = await collectCardSpendReminderEvents(fromYmd('2026-12-29'));
    expect(event).toMatchObject({ type: `monthly_spend_${rule.id}`, refId: 2, fireDate: fromYmd('2027-01-01') });
    expect(event.body).toContain('账单月 2026-12-02 至 2027-01-01');
    expect(event.body).toContain('还差 CNY ¥99.99');
    expect(event.body).toContain('优先用');
    expect((await collectCardSpendReminderEvents(fromYmd('2027-01-01')))[0].fireDate).toEqual(event.fireDate);
    await expect(collectCardSpendReminderEvents(fromYmd('2027-01-02'))).resolves.toEqual([]);
  });

  it('年费账单月在月中提醒，实际提前出账后切到下期', async () => {
    db.card.findMany.mockResolvedValue([{ ...card, annualFeePolicy: { ...policy, spendRules: [{ ...rule, basis: 'statement_month' }] } }]);
    const now = fromYmd('2026-11-12');
    const [event] = await collectCardSpendReminderEvents(now);
    expect(event.body).toContain('本账单月进度待核对');
    expect(event.body).not.toContain('优先用');
    db.bill.findMany.mockResolvedValue([{ cardId: card.id, period: '2026-11', statementDate: fromYmd('2026-11-11') }]);
    await expect(collectCardSpendReminderEvents(now)).resolves.toEqual([]);
  });

  it('独立自然月多条规则只提醒未完成且已启用的规则，按笔数显示差额', async () => {
    const count = { id: 'b'.repeat(24), name: '微信返现', start: '2026-01', basis: 'calendar_month', currency: 'CNY', metric: 'count', count: 10 };
    db.card.findMany.mockResolvedValue([{ ...card, annualFeePolicy: { spendRules: [rule, count,
      { ...count, id: 'c'.repeat(24), monthlyReminder: false }] } }]);
    db.billTransaction.findMany.mockResolvedValue([transaction(6000)]);
    const events = await collectCardSpendReminderEvents(monthEnd);
    expect(events).toHaveLength(1);
    expect(events[0].body).toContain('还差 9 笔');
    expect(events[0].type).toBe(`monthly_spend_${count.id}`);
  });
});

describe('奖励上限和首页提示', () => {
  const cap = { ...rule, name: '积分奖励', amount: 32857, consecutive: 1, ceiling: {} };
  const now = fromYmd('2026-11-24');
  function configure(options = {}) {
    db.card.findMany.mockResolvedValue([{ ...card, annualFeePolicy: { spendRules: [{ ...cap, ...options }] } }]);
  }
  it('兼容旧规则，不能把笔数、连续消费和次月返现误设为封顶', () => {
    expect(spendRulesSchema.parse([rule])[0].ceiling).toBeUndefined();
    for (const extra of [{ metric: 'count', count: 10, amount: undefined }, { consecutive: 2 },
      { cashback: { rate: 1, cap: 100 } }, { ceiling: { warnAt: 100 } }]) {
      expect(spendRulesSchema.safeParse([{ ...cap, ...extra }]).success).toBe(false);
    }
  });
  it('无数据提示核对，未到预警线不催达标，跨线只发最高阶段且默认隐去金额与卡尾', async () => {
    configure();
    expect((await loadSpendHighlights(now))[0]).toMatchObject({ balance: null, priority: false });
    db.billTransaction.findMany.mockResolvedValue([transaction(32857, '还款')]);
    expect((await loadSpendHighlights(now))[0].balance).toBeNull();
    db.billTransaction.findMany.mockResolvedValue([transaction(33000), transaction(-500, '退款')]);
    expect((await loadSpendHighlights(now))[0].balance).toBe(357);
    db.billTransaction.findMany.mockResolvedValue([transaction(29571.29)]);
    expect(await collectCardSpendReminderEvents(monthEnd)).toEqual([]);
    for (const [amount, stage] of [[29571.30, 'near'], [32500, 'near'], [32857, 'full'], [33000, 'full']] as const) {
      db.billTransaction.findMany.mockResolvedValue([transaction(amount)]);
      const events = await collectCardSpendReminderEvents(now, true);
      expect(events).toHaveLength(1);
      expect(events[0].type).toBe('cap_m_' + cap.id + '_' + stage);
      expect(events[0].title + events[0].body).not.toMatch(/1234|¥|还差/);
      const [item] = await loadSpendHighlights(now);
      expect(item).toMatchObject({ stage, priority: false, lastTransactionOn: '2026-11-23' });
      expect(item.balance).toBeCloseTo(32857 - amount);
    }
    expect(await collectCardSpendReminderEvents(fromYmd('2026-12-01'))).toEqual([]);
  });
  it('按账单月归属，并支持逐阶段开关', async () => {
    configure({ basis: 'statement_month', ceiling: { showAmounts: true, notifyFull: false } });
    db.billTransaction.findMany.mockResolvedValue([transaction(32500)]);
    const [event] = await collectCardSpendReminderEvents(now);
    expect(event.type).toBe('cap_s_' + cap.id + '_near');
    expect(event.fireDate).toEqual(fromYmd('2026-12-01'));
    expect(event.body).toContain('357.00');
    db.billTransaction.findMany.mockResolvedValue([transaction(33000)]);
    expect(await collectCardSpendReminderEvents(now)).toEqual([]);
    configure({ ceiling: { warnAt: null } });
    db.billTransaction.findMany.mockResolvedValue([transaction(32500)]);
    expect(await collectCardSpendReminderEvents(now)).toEqual([]);
  });
  it('核对后出现新流水时停止使用旧确认额，避免重复相加', async () => {
    configure();
    const periodKey = 'calendar_month:2026-11:CNY';
    db.appSetting.findMany.mockResolvedValue([{ key: capSnapshotKey(card.id, cap.id, periodKey), value: '2026-11-23|32000|32500' }]);
    db.cardSpendConfirmation.findMany.mockResolvedValue([{ ruleId: cap.id, periodKey, amount: 32500 }]);
    db.billTransaction.findMany.mockResolvedValue([transaction(32000)]);
    expect((await loadSpendHighlights(now))[0]).toMatchObject({ balance: 357, confirmedOn: '2026-11-23' });
    db.billTransaction.findMany.mockResolvedValue([transaction(32000), transaction(600)]);
    expect((await loadSpendHighlights(now))[0]).toMatchObject({ balance: null, needsReview: true });
    expect(await collectCardSpendReminderEvents(now)).toEqual([]);
  });
});
