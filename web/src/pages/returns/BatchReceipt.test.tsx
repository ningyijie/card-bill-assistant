import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { BatchReceipt } from './BatchReceipt';
import { balances, type Plan } from './ledger';
import { receiptPreview } from './receiptBatch';

const today = '2027-01-10';
const label = '2027-01-12 预计回款';
function plan(id: number, destination = '卡 A', expected = 10000): Plan {
  return { id, date: '2026-12-30', due: '2027-01-12', description: '消费 ' + id, source: '', destination,
    amount: 10900, expected, notify: true };
}
const rows = balances({
  today, plans: [plan(1), plan(2, '卡Ａ'), plan(3, '卡 B'), plan(4, ''), plan(5), { ...plan(6), date: '2027-01-01' }],
  receipts: [{ id: 1, date: '2027-01-02', amount: 12500, description: '已到账', destination: '卡 A',
    allocations: [{ planId: 1, amount: 2500 }, { planId: 5, amount: 10000 }] }],
});

afterEach(() => vi.restoreAllMocks());

function setup() {
  const post = vi.spyOn(api, 'post').mockResolvedValue({});
  const onSaved = vi.fn();
  render(<App><BatchReceipt batch={{ rows, label }} today={today} onClose={vi.fn()} onSaved={onSaved} /></App>);
  const date = screen.getByLabelText('实际到账日');
  const submit = () => screen.getByRole('button', { name: /确认登记/ });
  return { post, onSaved, date, submit };
}

it('只登记待收余额，同卡合并，多卡分开，未指定卡独立，确认后整批提交一次', async () => {
  const { post, onSaved, date, submit } = setup();
  expect(date).toHaveProperty('value', today);
  expect(screen.queryByText('消费 5')).toBeNull();
  expect(screen.getByText('¥475.00')).toBeTruthy();
  fireEvent.click(screen.getByText('消费 6'));
  fireEvent.change(date, { target: { value: '2027-01-08' } });
  expect(screen.getByText('¥375.00')).toBeTruthy();
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(submit());
  fireEvent.click(submit());
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith('/api/returns/receipts', [
    expect.objectContaining({ date: '2027-01-08', amount: 17500, destination: '卡 A', planIds: [1, 2], planBalances: [7500, 10000] }),
    expect.objectContaining({ amount: 10000, destination: '卡 B', planIds: [3], planBalances: [10000] }),
    expect.objectContaining({ amount: 10000, destination: '', planIds: [4], planBalances: [10000] }),
  ]);
});

it('按卡选择，禁止空选择、未来日和早于所选消费的日期，冲突后保留草稿', async () => {
  const { post, onSaved, date, submit } = setup();
  fireEvent.click(screen.getByLabelText(/全选待收/));
  expect(submit()).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('checkbox', { name: '卡 A' }));
  expect(submit().textContent).toContain('3 笔');
  for (const value of ['', '2027-01-11', '2026-12-31']) {
    fireEvent.change(date, { target: { value } });
    expect(submit()).toHaveProperty('disabled', true);
  }
  fireEvent.click(screen.getByText('消费 6'));
  expect(submit()).toHaveProperty('disabled', false);
  post.mockRejectedValueOnce(new Error('余额已变化，请刷新'));
  fireEvent.click(submit());
  expect(await screen.findByText('余额已变化，请刷新')).toBeTruthy();
  expect(onSaved).not.toHaveBeenCalled();
  expect(date).toHaveProperty('value', '2026-12-31');
  expect(submit().textContent).toContain('2 笔');
});

it('同卡超过单条关联数或金额上限时拆分，等额交易保留不同摘要，超过单批上限不提交', () => {
  const preview = (plans: Plan[]) => receiptPreview({
    rows: balances({ plans, today, receipts: [] }), label: '很长的标题'.repeat(50),
  }, new Set(), today, today);
  const plans = Array.from({ length: 101 }, (_, i) => plan(i + 1));
  const { entries } = preview(plans);
  expect(entries.map(r => r.planIds.length)).toEqual([100, 1]);
  const huge = preview([plan(1, '', 1500000000), plan(2, '', 1500000000)]);
  expect(huge.entries.map(r => r.amount)).toEqual([1500000000, 1500000000]);
  expect(new Set(huge.entries.map(r => r.description)).size).toBe(2);
  expect(huge.entries.every(r => r.description.length <= 120)).toBe(true);
  expect(preview(plans.map(p => ({ ...p, destination: '卡' + p.id }))).error).toContain('分批登记');
});
