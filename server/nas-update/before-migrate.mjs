import fs from 'node:fs';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { control, serverId } from './engine.mjs';

// /tmp 属于本次 app 容器。绿联重新创建容器会重新备份，普通重启不轮换副本。
const marker = '/tmp/nas-startup-verified.json';
const dumpName = /^backup-\d+\.sql\.gz$/;
function call(path, timeout) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: control + '/nas.sock', path, agent: false,
      method: path === '/status' ? 'GET' : 'POST', signal: AbortSignal.timeout(timeout) }, async res => {
      try {
        let raw = '';
        for await (const chunk of res) raw += chunk;
        if (res.statusCode !== 200) throw Error('updater');
        resolve(JSON.parse(raw));
      } catch (err) { reject(err); }
    });
    req.on('error', reject);
    req.end();
  });
}

export async function protect({ uuid, version, empty, current, previous }, talk = call, wait = delay) {
  if (!serverId.test(uuid)) throw Error('identity');
  if (empty) return { kind: 'new' };
  if (current && previous?.uuid === uuid && previous.version === version) return { kind: 'restart' };
  for (let attempt = 0; attempt < 60; attempt++) {
    const status = await talk('/status', 3000).catch(() => null);
    // 网页安装已经完成了备份，更新器正等候新 app 健康检查。仅在没有待执行迁移时复用。
    if (current && status?.busy && status.target === version && dumpName.test(status.backup) &&
        ['switching', 'verifying'].includes(status.phase)) return { kind: 'web', file: status.backup };
    if (status?.phase === 'manual') throw Error('manual');
    if (status?.startupBackup && status.busy === false) {
      // 只允许重试上面的只读检查。提交后等待同一个请求的结果，不采信历史记录。
      const receipt = await talk('/before-migrate/' + uuid, 360000);
      if (receipt?.version !== version || !dumpName.test(receipt.file) || !Number.isSafeInteger(receipt.completed))
        throw Error('receipt');
      return { kind: 'verified', file: receipt.file };
    }
    await wait(2000);
  }
  throw Error('not ready');
}

async function run() {
  if (!fs.existsSync('nas-update/guard-required') && !fs.existsSync(control)) return;
  const { prisma } = await import('../src/lib/prisma.ts');
  const { APP_DISPLAY_VERSION: version } = await import('../src/version.ts');
  try {
    const identity = async () => {
      const [db] = await prisma.$queryRawUnsafe('SELECT CAST(@@server_uuid AS CHAR) AS sid, DATABASE() AS dbname');
      if (db.dbname !== 'due_reminder' || !serverId.test(db.sid)) throw Error('identity');
      return db.sid;
    };
    const uuid = await identity();
    const rows = await prisma.$queryRawUnsafe('SELECT TABLE_NAME AS tbl FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()');
    const names = new Set(rows.map(row => row.tbl.toLowerCase()));
    const empty = names.size === 0;
    if (!empty && !['admin','card','bill','appsetting','_prisma_migrations'].every(t => names.has(t))) throw Error('schema');
    let current = false, previous;
    if (!empty) {
      const applied = await prisma.$queryRawUnsafe('SELECT migration_name AS name, finished_at IS NOT NULL AS finished FROM _prisma_migrations WHERE rolled_back_at IS NULL');
      if (applied.some(row => !Number(row.finished))) throw Error('unfinished');
      const migrations = fs.readdirSync('prisma/migrations', { withFileTypes: true }).filter(f => f.isDirectory());
      current = migrations.length > 0 && migrations.every(f => applied.some(row => row.name === f.name));
    }
    try { previous = JSON.parse(fs.readFileSync(marker, 'utf8')); } catch { /* 新容器无标记 */ }
    if (!empty && !current && previous?.uuid === uuid && previous.version === version && previous.kind === 'verified')
      throw Error('interrupted');
    if (!empty && !current) console.info('[NAS] 等待原项目 updater 备份旧数据库，完成前不执行迁移。');
    const result = await protect({ uuid, version, empty, current, previous });
    if (await identity() !== uuid) throw Error('identity');
    if (result.kind !== 'restart') {
      fs.writeFileSync(marker + '.tmp', JSON.stringify({ uuid, version, ...result }), { mode: 0o600 });
      fs.renameSync(marker + '.tmp', marker);
    }
    if (result.file) console.info('[NAS] 升级前数据库备份已确认', result.file);
  } finally { await prisma.$disconnect(); }
}

if (import.meta.main) {
  try { await run(); }
  catch (err) {
    console.error('[NAS] 数据库迁移已暂停。', ['unfinished','interrupted'].includes(err?.message)
      ? '上次迁移未完成，请保留备份和数据卷并检查日志。'
      : '请检查原数据库、剩余空间及 app 和 updater 是否一并更新。请勿重新初始化。');
    process.exitCode = 1;
  }
}
