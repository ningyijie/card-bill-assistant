import { z } from 'zod';
import { APP_DISPLAY_VERSION } from '../../version';

const checkCodes = new Set([
  'payment_detail', 'merchant_missing', 'merchant_header', 'paid_read', 'paid_missing',
  'gross_absent', 'gross_read', 'gross_unclear', 'discount_normalized', 'discount_read',
  'discount_missing', 'payment_balanced', 'payment_unbalanced', 'tail_read', 'tail_missing',
  'payment_fallback', 'day_only', 'statement_calendar', 'receipt_tail', 'receipt_no_tail',
]);

// Only aggregate counters and fixed status codes reach either the UI or Docker logs.
// The warning, file name, original OCR output and exception messages can all contain personal data.
const issueCodes = new Set([
  'missing_amount', 'missing_date', 'missing_id', 'missing_status', 'missing_shipping', 'missing_due',
  'amount_conflict', 'date_conflict', 'status_conflict', 'low_confidence', 'count_mismatch', 'unmatched',
  'incomplete', 'excluded', 'empty', 'retry_failed', 'fallback', 'manual_review',
  'missing_unit_price', 'missing_paid_read',
  'partial_paid_review', 'unclear_paid_label', 'settlement_adjustment',
]);
const safeReason = /^(?:复读|备用识别)?(?:未找到识别组件|识别超过 (?:30|60) 秒|识别进程被系统终止|处理器不支持当前指令|识别结果过长|识别进程异常退出|内置识别未返回文字|未配置内置识别|识别组件启动失败|图片校验或处理失败|失败)$/;
const count = z.number().int().nonnegative().optional();
const eventSchema = z.object({
  batch: z.string().regex(/^[\da-f]{8}$/i),
  purpose: z.enum(['statement', 'plans', 'receipts', 'debit']).default('statement'),
  status: z.enum(['ok', 'review', 'duplicate', 'error', 'created', 'merged', 'official', 'unbilled', 'saved']),
  page: count, width: count, height: count, bytes: count, elapsedMs: count,
  expected: count, first: count, retry: count, unmatched: count, preview: count,
  submitted: count, added: count, duplicates: count, corrected: count, reviewCount: count, regions: count,
  accepted: z.boolean().optional(),
  format: z.string().optional().transform(value => value === 'JPEG' || value === 'PNG' ? value : undefined),
  engine: z.string().optional().transform(value =>
    value === '内置 OCR' || value === '内置 OCR（缩小复读）' || value === 'Tesseract' ? value : undefined),
  reason: z.string().optional().transform(value =>
    value?.split('，').filter(part => safeReason.test(part)).slice(0, 3).join('，') || undefined),
  checks: z.array(z.string()).optional().transform(values =>
    values?.length ? [...new Set(values.filter(code => checkCodes.has(code)))] : undefined),
  issues: z.array(z.string()).optional().transform(values =>
    values && [...new Set(values.filter(code => issueCodes.has(code)))]),
});

const storedEvent = eventSchema.extend({
  time: z.iso.datetime(),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-\d+\.\d+)?$/).optional(),
  model: z.literal('PP-OCRv5 Mobile').optional(),
});
export type BillEvent = z.output<typeof storedEvent>;
type Archive = {
  append(owner: number, event: BillEvent): Promise<void>;
  read(owner: number): Promise<string[]>;
};
let archive: Archive | undefined;
let writes = Promise.resolve();
export function setBillArchive(store?: Archive) { archive = store; }
const history: { owner: number; event: BillEvent }[] = [];

export function recordBillEvent(owner: number, data: z.input<typeof eventSchema>) {
  const result = eventSchema.safeParse(data);
  if (!result.success) return; // Never log the validation error or disrupt the actual import.
  const model = result.data.engine?.startsWith('内置 OCR') ? 'PP-OCRv5 Mobile' : undefined;
  const event: BillEvent = { ...result.data, model, version: APP_DISPLAY_VERSION, time: new Date().toISOString() };
  history.unshift({ owner, event });
  history.length = Math.min(history.length, 200);
  console.info('[bill-ocr]', JSON.stringify(event));
  const store = archive;
  if (store) {
    // 串行写入，存储故障不阻塞识别、保存或后续日志。
    writes = writes.then(() => store.append(owner, event)).catch(() => {
      console.warn('[bill-ocr] 诊断记录写入失败，保留内存副本');
    });
  }
}

export function recentBillEvents(owner: number) {
  return history.filter(item => item.owner === owner).slice(0, 50).map(item => item.event);
}

export async function billEventHistory(owner: number) {
  const live = recentBillEvents(owner);
  if (!archive) return live;
  try {
    const events = new Map<string, BillEvent>();
    const add = (e: BillEvent) => events.set([e.time, e.batch, e.page, e.status].join('/'), e);
    for (const value of await archive.read(owner)) {
      try {
        const parsed = storedEvent.safeParse(JSON.parse(value));
        if (parsed.success) add(parsed.data);
      } catch { /* 单条损坏不影响其他批次 */ }
    }
    live.forEach(add);
    return [...events.values()].sort((a, b) => b.time.localeCompare(a.time)).slice(0, 50);
  } catch {
    if (live.length) return live;
    throw new Error('识别日志读取失败');
  }
}
