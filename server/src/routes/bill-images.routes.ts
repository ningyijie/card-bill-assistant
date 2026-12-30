import { billArchive } from '../modules/bills/screenshot-archive';
import { billEventHistory, recordBillEvent, setBillArchive } from '../modules/bills/screenshot-log';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { afterSpendImport } from '../modules/bills/after-spend-import';
import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { ApiError, asyncHandler } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { citicEmailSummary, saveScreenshotBill, screenshotBillSchema, saveUnbilledScreenshot, unbilledScreenshotSchema } from '../modules/bills/screenshot-bills';
import { createScreenshotCapture, getScreenshotCapture, readScreenshotUpload, SCREENSHOT_UPLOAD_LIMIT } from '../modules/bills/screenshot-upload';
import { requireAuth, type AuthedRequest } from './middleware';
import { attemptLimit } from './security.middleware';

const router = Router();
setBillArchive(billArchive);
const SHORTCUT_KEY = 'billImageShortcutKey';
const captureId = z.uuid();
const shortcutKeySchema = z.object({ owner: z.number().int().positive(), hash: z.string().regex(/^[0-9a-f]{64}$/) });
const upload = express.raw({
  type: ['image/png', 'image/jpeg', 'application/zip', 'application/x-zip-compressed', 'application/octet-stream', 'multipart/form-data'],
  limit: SCREENSHOT_UPLOAD_LIMIT,
});

const ownerOf = (req: Request) => (req as AuthedRequest).adminId!;
const digest = (token: string) => createHash('sha256').update(token).digest();

async function uploadBatch(req: Request, owner: number) {
  const images = await readScreenshotUpload(req.get('Content-Type') ?? '', req.body);
  const purpose = z.enum(['plans', 'receipts', 'debit']).optional().parse(req.query.purpose);
  const id = createScreenshotCapture(owner, images, purpose);
  return { id, reviewPath: '/bills?capture=' + id };
}

router.post('/shortcut', attemptLimit(20, 60_000, { countSuccess: true }),
  asyncHandler(async (req, res, next) => {
    const token = req.get('Authorization')?.match(/^Bearer ([0-9a-f]{64})$/i)?.[1];
    if (!token) throw new ApiError(401, '请在快捷指令里设置截图上传密钥');
    const row = await prisma.appSetting.findUnique({ where: { key: SHORTCUT_KEY } });
    const key = shortcutKeySchema.safeParse(row ? JSON.parse(row.value) : null);
    if (!key.success || !timingSafeEqual(digest(token), Buffer.from(key.data.hash, 'hex'))) {
      throw new ApiError(401, '截图上传密钥无效或已停用');
    }
    (req as AuthedRequest).adminId = key.data.owner;
    next();
  }), upload, asyncHandler(async (req, res) => {
    res.status(202).json(await uploadBatch(req, ownerOf(req)));
  }),
);

router.use(requireAuth);

router.post('/shortcut-key', asyncHandler(async (req, res) => {
  const token = randomBytes(32).toString('hex');
  const value = JSON.stringify({ owner: ownerOf(req), hash: digest(token).toString('hex') });
  await prisma.appSetting.upsert({ where: { key: SHORTCUT_KEY }, update: { value }, create: { key: SHORTCUT_KEY, value } });
  res.status(201).json({ token });
}));

router.delete('/shortcut-key', asyncHandler(async (_req, res) => {
  await prisma.appSetting.deleteMany({ where: { key: SHORTCUT_KEY } });
  res.json({ ok: true });
}));

router.post('/', attemptLimit(20, 60_000, { countSuccess: true }), upload, asyncHandler(async (req, res) => {
  res.status(202).json(await uploadBatch(req, ownerOf(req)));
}));

router.get('/logs/recent', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await billEventHistory(ownerOf(req)));
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const capture = getScreenshotCapture(ownerOf(req), captureId.parse(req.params.id));
  if (capture.purpose || capture.status !== 'ready') return res.json(capture);
  const pages = await Promise.all(capture.pages.map(async page => {
    if (page.unbilled || !page.transactions.length) return page;
    const fields = await citicEmailSummary(page.fields);
    if (!fields) return page;
    return { ...page, fields, warning: ['已沿用中信邮件账单的日期和应还信息。', page.warning].filter(Boolean).join(' ') };
  }));
  res.json({ ...capture, pages });
}));

router.post('/:id/bills', asyncHandler(async (req, res) => {
  const capture = getScreenshotCapture(ownerOf(req), captureId.parse(req.params.id));
  if (capture.status !== 'ready') throw new ApiError(409, '截图仍在识别，请稍等');
  const input = screenshotBillSchema.parse(req.body);
  const result = await saveScreenshotBill(input);
  recordBillEvent(ownerOf(req), { batch: String(req.params.id).slice(0, 8), submitted: input.transactions?.length ?? 0, status: result.status, duplicates: result.status === 'official' ? undefined : result.duplicateTransactions });
  res.json(result);
  afterSpendImport();
}));

router.post('/:id/transactions', asyncHandler(async (req, res) => {
  const capture = getScreenshotCapture(ownerOf(req), captureId.parse(req.params.id));
  if (capture.status !== 'ready') throw new ApiError(409, '截图仍在识别，请稍等');
  const input = unbilledScreenshotSchema.parse(req.body);
  const result = await saveUnbilledScreenshot(input);
  recordBillEvent(ownerOf(req), { batch: String(req.params.id).slice(0, 8), submitted: input.transactions?.length ?? 0, status: 'unbilled', added: result.added, duplicates: result.duplicates });
  res.json(result);
  afterSpendImport();
}));

export default router;
