import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { CardAnnualFeePolicy, CardSpendProgressResponse, CardSpendRule } from '../../api/types';
import { CardAnnualFeeFields, CardAnnualFeeSummary, validateAnnualFeePolicy } from './CardAnnualFee';
import { CardSpendProgress } from './CardSpendProgress';

const countRule: CardSpendRule = {
  id: 'bbbbbbbbbbbbbbbbbbbbbbbb', name: '文旅卡返现', basis: 'calendar_month', start: '2026-11',
  currency: 'CNY', metric: 'count', count: 10, cashback: { rate: 1, cap: 100 },
};

afterEach(() => vi.restoreAllMocks());

describe('卡片年费进度', () => {
  const policy: CardAnnualFeePolicy = {
    charge: 'annual', amount: 300, currency: 'CNY', waiver: 'either',
    requiredCount: 6, confirmedCount: 4, cycleEnd: '2027-03-15',
    requiredPoints: 40_000, availablePoints: 35_000,
  };

  it('显示本期还差的有效次数与积分，次日进入已截止状态', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2027, 2, 15, 12));
      const onEdit = vi.fn();
      const { rerender } = render(<CardAnnualFeeSummary policy={policy} onEdit={onEdit} />);
      expect(screen.getByText(/还差 2 笔/)).toBeTruthy();
      expect(screen.getByText(/还差 5,000 积分/)).toBeTruthy();

      vi.setSystemTime(new Date(2027, 2, 16, 12));
      rerender(<CardAnnualFeeSummary policy={policy} onEdit={onEdit} />);
      expect(screen.getByText(/本期刷卡减免已截止/)).toBeTruthy();
      expect(screen.queryByText(/还差 2 笔/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('有效次数未填写时显示待核对', () => {
    render(<CardAnnualFeeSummary policy={{ ...policy, cycleEnd: undefined, confirmedCount: undefined }} onEdit={vi.fn()} />);
    expect(screen.getByText(/需刷 6 笔 · 进度待核对/)).toBeTruthy();
    expect(screen.queryByText(/还差 6 笔/)).toBeNull();
  });

  it('收费方式和减免条件为空时仍可填写其他字段，清空币种时保留金额', async () => {
    const onChange = vi.fn();
    const { rerender } = render(<CardAnnualFeeFields value={null} onChange={onChange} />);
    expect(screen.queryByLabelText('需刷次数')).toBeNull();
    expect(screen.queryByLabelText('所需积分')).toBeNull();
    fireEvent.click(screen.getByText('补充年费信息'));
    fireEvent.change(screen.getByLabelText('规则备注'), { target: { value: '柜台申请' } });
    expect(onChange).toHaveBeenLastCalledWith({ notes: '柜台申请' });
    expect(screen.getByLabelText('需刷次数')).toBeTruthy();
    expect(screen.getByLabelText('所需积分')).toBeTruthy();

    rerender(<CardAnnualFeeFields value={{ amount: 300, currency: 'USD' }} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('币种'), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith({ amount: 300, currency: undefined });
    await expect(validateAnnualFeePolicy(null, { amount: 300, waiver: 'either', confirmedCount: 0 })).resolves.toBeUndefined();
    await expect(validateAnnualFeePolicy(null, { currency: 'CN' })).rejects.toThrow();
  });

  it('只填写金额或部分进度时如实展示', () => {
    render(<CardAnnualFeeSummary policy={{ amount: 300, confirmedCount: 0, availablePoints: 1_200 }} onEdit={vi.fn()} />);
    expect(screen.getByText('标准年费 300.00')).toBeTruthy();
    expect(screen.getByText('银行已确认 0 笔')).toBeTruthy();
    expect(screen.getByText('当前可用 1,200 积分')).toBeTruthy();
  });

  it('添加消费规则会打开独立的账单月设置', () => {
    const onChange = vi.fn();
    const { rerender } = render(<CardAnnualFeeFields value={null} onChange={onChange} />);
    fireEvent.click(screen.getByText('其他消费跟踪'));
    fireEvent.click(screen.getByRole('button', { name: '添加消费跟踪规则' }));
    const draft = onChange.mock.calls[0][0];
    expect(draft.spendRules[0]).toMatchObject({ basis: 'statement_month', consecutive: 1, currency: 'CNY' });
    rerender(<CardAnnualFeeFields value={draft} onChange={onChange} />);
    expect(screen.getByLabelText('首个账单月')).toBeTruthy();
    expect(screen.getByLabelText('每期目标金额')).toBeTruthy();
    expect(screen.getByLabelText('连续达标期数')).toBeTruthy();
  });

  it('配置单卡自然月笔数和次月返现，无需填写年费', async () => {
    const policy = { spendRules: [countRule] };
    render(<CardAnnualFeeFields value={policy} />);
    fireEvent.click(screen.getByText('其他消费跟踪'));
    expect(screen.getByLabelText('目标消费笔数')).toHaveProperty('value', '10');
    expect(screen.getByLabelText('次月返现比例')).toHaveProperty('value', '1.00');
    expect(screen.getByLabelText('次月返现上限')).toHaveProperty('value', '100.00');
    await expect(validateAnnualFeePolicy(null, policy)).resolves.toBeUndefined();
  });

  it('积分或消费任选其一时可直接填写自然月金额，并沿用同一条年费规则', async () => {
    const policy: CardAnnualFeePolicy = { waiver: 'spend_or_points', requiredPoints: 50_000, spendRules: [countRule] };
    const onChange = vi.fn<(value: CardAnnualFeePolicy | null) => void>();
    const { rerender } = render(<CardAnnualFeeFields value={policy} onChange={onChange} />);
    expect(screen.getByText('满足以下任一条件即可减免。')).toBeTruthy();
    expect(screen.getByLabelText('所需积分')).toHaveProperty('value', '50000');
    expect(screen.queryByLabelText('需刷次数')).toBeNull();
    await expect(validateAnnualFeePolicy(null, policy)).resolves.toBeUndefined();

    fireEvent.change(screen.getByLabelText('每月消费金额'), { target: { value: '5000' } });
    const draft = onChange.mock.lastCall![0]!;
    const id = draft.annualFeeSpendRuleId;
    expect(id).toMatch(/^[a-f0-9]{24}$/);
    expect(draft.spendRules).toEqual([countRule, expect.objectContaining({
      id, name: '年费消费达标', basis: 'calendar_month', currency: 'CNY', amount: 5000,
    })]);
    await expect(validateAnnualFeePolicy(null, draft)).rejects.toThrow('请选择消费跟踪的统计时间');
    rerender(<CardAnnualFeeFields value={draft} onChange={onChange} />);

    const reminder = screen.getByRole('checkbox', { name: '月底手机提醒' });
    expect(reminder).toHaveProperty('checked', true);
    fireEvent.click(reminder);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ monthlySpendReminder: false, annualFeeSpendRuleId: id }));

    fireEvent.change(screen.getByLabelText('连续月数'), { target: { value: '3' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
      annualFeeSpendRuleId: id,
      spendRules: [countRule, expect.objectContaining({ id, amount: 5000, consecutive: 3 })],
    }));
  });

  it('消费进度显示笔数和返现规则，保存当前自然月的银行笔数', async () => {
    const key = 'calendar_month:2026-11:count';
    vi.spyOn(api, 'get').mockResolvedValue({
      annualFee: null,
      tracks: [{ rule: countRule, periods: [{
        key, label: '2026-11', startsOn: '2026-11-01', endsOn: '2026-11-30',
        bankAmount: null, estimatedAmount: null, bankCount: null,
        estimatedCount: 7, remaining: 3, lastTransactionOn: '2026-11-20', canConfirm: true,
      }], estimatedStreak: 0, bankStreak: 0 }],
    });
    const save = vi.spyOn(api, 'put').mockResolvedValue({});
    render(<CardSpendProgress cardId={2} cardLabel="浙商银行 · 文旅卡" onClose={vi.fn()} />);
    expect(await screen.findByText('还差 3 笔')).toBeTruthy();
    expect(screen.getByText('账单估算 7 笔')).toBeTruthy();
    expect(screen.getByText(/达标后次月返现 1%，最高/)).toBeTruthy();
    expect(screen.getByText('最近一笔已导入交易 2026-11-20')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确认笔数' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: '2026-11 银行确认笔数' }), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(`/api/cards/2/spend-progress/${countRule.id}`, { periodKey: key, count: 9 }));
  });

  it('年费估算达到连续六个自然月时直接显示达标，银行确认独立显示且按需编辑', async () => {
    const feeRule = { id: 'a'.repeat(24), name: '年费消费达标', basis: 'calendar_month', start: '2026-03',
      currency: 'CNY', amount: 5000, consecutive: 6 } as const;
    const response: CardSpendProgressResponse = {
      annualFee: { met: false, points: null, spend: { ruleId: feeRule.id, name: feeRule.name,
        confirmed: 0, estimated: 8, required: 6, met: false } },
      tracks: [{ rule: feeRule, bankStreak: 0, estimatedStreak: 6, billEstimateStreak: 8, periods: [{
        key: 'calendar_month:2026-09:CNY', label: '2026-09', startsOn: '2026-09-01', endsOn: '2026-09-30',
        bankAmount: 4500, estimatedAmount: 5011, remaining: 500, canConfirm: true,
      }] }],
    };
    vi.spyOn(api, 'get').mockResolvedValue(response);
    const save = vi.spyOn(api, 'put');
    render(<CardSpendProgress cardId={1} onClose={vi.fn()} />);
    expect(await screen.findByText('估算已达标')).toBeTruthy();
    expect(screen.getByText('账单估算最长连续 8/6 期')).toBeTruthy();
    expect(screen.getByText('银行确认最长连续 0/6 期')).toBeTruthy();
    expect(screen.getByText('估算达标')).toBeTruthy();
    expect(screen.getByText(/银行确认 .*4,500\.00/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '确认金额' })).toBeNull();
    expect(save).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '编辑银行确认记录' }));
    expect(screen.getByRole('button', { name: '确认金额' })).toBeTruthy();
  });
});

it('独立消费规则和账单月年费分别设置提醒', async () => {
  const annual = { ...countRule, id: 'a'.repeat(24), name: '账单月年费', basis: 'statement_month' as const };
  const value: CardAnnualFeePolicy = { waiver: 'spend', annualFeeSpendRuleId: annual.id, spendRules: [annual, countRule] };
  const onChange = vi.fn();
  render(<CardAnnualFeeFields value={value} onChange={onChange} />);
  fireEvent.click(screen.getByRole('checkbox', { name: '出账日前手机提醒' }));
  expect(onChange).toHaveBeenCalledWith({ ...value, monthlySpendReminder: false });
  fireEvent.click(screen.getByText('其他消费跟踪'));
  fireEvent.click(await screen.findByRole('checkbox', { name: /月底前 3 天起，未达标/ }));
  expect(onChange).toHaveBeenLastCalledWith({ ...value, spendRules: [annual, { ...countRule, monthlyReminder: false }] });
});
