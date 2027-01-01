import fs from 'node:fs';
import http from 'node:http';
import { context, control, storage, preparationError, backup, serverId, checkStartup } from './engine.mjs';
import { install, restore } from './install.mjs';
import { latest, metadata, newer } from './release.mjs';

process.umask(0o077);
const path = storage + '/state.json';
const socket = control + '/nas.sock';
const state = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, 'utf8')) : { history: [] };
let busy = false;
let retryHint;
function persist() {
  fs.writeFileSync(path + '.tmp', JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(path + '.tmp', path);
}
function journal(job) {
  state.job = job;
  persist();
}
function transition(phase, extra = {}) {
  const changed = state.phase !== phase;
  Object.assign(state, extra, { phase });
  if (changed && ['done', 'failed', 'reverted', 'manual'].includes(phase)) {
    state.history.unshift({ phase, at: Date.now(), version: state.target, backup: state.backup, error: state.error });
    state.history = state.history.slice(0, 12);
  }
  if (changed) persist();
}
const failures = {
  pulling: '镜像下载或摘要核对失败，原服务未停止。请重新检查版本。',
  backup: '数据库备份未完成，已取消本次升级，原服务未停止。',
  checking: '未能读取阿里云版本，请检查 NAS 网络后重试。',
  switching: '容器切换未完成，请检查 NAS 上的 app 容器。',
  verifying: '新版未能通过健康检查。',
};

state.databaseBackup ??= { phase: 'idle' };
if (state.databaseBackup.phase === 'running') {
  Object.assign(state.databaseBackup, { phase: 'failed', error: '上次备份意外中断，请核对存储空间后重试。' });
  persist();
}
if (state.job) {
  try {
    await restore(state.job);
    journal(null);
    transition('reverted');
  } catch { transition('manual', { error: '升级被中断，恢复失败，请在绿联 Docker 检查原容器。' }); }
} else if (['checking', 'preparing', 'pulling', 'backup', 'switching', 'verifying'].includes(state.phase)) {
  transition('failed', { error: '更新服务上次意外中断，请重新检查当前版本。' });
}

// 仅通过原项目的共享套接字同步答复。外部 HTTP 路由不接受此操作。
async function beforeMigration(uuid, res) {
  busy = true;
  let located = false;
  try {
    const ctx = await context();
    checkStartup(ctx, uuid);
    const { version } = metadata(ctx.app.Config.Labels);
    located = true;
    const file = await backup(ctx.db, false, uuid);
    const receipt = { version, file, completed: Date.now() };
    state.upgradeBackup = receipt;
    persist();
    console.info('[NAS] 升级前数据库备份已校验', version, file);
    res.writeHead(200, { 'Content-Type':'application/json' }).end(JSON.stringify(receipt));
  } catch (err) {
    console.error('[NAS] 已阻止数据库迁移。', located ? '请核对 MySQL、剩余空间及备份卷。' : preparationError(err));
    res.writeHead(503).end();
  } finally { busy = false; }
}

async function saveDatabase() {
  busy = true;
  const task = state.databaseBackup;
  Object.assign(task, { phase: 'running', error: '', started: Date.now() });
  persist();
  let located = false;
  try {
    const { db } = await context();
    located = true;
    const file = await backup(db, true);
    Object.assign(task, { phase: 'done', file, completed: Date.now() });
  } catch (err) {
    Object.assign(task, { phase: 'failed', error: located ?
      '未能完成数据库导出、校验或文件整理，请检查数据库和备份卷。' : preparationError(err) });
  } finally {
    persist();
    busy = false;
  }
}

async function run(expected) {
  busy = true;
  state.target = expected ? state.release?.version : undefined;
  state.release = null;
  state.bytes = 0;
  state.backup = null;
  state.cleanup = false;
  state.error = '';
  try {
    transition('preparing');
    const ctx = await context({ onRetry: message => { retryHint = message; } });
    retryHint = undefined;
    const current = metadata(ctx.app.Config.Labels);
    transition('checking');
    const next = await latest(ctx.repo);
    const available = newer(next.version, current.version);
    const compatible = current.schema === next.schema && current.version.split('-')[0] === next.version.split('-')[0];
    state.release = { version: next.version, notes: next.notes, digest: next.digest, available, compatible };
    state.checked = Date.now();
    if (!expected) { transition('ready'); return; }
    if (next.digest !== expected || !available || !compatible) {
      transition('failed', { error: '可用版本已变化或涉及数据库升级，请重新检查。' });
      return;
    }
    transition('preparing');
    await install(ctx, next, transition, journal);
    if (state.phase === 'done') state.release.available = false;
    persist();
  } catch (error) {
    transition(state.job ? 'manual' : 'failed', { error: state.job
      ? '自动恢复失败，请在绿联 Docker 检查 app 和原容器。' : state.phase === 'preparing' ? preparationError(error) : (failures[state.phase] || '检查或升级失败。') });
  } finally { busy = false; retryHint = undefined; }
}

fs.rmSync(socket, { force: true });
const server = http.createServer({ maxHeaderSize: 2048, requestTimeout: 5000 }, (req, res) => {
  const status = () => {
    const { job, ...view } = state;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ...view, enabled: true, startupBackup: true, busy, retryHint, phase: state.phase || 'idle' }));
  };
  if (req.method === 'GET' && req.url === '/status') return status();
  if (req.method === 'POST' && req.url.startsWith('/before-migrate/')) {
    const uuid = req.url.slice('/before-migrate/'.length);
    if (!serverId.test(uuid)) return res.writeHead(400).end();
    if (busy || state.job || state.phase === 'manual') return res.writeHead(409).end();
    return void beforeMigration(uuid, res);
  }
  const digest = req.url.match(/^\/install\/(sha256:[0-9a-f]{64})$/)?.[1];
  const manual = req.url === '/backup';
  if (req.method !== 'POST' || (!digest && req.url !== '/check' && !manual)) return res.writeHead(404).end();
  if (busy || state.job || state.phase === 'manual' || (digest && (state.release?.digest !== digest || !state.release.available || !state.release.compatible)))
    return res.writeHead(409).end();
  void (manual ? saveDatabase() : run(digest)).catch(() => { process.exitCode = 1; server.close(); });
  status();
});
server.listen(socket, () => {
  fs.chownSync(socket, 0, 1000);
  fs.chmodSync(socket, 0o660);
});
