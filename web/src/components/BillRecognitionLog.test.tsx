import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import BillRecognitionLog from './BillRecognitionLog';

const get = vi.hoisted(() => vi.fn());
vi.mock('../api/client', () => ({ api: { get } }));

describe('截图识别日志', () => {
  it('按批次查到跨设备诊断，只展示明确支持的检查项', async () => {
    get.mockResolvedValueOnce([
      { time: '2026-12-21T09:47:21Z', batch: 'abcd0012', purpose: 'plans', status: 'ok', version: '0.9.4-0.36',
        checks: ['payment_detail', 'discount_normalized', 'payment_balanced', 'private'] },
      { time: '2026-12-21T09:47:21Z', batch: '12340001', purpose: 'receipts', status: 'review', checks: ['day_only'] },
    ]);
    render(<BillRecognitionLog onClose={() => {}} />);
    expect(await screen.findByText(/仅识别到日号/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('按批次查找'), { target: { value: 'ABCD' } });
    expect(screen.getByText(/已修正银行立减标签漏字.*实付与优惠合计等于订单原价/)).toBeTruthy();
    expect(screen.getByText(/v0.9.4-0.36/)).toBeTruthy();
    expect(screen.queryByText(/private|12340001|仅识别到日号/)).toBeNull();
  });

  it('兼容旧账单日志，按用途和核对状态筛选，显示消费复读原因和更正数量', async () => {
    const time = '2026-12-21T09:47:21Z';
    get.mockResolvedValueOnce([
      { time, status: 'ok', batch: 'abcd0001', first: 2, preview: 2 },
      { time, status: 'review', purpose: 'plans', batch: 'abcd0002', engine: '内置 OCR', model: 'PP-OCRv5 Mobile',
        first: 2, regions: 4, reviewCount: 1, preview: 3, issues: ['missing_shipping', 'missing_due', 'missing_unit_price', 'missing_paid_read', 'partial_paid_review', 'untrusted'] },
      { time, status: 'saved', purpose: 'plans', batch: 'abcd0002', submitted: 3, corrected: 1 },
      { time, status: 'error', purpose: 'receipts', batch: 'abcd0003', reason: '识别超过 30 秒' },
    ]);
    render(<BillRecognitionLog onClose={() => {}} />);
    expect(await screen.findByText(/运费未读清 · 待付款未读清/)).toBeTruthy();
    expect(screen.getByText(/未读清商品单价 · 未能核实实付款/)).toBeTruthy();
    expect(screen.getByText(/实付小数位不清，已按单价预填/)).toBeTruthy();
    expect(screen.queryByText(/untrusted/)).toBeNull();
    expect(screen.getByText(/PP-OCRv5 Mobile.*局部复读 4 处.*预览 3 笔.*待核对 1 笔/)).toBeTruthy();
    expect(screen.getByText(/人工更正 1 笔/)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '消费' }));
    expect(screen.queryByText(/abcd0001|abcd0003/)).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.queryByText(/人工更正 1 笔/)).toBeNull();
    expect(screen.getByText(/运费未读清/)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '到账' }));
    expect(screen.getByText('识别超过 30 秒')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '账单' }));
    expect(screen.getByText('当前筛选下暂无记录')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByText(/abcd0001/)).toBeTruthy();
  });
});
