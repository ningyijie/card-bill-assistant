import { request } from 'node:http';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Router } from 'express';
import { z } from 'zod';
import { ApiError, asyncHandler } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { resolveNotificationChannels, sendNotificationChannelBatch } from '../notify/notification.service';
import { requireAuth } from './middleware';
import { attemptLimit } from './security.middleware';
import { getUpgradeRuntimeState } from '../modules/upgrades/upgrade.runtime';

const socketPath = '/app/data/update/nas.sock';
const pref = 'nas.update.daily';
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const install = z.object({ digest, confirm: z.literal(true) }).strict();
interface Status {
  enabled: boolean; busy: boolean; phase: string;
  release?: { version: string; digest: string; available: boolean; compatible: boolean };
}

function call(path: string): Promise<Status> {
  return new Promise((resolve, reject) => {
    const unavailable = () => reject(new ApiError(503, '无法连接更新服务，请检查绿联 Docker 中的 updater 容器'));
    const req = request({ socketPath, path, method: path === '/status' ? 'GET' : 'POST',
      signal: AbortSignal.timeout(4000), agent: false }, res => {
      res.setEncoding('utf8');
      let raw = '';
      res.on('data', part => { raw += part; });
      res.on('error', unavailable);
      res.on('end', () => {
        if (res.statusCode === 404 && path === '/backup') return reject(new ApiError(409, '请在绿联原项目中一并更新 updater 和 app。'));
        if (res.statusCode === 409) return reject(new ApiError(409, '更新服务忙或版本已变化，请稍后重新检查'));
        if (res.statusCode !== 200) return unavailable();
        try { resolve(JSON.parse(raw)); } catch { unavailable(); }
      });
    });
    req.on('error', unavailable);
    req.end();
  });
}

const daily = async () => (await prisma.appSetting.findUnique({ where: { key: pref } }))?.value !== 'off';

export async function checkNasDaily() {
  if (!existsSync(socketPath) || !(await daily())) return;
  let result = await call('/status');
  if (result.busy || result.phase === 'manual') return;
  result = await call('/check');
  for (let i = 0; result.busy && i < 30; i++) {
    await delay(1000);
    result = await call('/status');
  }
  const release = result.release;
  if (result.phase !== 'ready' || !release?.available) return;
  for (const channel of await resolveNotificationChannels()) {
    if (channel.type !== 'bark') continue;
    const key = 'nas.update.sent.' + channel.id;
    if ((await prisma.appSetting.findUnique({ where: { key } }))?.value === release.digest) continue;
    const sent = await sendNotificationChannelBatch(channel, [{
      title: '小管家有新版本 v' + release.version,
      body: release.compatible ? '在设置的关于系统中查看更新说明，确认后升级。' : '本次涉及基础版本或数据库变化，请先查看升级说明。',
      detail: { category: '版本更新', action: '查看更新', path: '/settings?section=about' },
    }]);
    if (sent.ok) await prisma.appSetting.upsert({ where: { key }, create: { key, value: release.digest }, update: { value: release.digest } });
  }
}

const router = Router();
router.use(requireAuth);
router.get('/', asyncHandler(async (_req, res) => {
  if (!existsSync(socketPath)) return res.json({ enabled: false });
  res.json({ ...await call('/status'), daily: await daily() });
}));
router.put('/daily', asyncHandler(async (req, res) => {
  const value = z.object({ enabled: z.boolean() }).strict().parse(req.body).enabled ? 'on' : 'off';
  await prisma.appSetting.upsert({ where: { key: pref }, create: { key: pref, value }, update: { value } });
  res.json({ daily: value === 'on' });
}));
router.post('/check', asyncHandler(async (_req, res) => {
  res.json({ ...await call('/check'), daily: await daily() });
}));
router.post('/backup', attemptLimit(3, 60_000, { countSuccess: true }), asyncHandler(async (req, res) => {
  z.object({ confirm: z.literal(true) }).strict().parse(req.body);
  if (getUpgradeRuntimeState().mode !== 'ready') throw new ApiError(409, '请先完成当前版本的升级处理');
  const enabled = await daily();
  res.status(202).json({ ...await call('/backup'), daily: enabled });
}));
router.post('/install', asyncHandler(async (req, res) => {
  const input = install.parse(req.body);
  if (getUpgradeRuntimeState().mode !== 'ready') throw new ApiError(409, '请先完成当前版本的升级处理');
  const enabled = await daily();
  res.status(202).json({ ...await call('/install/' + input.digest), daily: enabled });
}));
export default router;
