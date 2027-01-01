import { randomUUID } from 'node:crypto';
import { Router, raw } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ApiError, asyncHandler } from '../lib/errors';
import { applyChanges, snapshot, syncInput } from '../modules/local/sync';
import { requireAuth, type AuthedRequest } from './middleware';
import { attemptLimit } from './security.middleware';

import { allowPhone, issuePhoneCode } from '../modules/local/phone';

const router = Router();
const local = Router();
local.use(requireAuth);
local.post('/phone-code', attemptLimit(10, 60_000, { countSuccess: true }), asyncHandler(async (req, res) => {
  res.json(issuePhoneCode(res.locals.localIssuer, req.body?.site));
}));
const owner = (req: AuthedRequest) => req.adminId!;

router.get('/', asyncHandler(async (req, res) => {
  res.json(await snapshot(owner(req)));
}));

router.post('/sync', asyncHandler(async (req, res) => {
  const input = syncInput.parse(req.body);
  try {
    res.json(await prisma.$transaction(tx => applyChanges(tx, owner(req), input),
      { isolationLevel: 'Serializable', timeout: 15_000 }));
  } catch (error) {
    if (['P2034', 'P2025', 'P2003'].includes((error as { code: string }).code)) {
      throw new ApiError(409, '其他设备正在更新，请刷新后重新核对');
    }
    throw error;
  }
}));

const metadata = { id: true, createdAt: true };
router.get('/backups', asyncHandler(async (req, res) => {
  res.json(await prisma.deviceBackup.findMany({ where: { adminId: owner(req) }, select: metadata, orderBy: { createdAt: 'desc' } }));
}));

// 不在服务端解密。单独限制密文大小，不扩大正常 JSON 接口的上限。
const envelope = z.object({
  format: z.literal('card-local-v1'), salt: z.string().regex(/^[A-Za-z0-9+/]{22}==$/),
  iv: z.string().regex(/^[A-Za-z0-9+/]{16}$/), content: z.string().min(48).base64(),
}).strict();
router.post('/backups', attemptLimit(20, 60_000, { countSuccess: true }),
  raw({ type: 'application/octet-stream', limit: '8mb', inflate: false }), asyncHandler(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new ApiError(400, '请选择加密备份');
    let payload: Buffer;
    try {
      const parsed = envelope.parse(JSON.parse(req.body.toString('utf8')));
      payload = Buffer.from(JSON.stringify(parsed));
    } catch { throw new ApiError(400, '备份格式不正确'); }
    const adminId = owner(req);
    const backup = await prisma.$transaction(async tx => {
      if (await tx.deviceBackup.count({ where: { adminId } }) >= 10) {
        throw new ApiError(409, '已保存 10 份备份，请先导出并删除旧备份');
      }
      return tx.deviceBackup.create({ data: { id: randomUUID(), adminId, payload: new Uint8Array(payload) }, select: metadata });
    }, { isolationLevel: 'Serializable' });
    res.status(201).json(backup);
  }));

router.get('/backups/:id', asyncHandler(async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  const saved = await prisma.deviceBackup.findFirst({ where: { id, adminId: owner(req) }, select: { payload: true } });
  if (!saved) throw new ApiError(404, '没有找到这份备份');
  res.type('application/octet-stream').attachment('card-local-' + id + '.json').send(Buffer.from(saved.payload));
}));
router.delete('/backups/:id', asyncHandler(async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  const result = await prisma.deviceBackup.deleteMany({ where: { id, adminId: owner(req) } });
  if (!result.count) throw new ApiError(404, '没有找到这份备份');
  res.json({ ok: true });
}));
local.use(router);
export const phoneRoutes = Router().use(allowPhone, router);
export default local;
