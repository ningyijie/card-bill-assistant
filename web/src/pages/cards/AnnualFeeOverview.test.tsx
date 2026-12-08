import { fireEvent, render, screen } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { AnnualFeeOverviewResponse, CardRow } from '../../api/types';
import { AnnualFeeOverview } from './AnnualFeeOverview';

afterEach(() => vi.restoreAllMocks());

function card(id: number, bankName: string, nickname: string, annualFeePolicy: CardRow['annualFeePolicy']): CardRow {
  return { id, bankName, nickname, displayLast4: String(1000 + id), annualFeePolicy, status: 'active' } as CardRow;
}

it('聚合各卡年费进度，区分账单估算和银行达标，并可查看单卡明细', async () => {
  const spend = card(1, '华夏银行', '优享白', {
    waiver: 'spend_or_points', requiredPoints: 50_000, availablePoints: 47_000,
  });
  const count = card(2, '中信银行', '悦卡', { waiver: 'count', requiredCount: 12, confirmedCount: 10 });
  const points = card(3, '兴业银行', '商旅白', { waiver: 'points', requiredPoints: 10_000, availablePoints: 12_000 });
  const expired = card(4, '招商银行', '鸟白', { waiver: 'count', requiredCount: 6, confirmedCount: 6, cycleEnd: '2026-12-01' });
  const closed = { ...card(5, '农业银行', '已注销卡', null), status: 'closed' as const };
  const response: AnnualFeeOverviewResponse = {
    asOf: '2026-12-07',
    spending: [{
      cardId: spend.id, bankStreak: 4, estimatedStreak: 6,
      rule: { id: 'abc', name: '消费减免', start: '2026-07', basis: 'statement_month', amount: 5000, currency: 'CNY', consecutive: 6 },
      latest: { key: 'statement_month:2026-12:CNY', label: '2026-12', startsOn: '2026-11-18', endsOn: '2026-12-17',
        bankAmount: null, estimatedAmount: 5300, remaining: 0, canConfirm: true },
    }],
  };
  const request = vi.spyOn(api, 'get').mockResolvedValue(response);
  const onEdit = vi.fn();
  const onDetails = vi.fn();
  render(<ConfigProvider theme={{ token: { motion: false } }}>
    <AnnualFeeOverview open cards={[spend, count, points, expired, closed]} onClose={() => {}} onEdit={onEdit} onDetails={onDetails} />
  </ConfigProvider>);
  expect(await screen.findByText('还差 2 笔')).toBeTruthy();
  expect(screen.getByText('还差 3,000 积分')).toBeTruthy();
  expect(screen.getByText(/估算已达标，待银行核对/)).toBeTruthy();
  expect(screen.getByText('已截止')).toBeTruthy();
  expect(screen.getByRole('button', { name: '已达标 1' })).toBeTruthy();
  expect(screen.queryByText(/已注销卡/)).toBeNull();
  expect(request).toHaveBeenCalledExactlyOnceWith('/api/cards/annual-fee-overview');

  fireEvent.click(screen.getByRole('button', { name: '待核对 2' }));
  expect(screen.queryByText(/悦卡/)).toBeNull();
  fireEvent.change(screen.getByLabelText('筛选年费卡片'), { target: { value: '优享白' } });
  expect(screen.queryByText(/鸟白/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /优享白 年费明细/ }));
  expect(onDetails).toHaveBeenCalledExactlyOnceWith(spend);
  fireEvent.click(screen.getByRole('button', { name: /优享白 编辑年费/ }));
  expect(onEdit).toHaveBeenCalledExactlyOnceWith(spend);
});

it('关闭总览时不拉取消费数据', () => {
  const request = vi.spyOn(api, 'get');
  render(<AnnualFeeOverview open={false} cards={[]} onClose={() => {}} onEdit={() => {}} onDetails={() => {}} />);
  expect(request).not.toHaveBeenCalled();
});
