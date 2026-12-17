import { setTimeout as delay } from 'node:timers/promises';
import * as docker from './engine.mjs';

export async function healthy(container, version) {
  const network = Object.values(container.NetworkSettings.Networks)[0];
  if (!container.State.Running || !/^\d+\.\d+\.\d+\.\d+$/.test(network?.IPAddress)) return false;
  const base = 'http://' + network.IPAddress + ':3000';
  const read = async path => {
    const r = await fetch(base + path, { redirect: 'error', signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw Error('health');
    return r.json();
  };
  const [health, info] = await Promise.all([read('/api/health'), read('/api/app')]);
  return health.ok === true && health.ready && health.upgradeMode !== 'failed' && info.version === version;
}

export async function restore(job, engine = docker) {
  const previous = await engine.inspect(job.previous);
  // 只允许撤回这次创建的容器，名称冲突或外部重建时不删除其他容器。
  if (job.next) {
    const candidate = await engine.inspect(job.next).catch(e => { if (e.message !== 'Docker 404') throw e; });
    if (candidate && candidate.Id !== previous.Id && candidate.Config.Labels['io.card-bill.install'] === job.token)
      await engine.remove(candidate.Id);
  }
  if (previous.Name !== '/' + job.name) await engine.renameContainer(previous.Id, job.name);
  if (!previous.State.Running) await engine.start(previous.Id);
}

// 停机前先下载并校验。只有同一基础版本且数据库迁移完全相同的版本可走此路径。
export async function install({ app, db, repo }, release, transition, journal, engine = docker, probe = healthy) {
  const settings = docker.spec(app);
  const job = { previous: app.Id, name: app.Name.slice(1), token: crypto.randomUUID() };
  settings.Labels['io.card-bill.install'] = job.token;
  transition('pulling');
  await engine.pull(repo, release, bytes => transition('pulling', { bytes }));
  if ((await engine.inspect(job.name)).Id !== app.Id) throw Error('changed');
  transition('backup');
  const backup = await engine.backup(db);
  transition('switching', { backup });
  journal(job);
  try {
    await engine.stop(app.Id);
    await engine.renameContainer(app.Id, job.name + '-nas-previous');
    job.next = job.name;
    journal(job);
    job.next = await engine.create(job.name, settings, release.config);
    journal(job);
    const candidate = await engine.inspect(job.next);
    if (candidate.Image !== release.config) throw Error('digest');
    await engine.start(job.next);
    transition('verifying');
    const end = Date.now() + 150000;
    let success = false;
    while (Date.now() < end) {
      const current = await engine.inspect(job.next);
      if (current.RestartCount > 1 || current.State.Status === 'exited') break;
      if (await probe(current, release.version).catch(() => false)) { success = true; break; }
      await delay(2000);
    }
    if (!success) throw Error('health');
    journal(null);
  } catch {
    await restore(job, engine);
    journal(null);
    transition('reverted');
    return;
  }
  await engine.remove(app.Id).catch(() => transition('done', { cleanup: true }));
  transition('done');
}
