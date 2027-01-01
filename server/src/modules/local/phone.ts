import { randomBytes } from 'node:crypto';
import type { RequestHandler } from 'express';
import { ApiError } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { sessionRevoked, sessionVersion } from '../auth/session';

type Owner = { adminId: number; id: string; version: string; expires: number };
type Grant = Owner & { site: string; until: number; pending: boolean };
const grants = new Map<string, Grant>();
const token = () => randomBytes(32).toString('base64url');
const clean = () => {
  const now = Date.now();
  for (const [key, entry] of grants) if (entry.until <= now) grants.delete(key);
};

// 仅用户在已登录的 NAS 上确认过的具体站点可交换一次性连接码。
// 不发放浏览器会话，NAS 重启、管理员退出或改密后连接失效。
export function issuePhoneCode(owner: Owner, site: unknown) {
  if (typeof site !== 'string' || !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.chatgpt\.site$/.test(site)
      || new URL(site).origin !== site) throw new ApiError(400, '请核对卡序私人站点地址');
  if (!owner || owner.expires <= Date.now()) throw new ApiError(401, '请先登录');
  clean();
  for (const [key, grant] of grants) {
    if (grant.id === owner.id && grant.site === site && grant.pending) grants.delete(key);
  }
  if (grants.size >= 100) throw new ApiError(429, '连接较多，请稍后再试');
  const code = token();
  grants.set(code, { ...owner, site, until: Math.min(owner.expires, Date.now() + 120_000), pending: true });
  return { code };
}

export const allowPhone: RequestHandler = async (req, res, next) => {
  res.set('Cache-Control','no-store');
  res.vary('Origin');
  const site = req.get('Origin');
  const exchange = req.path === '/connect' && req.method === 'POST';
  const disconnect = req.path === '/disconnect' && req.method === 'POST';
  clean();
  if (!site || ![...grants.values()].some(g => g.site === site)) {
    res.status(403).json({ error: '请在 NAS 重新授权本站点' });
    return;
  }
  res.set('Access-Control-Allow-Origin', site);
  if (req.method === 'OPTIONS') {
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET, POST');
    res.status(204).end();
    return;
  }
  const key = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('Authorization') || '')?.[1] || '';
  const grant = grants.get(key);
  if (req.get('Cookie') || !grant || grant.site !== site || grant.pending !== exchange) {
    res.status(401).json({ error: '连接码无效或已使用，请重新连接' });
    return;
  }
  if (disconnect) {
    grants.delete(key);
    res.status(204).end();
    return;
  }
  // 明确列出手机可使用的接口。即使日后新增管理接口也不会自动开放。
  if (!exchange && !(req.method === 'GET' && /^(\/|\/backups(?:\/[a-f0-9-]{36})?)$/.test(req.path))
      && !(req.method === 'POST' && ['/sync','/backups'].includes(req.path))) {
    res.status(403).json({ error: '此操作需要在 NAS 网页中执行' });
    return;
  }
  try {
    const [version, gone, admin] = await Promise.all([
      sessionVersion(prisma), sessionRevoked(grant.id),
      prisma.admin.findUnique({ where: { id: grant.adminId }, select: { id: true } }),
    ]);
    if (version !== grant.version || gone || !admin || grants.get(key) !== grant || grant.until <= Date.now()) {
      grants.delete(key);
      res.status(401).json({ error: '连接已结束，请重新配对' });
      return;
    }
    if (exchange) {
      grants.delete(key);
      const access = token();
      const until = Math.min(grant.expires, Date.now() + 30 * 60_000);
      grants.set(access, { ...grant, until, pending: false });
      res.json({ access, until });
      return;
    }
    Object.assign(req, { adminId: grant.adminId });
    next();
  } catch (error) { next(error); }
};
