import { fireEvent, render, screen, within } from '@testing-library/react';
import { App, ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { ResponsiveProvider } from '../responsive';
import Transactions from './Transactions';

afterEach(() => vi.restoreAllMocks());

function renderTransactions(path: string) {
  render(<MemoryRouter initialEntries={[path]}><ResponsiveProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <App><Transactions /></App>
  </ConfigProvider></ResponsiveProvider></MemoryRouter>);
}

it('独立入口切换用卡交易和月付排行，按卡统计和显示已入账优惠', async () => {
  const totals = { currency: 'CNY', spending: 500, refunds: 0, cashback: 0.3, cardCredit: 30, net: 469.7, transactions: 4, purchaseCount: 2 };
  const read = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/cards') return [];
    if (url.includes('/monthly-overview')) return { currencies: [totals], cards: [
      { ...totals, key: '1:CNY', cardId: 1, bankName: '银行甲', cardLast4: '1111', nickname: '小额卡', spending: 100, net: 100 },
      { ...totals, key: '2:CNY', cardId: 2, bankName: '银行乙', cardLast4: '2222', nickname: '大额卡', spending: 400, net: 369.7 },
    ] };
    return { total: 1, page: 1, pageSize: 20, items: [{ id: 1, rewardKind: 'cashback', description: '天天返现',
      amount: -0.3, currency: 'CNY', bankName: '银行乙', cardId: 2, cardLast4: '2222', period: '2026-12', date: '12月9日' }] };
  });
  renderTransactions('/transactions?month=2026-12');
  expect(await screen.findByText('天天返现')).toBeTruthy();
  expect(screen.getByText(/刷卡金 .*30\.00/)).toBeTruthy();
  expect(read.mock.calls.some(([url]) => url.startsWith('/api/transactions?') && url.includes('month=2026-12'))).toBe(true);
  expect(screen.getByText('卡片汇总')).toBeTruthy();

  fireEvent.click(screen.getByText('月付排序'));
  expect(await screen.findByText('按卡片排行')).toBeTruthy();
  const rows = screen.getAllByRole('row');
  expect(within(rows[1]).getByText(/大额卡/)).toBeTruthy();
  expect(within(rows[2]).getByText(/小额卡/)).toBeTruthy();
  expect(screen.queryByText('天天返现')).toBeNull();
  fireEvent.click(within(rows[1]).getByRole('button', { name: /大额卡/ }));
  expect(await screen.findByText('天天返现')).toBeTruthy();
  expect(read.mock.calls.some(([url]) => url.startsWith('/api/transactions?') && url.includes('cardId=2'))).toBe(true);
});

it('从正式账单打开明细仍按该账单范围查看', async () => {
  const read = vi.spyOn(api, 'get').mockImplementation(async (url) => url === '/api/cards' ? [] : { total: 0, page: 1, pageSize: 20, items: [] });
  renderTransactions('/transactions?billId=22');
  expect(await screen.findByText('该账单暂无明细')).toBeTruthy();
  expect(read).toHaveBeenCalledWith('/api/transactions?billId=22');
  expect(screen.queryByText('月付排序')).toBeNull();
});
