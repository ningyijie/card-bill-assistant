import { describe, expect, it, vi } from 'vitest';
import { recentBillEvents, recordBillEvent } from '../src/modules/bills/screenshot-log';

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
