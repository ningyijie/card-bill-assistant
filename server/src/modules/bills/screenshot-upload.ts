import { recordBillEvent } from './screenshot-log';
import { balanceHint } from '../returns/balance-hint';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import * as yauzl from 'yauzl';
import { ApiError } from '../../lib/errors';
import { listParsers } from '../../parsers/registry';
import { parseScreenshotText, retryScreenshotRows, retryStatementDates, needsStatementRetry, unmatchedChannelAmounts } from './screenshot-parser';
import type { CapturePurpose } from '../returns/screenshot';
import { reviewReturnImage, type Layout } from '../returns/capture-review';

export const SCREENSHOT_UPLOAD_LIMIT = 24 * 1024 * 1024;
const FILE_LIMIT = 10;
const MAX_PIXELS = 24_000_000;
const TTL_MS = 45 * 60_000;
interface ImageFile { name: string; data: Buffer }
interface CapturePage extends ReturnType<typeof parseScreenshotText> {
  balanceCents?: number;
  index: number;
  name: string;
  diagnostic?: { engine: string; first: number; retry?: number; accepted?: boolean; unmatched: number[] };
  duplicateOf?: number;
  error?: string;
  warning?: string;
}
interface Capture {
  purpose?: CapturePurpose;
  owner: number;
  expiresAt: number;
  status: 'processing' | 'ready';
  total: number;
  pages: CapturePage[];
}

const captures = new Map<string, Capture>();
let running = 0;

function safeName(name: string) {
  return basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 100) || '截图';
}

async function readZip(buffer: Buffer): Promise<ImageFile[]> {
  const files: ImageFile[] = [];
  let size = 0;
  try {
    const zip = await yauzl.fromBufferPromise(buffer, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true });
    try {
      if (zip.entryCount > 48) throw new ApiError(400, '压缩包包含过多文件');
      for await (const entry of zip.eachEntry()) {
        if (entry.fileName.endsWith('/') || entry.fileName.startsWith('__MACOSX/') || basename(entry.fileName).startsWith('.')) continue;
        if (files.length >= FILE_LIMIT) throw new ApiError(400, '每批最多上传 10 张截图');
        const kind = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (kind && kind !== 0o100000) throw new ApiError(400, '压缩包只能包含普通文件');
        if (entry.uncompressedSize > SCREENSHOT_UPLOAD_LIMIT - size) throw new ApiError(413, '截图解压后的总大小不能超过 24 MB');
        const data: Buffer[] = [];
        for await (const chunk of await zip.openReadStreamPromise(entry)) {
          const bytes = Buffer.from(chunk);
          size += bytes.length;
          if (size > SCREENSHOT_UPLOAD_LIMIT) throw new ApiError(413, '截图解压后的总大小不能超过 24 MB');
          data.push(bytes);
        }
        files.push({ name: safeName(entry.fileName), data: Buffer.concat(data) });
      }
    } finally { zip.close(); }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(400, '无法读取截图压缩包');
  }
  return files;
}

export async function readScreenshotUpload(contentType: string, data: unknown): Promise<ImageFile[]> {
  if (!Buffer.isBuffer(data) || data.length === 0) throw new ApiError(400, '请选择要上传的截图');
  if (contentType.startsWith('multipart/form-data')) {
    let form: FormData;
    try {
      form = await new Request('http://localhost', {
        method: 'POST', headers: { 'Content-Type': contentType }, body: new Uint8Array(data),
      }).formData();
    } catch {
      throw new ApiError(400, '无法读取上传的图片');
    }
    const values = form.getAll('images');
    if (values.length === 0 || values.some((value) => typeof value === 'string')) throw new ApiError(400, '请选择要上传的截图');
    if (values.length > FILE_LIMIT) throw new ApiError(400, '每批最多上传 10 张截图');
    return Promise.all(values.filter((value): value is File => typeof value !== 'string')
      .map(async (file) => ({ name: safeName(file.name), data: Buffer.from(await file.arrayBuffer()) })));
  }
  if (data.readUIntLE(0, Math.min(4, data.length)) === 0x04034b50 || contentType.includes('zip')) {
    return readZip(data);
  }
  return [{ name: '截图', data }];
}

function imageInfo(data: Buffer) {
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      data.toString('ascii', 12, 16) === 'IHDR') {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20), format: 'PNG' };
  }
  if (data.length < 4 || data.readUInt16BE(0) !== 0xffd8) return;
  let offset = 2;
  while (offset + 3 < data.length && data[offset++] === 0xff) {
    while (data[offset] === 0xff) offset++;
    const marker = data[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 2 > data.length) break;
    const length = data.readUInt16BE(offset);
    if (length < 2 || offset + length > data.length) break;
    if ((marker >= 0xc0 && marker <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8) {
      return { width: data.readUInt16BE(offset + 5), height: data.readUInt16BE(offset + 3), format: 'JPEG' };
    }
    offset += length;
  }
  return;
}

class OcrFailure extends ApiError {
  constructor(readonly reason: string) {
    super(422, '没能识别这张截图，请检查清晰度或手动补填');
  }
}

function runOcr(data: Buffer, command: string, args: string[], timeout = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, {
      timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH, LANG: 'C.UTF-8', OMP_THREAD_LIMIT: '1' },
    }, (error, stdout) => {
      if (!error) resolve(stdout);
      else reject(new OcrFailure(error.code === 'ENOENT' ? '未找到识别组件'
        : error.killed && error.signal === 'SIGKILL' ? `识别超过 ${timeout / 1000} 秒`
        : error.signal === 'SIGKILL' ? '识别进程被系统终止'
        : error.signal === 'SIGILL' ? '处理器不支持当前指令'
        : error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? '识别结果过长' : '识别进程异常退出'));
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(data);
  });
}

// 两个上传批次可以同时排队，但整台 NAS 只启动一个识别子进程。每张图结束即释放模型。
let ocrQueue = Promise.resolve();
function isLongBill(info: { width: number; height: number }) {
  return info.height >= 3 * info.width && info.width * info.height >= 2_000_000;
}

function recognizeImage(data: Buffer, mode?: 'compact' | CapturePurpose | 'statement' | 'detail') {
  const info = imageInfo(data);
  const pixels = info && info.width * info.height;
  if (!pixels) throw new ApiError(400, '请使用 PNG 或 JPEG 截图');
  if (pixels > MAX_PIXELS) throw new ApiError(400, '截图像素过多，请裁剪或分成几张上传');
  const task = ocrQueue.then(async () => {
    const python = process.env.SCREENSHOT_OCR_PYTHON;
    let reason = python ? '内置识别未返回文字' : '未配置内置识别';
    if (python) {
      // 长账单先用内置引擎缩小复读，再决定是否降级。备用引擎可能读不到交易总笔数。
      const statement = mode === 'statement';
      const limit = ((statement || mode === 'detail') && pixels >= 2_000_000) ||
        (mode === 'plans' && info.height >= 3 * info.width) ? 60_000 : 30_000;
      const longBill = statement && isLongBill(info);
      const review = statement || mode === 'plans' || mode === 'receipts';
      const read = (arg?: string) => runOcr(data, python,
        ['-I', 'ocr/recognize.py', ...(review ? ['--review'] : []), ...(arg ? ['--' + arg] : [])], limit);
      const raw = await read(statement ? (longBill ? 'long-bill' : undefined) : mode === 'detail' || mode === 'receipts' ? undefined : mode).catch(error => {
        reason = error instanceof OcrFailure ? error.reason : '识别组件启动失败';
        return '';
      });
      // Older workers emit plain text. Only the local OCR process supplies layout metadata.
      const unpack = (value: string): Layout =>
        review && value.startsWith('{"text":') ? JSON.parse(value) : { text: value };
      const primary = unpack(raw);
      if (primary.text.trim()) return { ...primary, fallback: false, reason: undefined };
      if (statement && info.width > 330 && !['未找到识别组件', '处理器不支持当前指令', '识别组件启动失败'].includes(reason)) {
        const compact = await read(longBill ? 'small-bill' : 'compact').catch(error => {
          reason += '，复读' + (error instanceof OcrFailure ? error.reason : '失败');
          return '';
        });
        const small = unpack(compact);
        if (small.text.trim()) return { ...small, fallback: false, compact: true, reason };
      }
    }
    if (mode === 'compact' || mode === 'detail') return { text: '', fallback: false, reason };
    const text = await runOcr(data, 'tesseract', ['stdin', 'stdout', '-l', 'chi_sim+eng', '--psm', '6']).catch(error => {
      throw new OcrFailure(reason + '，备用识别' + (error instanceof OcrFailure ? error.reason : '失败'));
    });
    return { text, fallback: Boolean(python), reason };
  });
  ocrQueue = task.then(() => undefined, () => undefined);
  return task;
}

export async function recognizeOfferScreenshot(data: Buffer): Promise<string> {
  if (running >= 2) throw new ApiError(429, '还有截图正在识别，请稍后再试');
  running++;
  try { return (await recognizeImage(data)).text; } finally { running--; }
}

async function recognizeBatch(batch: string, capture: Capture, files: ImageFile[], purpose?: CapturePurpose) {
  const seen = new Map<string, number>();
  const bankNames = listParsers().map((parser) => parser.bankName).filter((name) => name.endsWith('银行'));
  for (const [index, file] of files.entries()) {
    const started = Date.now();
    let reason: string | undefined;
    let reviewCount: number | undefined;
    let checks: string[] | undefined;
    let regions: number | undefined;
    const issues: string[] = [];
    const page: CapturePage = { index: index + 1, name: file.name, fields: {}, transactions: [] };
    const hash = createHash('sha256').update(file.data).digest('hex');
    const previous = seen.get(hash);
    try {
      if (previous !== undefined) page.duplicateOf = previous;
      else {
        seen.set(hash, page.index);
        const result = await recognizeImage(file.data, purpose === 'debit' ? 'receipts' : purpose ?? 'statement');
        const { text, fallback, reason: primaryReason } = result;
        const compact = 'compact' in result && result.compact;
        reason = primaryReason;
        const engine = compact ? '内置 OCR（缩小复读）' : process.env.SCREENSHOT_OCR_PYTHON && !fallback ? '内置 OCR' : 'Tesseract';
        const layout: Layout = result;
        regions = layout.amounts?.length;
        if (purpose) {
          const retry = purpose === 'plans' && process.env.SCREENSHOT_OCR_PYTHON ? async () => {
            const next = await recognizeImage(file.data, 'compact');
            if (next.reason) reason = [reason, '复读' + next.reason].filter(Boolean).join('，');
            return next.text;
          } : undefined;
          const reviewed = await reviewReturnImage(layout, purpose, bankNames, retry);
          Object.assign(page, reviewed.page);
          if (purpose === 'debit') page.balanceCents = balanceHint(text);
          reviewCount = reviewed.reviewCount;
          checks = reviewed.checks;
          issues.push(...reviewed.issues);
          page.diagnostic = { engine, first: reviewed.first, retry: reviewed.retry, accepted: reviewed.retry ? reviewed.accepted : undefined, unmatched: [] };
        } else {
          Object.assign(page, parseScreenshotText(text, bankNames));
          page.diagnostic = { engine, first: page.transactions.length, unmatched: [] };
        }
        let reviewText = text;
        // 同一行的日期局部复读和整页补漏互斥。只读缺失字段，不覆盖原始交易。
        if (!purpose && page.diagnostic && 'dates' in result && result.dates && result.dates !== text && page.fields.bankName === '中信银行') {
          const second = parseScreenshotText(result.dates, bankNames);
          const repaired = retryStatementDates(page, second);
          page.diagnostic.retry = second.transactions.length;
          page.diagnostic.accepted = !!repaired;
          if (repaired) Object.assign(page, repaired);
        }
        if (!purpose && !compact && !fallback && process.env.SCREENSHOT_OCR_PYTHON &&
            needsStatementRetry(page, text)) {
          const info = imageInfo(file.data);
          const longBill = info && isLongBill(info);
          const retry = await recognizeImage(file.data, longBill ? 'detail' : 'compact');
          if (retry.reason) reason = [reason, '复读' + retry.reason].filter(Boolean).join('，');
          if (page.diagnostic) page.diagnostic.retry = 0;
          if (retry.text.trim()) {
            const second = parseScreenshotText(retry.text, bankNames);
            const repaired = retryScreenshotRows(page, second);
            if (page.diagnostic) {
              page.diagnostic.retry = second.transactions.length;
              page.diagnostic.accepted = Boolean(repaired);
            }
            if (repaired) reviewText = retry.text;
            if (repaired) Object.assign(page, repaired);
          }
        }
        if (page.diagnostic && page.unbilled) {
          page.diagnostic.unmatched = unmatchedChannelAmounts(reviewText, page.transactions);
        }
        if (fallback) issues.push('fallback');
        if (fallback) page.warning = [`${primaryReason}，已使用备用识别，请核对金额和正负号。`, page.warning].filter(Boolean).join(' ');
        if (text.trim() === '') page.error = '未识别到文字，请手动补填或重新上传';
      }
    } catch (error) {
      reason = error instanceof OcrFailure ? error.reason : '图片校验或处理失败';
      page.error = error instanceof ApiError ? error.message : '未识别到这张截图';
    }
    if (page.diagnostic?.unmatched.length) issues.push('unmatched');
    if (page.expectedCount && page.expectedCount !== page.transactions.length) issues.push('count_mismatch');
    if (!page.duplicateOf && !page.transactions.length) issues.push('empty');
    if (!purpose) {
      reviewCount = page.transactions.filter(row => !row.date || !row.description).length;
      if (page.transactions.some(row => !row.date)) issues.push('missing_date');
    }
    recordBillEvent(capture.owner, {
      purpose: purpose ?? 'statement', issues, checks, reviewCount, regions,
      reason, elapsedMs: Date.now() - started,
      batch, page: page.index, ...imageInfo(file.data), bytes: file.data.length, engine: page.diagnostic?.engine,
      expected: page.expectedCount, first: page.diagnostic?.first, retry: page.diagnostic?.retry,
      accepted: page.diagnostic?.accepted, unmatched: page.diagnostic?.unmatched.length,
      preview: page.transactions.length, status: page.error ? 'error' : page.duplicateOf ? 'duplicate' : page.warning || reviewCount || !page.transactions.length ? 'review' : 'ok',
    });
    capture.pages.push(page);
  }
}

export function createScreenshotCapture(owner: number, files: ImageFile[], purpose?: CapturePurpose): string {
  if (files.length === 0 || files.length > FILE_LIMIT) throw new ApiError(400, '每批请选择 1–10 张截图');
  if (running >= 2) throw new ApiError(429, '还有截图正在识别，请稍后再试');
  for (const [id, capture] of captures) {
    if (capture.expiresAt <= Date.now() && capture.status === 'ready') captures.delete(id);
  }
  if (captures.size >= 16) throw new ApiError(429, '待核对批次过多，请稍后再上传');
  const id = randomUUID();
  const capture: Capture = { purpose, owner, expiresAt: Date.now() + TTL_MS, status: 'processing', total: files.length, pages: [] };
  captures.set(id, capture);
  running++;
  void recognizeBatch(id.slice(0, 8), capture, files, purpose).finally(() => {
    capture.status = 'ready';
    capture.expiresAt = Date.now() + TTL_MS;
    running--;
    setTimeout(() => captures.delete(id), TTL_MS).unref();
  });
  return id;
}

export function getScreenshotCapture(owner: number, id: string) {
  const capture = captures.get(id);
  if (!capture || capture.owner !== owner || capture.expiresAt <= Date.now()) throw new ApiError(404, '截图批次已过期或不存在，请重新上传');
  return { purpose: capture.purpose, status: capture.status, total: capture.total, pages: capture.pages };
}

// Compare only with the owner's short-lived upload. An expired batch must not
// prevent a reviewed entry from being saved. Never log values or identifiers.
export function recordReturnSave(owner: number, purpose: CapturePurpose, rows: {
  captureRef?: { id: string; page: number; row: number }; date: string; description: string; amount: number;
}[]) {
  const totals = new Map<string, { page: number; batch: string; added: number; corrected: number }>();
  for (const row of rows) {
    const ref = row.captureRef;
    if (!ref) continue;
    const batch = captures.get(ref.id);
    if (!batch || batch.owner !== owner || batch.purpose !== purpose || batch.expiresAt <= Date.now()) continue;
    const original = batch.pages[ref.page - 1]?.transactions[ref.row - 1];
    if (!original) continue;
    const key = ref.id + ':' + ref.page;
    const count = totals.get(key) ?? { page: ref.page, batch: ref.id.slice(0, 8), added: 0, corrected: 0 };
    count.added++;
    if (row.date !== original.date || row.amount !== Math.round(original.amount * 100) ||
        row.description !== original.description) count.corrected++;
    totals.set(key, count);
  }
  for (const counts of totals.values()) recordBillEvent(owner, { ...counts, submitted: counts.added, purpose, status: 'saved' });
}
