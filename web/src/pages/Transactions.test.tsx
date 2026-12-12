import { render, screen } from '@testing-library/react';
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

it('旧月付排序链接打开相同日期范围的账单明细，并显示已入账优惠标签', async () => {
  const read = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/cards') return [];
    return { total: 1, page: 1, pageSize: 20, items: [{ id: 1, rewardKind: 'cashback', description: '天天返现',
      amount: -0.3, currency: 'CNY', bankName: '银行乙', cardId: 2, cardLast4: '2222', period: '2026-12', date: '12月9日' }] };
  });
  renderTransactions('/transactions?section=ranking&month=2026-12');
  expect(await screen.findByText('天天返现')).toBeTruthy();
  expect(screen.getByText('返现')).toBeTruthy();
  expect(screen.getByText('账单明细')).toBeTruthy();
  expect(screen.queryByText('月付排序')).toBeNull();
  expect(read.mock.calls.map(([url]) => url)).toEqual(expect.arrayContaining([
    '/api/transactions?dateFrom=2026-12-01&dateTo=2026-12-31',
  ]));
  expect(read.mock.calls.some(([url]) => url.startsWith('/api/transactions/monthly-overview'))).toBe(false);
});

it('从正式账单打开明细仍按该账单范围查看', async () => {
  const read = vi.spyOn(api, 'get').mockImplementation(async (url) => url === '/api/cards' ? [] : { total: 0, page: 1, pageSize: 20, items: [] });
  renderTransactions('/transactions?billId=22');
  expect(await screen.findByText('该账单暂无明细')).toBeTruthy();
  expect(read).toHaveBeenCalledWith('/api/transactions?billId=22');
  expect(screen.queryByText('月付排序')).toBeNull();
});
