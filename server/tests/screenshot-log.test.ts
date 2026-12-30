import { describe, expect, it, vi } from 'vitest';
import { billEventHistory, recentBillEvents, recordBillEvent, setBillArchive } from '../src/modules/bills/screenshot-log';

describe('截图识别日志', () => {
  it('区分用途及核对状态，兼容未传用途的账单识别，账号之间不可见', () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      recordBillEvent(501, { batch: 'abcd0001', status: 'ok', engine: '内置 OCR' });
      recordBillEvent(501, { batch: 'abcd0002', status: 'review', purpose: 'plans', first: 2,
        preview: 3, regions: 4, reviewCount: 1, issues: ['missing_date', 'missing_date'] });
      recordBillEvent(501, { batch: 'abcd0002', status: 'saved', purpose: 'plans', submitted: 3, corrected: 1 });
      recordBillEvent(502, { batch: 'abcd0003', status: 'error', purpose: 'receipts',
        reason: '识别超过 60 秒，复读识别进程异常退出' });
      expect(recentBillEvents(501)).toMatchObject([
        { purpose: 'plans', submitted: 3, corrected: 1 },
        { purpose: 'plans', first: 2, preview: 3, regions: 4, reviewCount: 1, issues: ['missing_date'] },
        { purpose: 'statement', model: 'PP-OCRv5 Mobile', time: expect.any(String) },
      ]);
      expect(recentBillEvents(502)).toMatchObject([
        { purpose: 'receipts', reason: '识别超过 60 秒，复读识别进程异常退出' },
      ]);
    } finally { log.mockRestore(); }
  });

  it('限定日志字段与原因码，文件、原文和自由文本不进入控制台及历史记录', () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const input = { batch: '1234abcd', status: 'review' as const, purpose: 'receipts' as const,
        issues: ['unmatched', 'missing_unit_price', 'missing_paid_read', 'partial_paid_review', 'private'], reason: '识别超过 30 秒，private', engine: 'private',
        name: 'private.jpg', format: 'private', model: 'private', text: 'private', amount: 4951 };
      recordBillEvent(503, input);
      recordBillEvent(503, { ...input, batch: 'private' });
      expect(log).toHaveBeenCalledTimes(1);
      const events = recentBillEvents(503);
      expect(events).toMatchObject([{ reason: '识别超过 30 秒', issues: ['unmatched', 'missing_unit_price', 'missing_paid_read', 'partial_paid_review'] }]);
      expect(JSON.stringify([log.mock.calls, events])).not.toMatch(/private|4951/);
    } finally { log.mockRestore(); }
  });
});

it('历史诊断按账号恢复和去重，未知字段、损坏数据均不能带入页面', async () => {
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  const append = vi.fn(async (_owner: number, _value: unknown) => {});
  const saved = JSON.stringify({ time: '2025-12-30T10:00:00.000Z', status: 'ok', batch: 'abba0001',
    checks: ['merchant_header','private'], text: 'private' });
  setBillArchive({ append, read: async owner => owner === 800
    ? [saved, 'bad', ...recentBillEvents(owner).map(e => JSON.stringify(e))] : [] });
  try {
    recordBillEvent(800, { batch: 'abba0002', status: 'ok', checks: ['paid_read','private'] });
    const restored = await billEventHistory(800);
    expect(append).toHaveBeenCalledOnce();
    expect(restored).toHaveLength(2);
    expect(restored.some(e => e.checks?.includes('merchant_header'))).toBe(true);
    expect(JSON.stringify([log.mock.calls, append.mock.calls, restored])).not.toContain('private');
    expect(await billEventHistory(801)).toEqual([]);
  } finally { setBillArchive(); log.mockRestore(); }
});
