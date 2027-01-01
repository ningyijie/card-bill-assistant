import http from 'node:http';
import { hostname, networkInterfaces } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { createWriteStream, createReadStream } from 'node:fs';
import { readFile, link, rm, readdir, open } from 'node:fs/promises';
import { label, repoPattern } from './release.mjs';

const enc = encodeURIComponent;
const compose = 'com.docker.compose.';
const id = /^[a-f0-9]{64}$/;
export const control = '/app/data/update';
export const storage = '/var/lib/nas-updater';

function stream(path, body, timeout = 30000, method = body === undefined ? 'GET' : 'POST') {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: '/var/run/docker.sock', method, path, agent: false,
      headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(timeout) }, res => {
      if (res.statusCode >= 200 && res.statusCode < 300) return resolve(res);
      res.resume();
      reject(Error('Docker ' + res.statusCode));
    });
    req.once('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function api(path, body, timeout, method) {
  const res = await stream(path, body, timeout, method);
  let raw = '';
  res.setEncoding('utf8');
  for await (const chunk of res) raw += chunk;
  return raw && JSON.parse(raw);
}

export const inspect = name => api('/containers/' + enc(name) + '/json');
export const stop = key => api('/containers/' + enc(key) + '/stop?t=40', {}, 55000);
export const start = key => api('/containers/' + enc(key) + '/start', {});
export const renameContainer = (key, name) => api('/containers/' + enc(key) + '/rename?name=' + enc(name), {});
export const remove = key => api('/containers/' + enc(key) + '?force=1', undefined, 30000, 'DELETE');

// 仅面向页面返回固定提示，不转发 Docker 响应、挂载路径或数据库连接串。
class DeploymentError extends Error {}
export function preparationError(error) {
  if (error instanceof DeploymentError) return error.message;
  if (error?.message === 'metadata') return 'app 镜像缺少有效的版本或迁移标记，请核对是否使用定制版镜像。';
  if (['EACCES', 'EPERM', 'ENOENT', 'ECONNREFUSED'].includes(error?.code))
    return 'updater 无法连接 Docker，请检查它的 docker.sock 挂载和访问权限。';
  if (error?.message === 'Docker 404') return 'Docker 返回 404，请确认项目重建完成后重新检查。';
  if (/^Docker \d{3}$/.test(error?.message)) return 'Docker 接口返回 ' + error.message.slice(7) + '，请检查更新服务与 Docker 的连接。';
  return '读取部署信息失败，请确认项目服务均已启动后重新检查。';
}

export function checkServices(self, app, db) {
  const volume = self.Mounts.find(m => m.Destination === control && m.Type === 'volume');
  if (app.Config.Image !== self.Config.Image)
    throw new DeploymentError('app 和 updater 的镜像地址或标签不同，请在原项目中使用相同的 ACR 地址和 nas-custom 标签。');
  if (!volume || !app.Mounts.some(m => m.Destination === control && m.Name === volume.Name && !m.RW))
    throw new DeploymentError('控制卷配置不匹配。请确认 updater 和 app 共用 update-control，且 app 以只读方式挂载。');
  if (!/^(?:docker\.io\/(?:library\/)?)?mysql:8\.4(?:\.\d+)?$/.test(db.Config.Image))
    throw new DeploymentError('db 镜像不符合网页升级支持的 mysql:8.4 配置。请保留原数据库，使用绿联 Docker 更新应用。');
  if (!db.Config.Env.includes('MYSQL_DATABASE=due_reminder') || !db.Config.Env.includes('MYSQL_USER=reminder'))
    throw new DeploymentError('db 的数据库名或用户名与自动备份要求不符，请保留原配置，通过绿联 Docker 更新应用。');
  if (!app.Config.Env.some(e => /^DATABASE_URL=mysql:\/\/reminder:[^@]+@db:3306\/due_reminder(?:\?|$)/.test(e)))
    throw new DeploymentError('app 的 DATABASE_URL 不符合网页升级要求，请核对数据库服务名、端口和库名。不要发送密码。');
}

class DiscoveryError extends DeploymentError {}

async function identity() {
  const mounts = await readFile('/proc/self/mountinfo', 'utf8').catch(() => '');
  return { mounts, hostname: hostname(), interfaces: Object.values(networkInterfaces()).flat() };
}

// 只读取内核报告的本容器文件挂载，不采信可被 Compose 覆写的 HOSTNAME 环境变量。
function mountedId(mounts) {
  const ids = new Set();
  for (const line of mounts.split('\n')) {
    const [, , , root, target] = line.split(' ', 5);
    const match = root?.match(/\/containers\/([a-f0-9]{64})\/(hostname|hosts|resolv\.conf)$/);
    if (match && target === '/etc/' + match[2]) ids.add(match[1]);
  }
  if (ids.size > 1) throw new DeploymentError('updater 的容器标识冲突，已停止检查。请核对更新服务的挂载。');
  return [...ids][0];
}

async function lookup(read, path, stage) {
  try { return await read(path); }
  catch (error) {
    if (error.message === 'Docker 404') throw new DiscoveryError(stage + '时 Docker 返回 404');
    throw error;
  }
}

function list(read, label, stage) {
  const filters = enc(JSON.stringify({ label: [compose + label] }));
  return lookup(read, '/containers/json?all=1&filters=' + filters, stage);
}

async function details(read, key, service) {
  const item = await lookup(read, '/containers/' + enc(key) + '/json', '读取 ' + service + ' 容器');
  if (!id.test(item.Id) || item.Id !== key || item.Config.Labels?.[compose + 'service'] !== service)
    throw new DeploymentError(service + ' 的容器标识或 Compose 服务标签不匹配，已停止检查。');
  if (item.State?.Status !== 'running') throw new DiscoveryError(service + ' 容器未运行');
  return item;
}

async function locateUpdater(read, local) {
  const key = mountedId(local.mounts);
  if (key) return details(read, key, 'updater');

  // 部分 NAS 不展示宿主机挂载路径。容器名可重复使用，必须由本地网卡和主机名共同确认。
  const items = await list(read, 'service=updater', '查询 updater 列表');
  const matches = items.filter(c => c.State === 'running' && id.test(c.Id) &&
    c.Labels?.[compose + 'service'] === 'updater' &&
    Object.values(c.NetworkSettings?.Networks ?? {}).some(net => local.interfaces.some(n =>
      !n.internal && n.address && n.mac && n.mac !== '00:00:00:00:00:00' &&
      net.IPAddress === n.address && net.MacAddress?.toLowerCase() === n.mac.toLowerCase())));
  if (matches.length !== 1) throw new DiscoveryError('通过本机网卡匹配到 ' + matches.length + ' 个 updater 容器');
  const self = await details(read, matches[0].Id, 'updater');
  if (!local.hostname || self.Config.Hostname !== local.hostname)
    throw new DeploymentError('updater 主机名与本机网络身份不一致，已停止检查。请核对 Docker 挂载和项目网络。');
  return self;
}

async function discover(read, local) {
  const self = await locateUpdater(read, local);
  const project = self.Config.Labels[compose + 'project'];
  const repo = self.Config.Image.replace(/:nas-custom$/, '');
  if (!project) throw new DeploymentError('updater 缺少 Compose 项目标签，请从原项目启动更新服务。');
  if (!repoPattern.test(repo) || self.Config.Image !== repo + ':nas-custom')
    throw new DeploymentError('updater 镜像地址不符合要求，请使用阿里云 ACR 仓库的 nas-custom 标签。');
  const items = await list(read, 'project=' + project, '查询 Compose 项目');
  const find = async name => {
    const matches = items.filter(c => c.Labels?.[compose + 'project'] === project &&
      c.Labels[compose + 'service'] === name && !c.Names.some(n => n.endsWith('-nas-previous')));
    if (matches.length !== 1) throw new DiscoveryError('当前 Compose 项目中找到 ' + matches.length + ' 个 ' + name + ' 容器');
    const item = await details(read, matches[0].Id, name);
    if (item.Config.Labels[compose + 'project'] !== project)
      throw new DeploymentError(name + ' 的 Compose 项目标签发生变化，已停止检查。');
    return item;
  };
  const app = await find('app'), db = await find('db');
  checkServices(self, app, db);
  return { repo, app, db, self };
}

// 仅重试只读查询，每轮重新定位所有服务，不重放备份、停机或切换操作。
export async function context({ read = api, local = identity, wait = delay, onRetry = () => {} } = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return await discover(read, await local()); }
    catch (error) {
      if (!(error instanceof DiscoveryError)) throw error;
      if (attempt === 2) throw new DeploymentError(error.message + '，已重试 2 次。请确认原项目的 updater、app 和 db 各有一个运行中的容器，重建完成后重新检查。');
      onRetry(error.message + '，正在重新定位容器（' + (attempt + 1) + '/2）。');
      await wait(attempt === 0 ? 1000 : 3000);
    }
  }
}

// 只支持本项目的标准卷和单个 Compose 网络，遇到额外宿主机挂载或权限时保留原容器。
export function spec(app) {
  const { Config: cfg, HostConfig: host } = app;
  const networks = Object.keys(app.NetworkSettings.Networks);
  if (!id.test(app.Id) || cfg.User !== 'node' || host.Privileged || host.CapAdd?.length || host.Devices?.length ||
      host.DeviceRequests?.length || host.SecurityOpt?.length || host.PidMode || host.IpcMode === 'host')
    throw new DeploymentError('app 的运行用户、设备或安全配置不支持网页替换，请保留原配置，通过绿联 Docker 更新。');
  if (networks.length !== 1 || host.NetworkMode !== networks[0] || ['host', 'none', 'bridge'].includes(networks[0]))
    throw new DeploymentError('app 网络不符合单个 Compose 网络要求，请通过绿联 Docker 更新。');
  if (app.Mounts.some(m => m.Type !== 'volume' || ![control, '/app/data/skins'].includes(m.Destination)) ||
      !app.Mounts.some(m => m.Destination === '/app/data/skins'))
    throw new DeploymentError('app 缺少皮肤卷或有额外挂载，请保留原数据卷，通过绿联 Docker 更新。');
  if (!host.PortBindings?.['3000/tcp'] || (cfg.Env.find(e => e.startsWith('PORT=')) || 'PORT=3000') !== 'PORT=3000')
    throw new DeploymentError('app 容器内部端口应为 3000/tcp，请核对端口映射。NAS 外部端口可以不同。');
  const labels = Object.fromEntries(Object.entries(cfg.Labels).filter(([k]) => !k.startsWith(label) &&
    !k.startsWith('org.opencontainers.') && k !== compose + 'image'));
  const keep = ['PortBindings', 'RestartPolicy', 'NetworkMode', 'LogConfig', 'Memory', 'MemorySwap', 'NanoCpus',
    'CpuShares', 'CpuQuota', 'CpuPeriod', 'PidsLimit', 'ShmSize', 'ExtraHosts', 'Dns', 'DnsOptions', 'DnsSearch',
    'CapDrop', 'ReadonlyRootfs', 'Ulimits', 'Init', 'Tmpfs', 'OomKillDisable', 'CpusetCpus'];
  const options = Object.fromEntries(keep.filter(k => host[k] != null).map(k => [k, host[k]]));
  return {
    Image: cfg.Image, Env: cfg.Env.filter(v => !/^(PATH|NODE_VERSION|YARN_VERSION|NODE_ENV|WECHAT_ARTICLE_CHROMIUM|SCREENSHOT_OCR_PYTHON)=/.test(v)),
    ExposedPorts: cfg.ExposedPorts, Labels: labels, Healthcheck: cfg.Healthcheck,
    HostConfig: { ...options, Mounts: app.Mounts.map(m => ({ Type: 'volume', Source: m.Name, Target: m.Destination, ReadOnly: !m.RW })) },
    NetworkingConfig: { EndpointsConfig: { [networks[0]]: { Aliases: [...new Set(['app', ...(app.NetworkSettings.Networks[networks[0]].Aliases || [])])] } } },
  };
}

export async function pull(repo, release, progress) {
  const res = await stream('/images/create?fromImage=' + enc(repo) + '&tag=nas-custom', {}, 1800000);
  const layers = new Map();
  for await (const line of createInterface({ input: res, crlfDelay: Infinity })) {
    if (!line) continue;
    const update = JSON.parse(line);
    if (update.error || update.errorDetail) throw Error('pull');
    if (update.id && update.status === 'Downloading' && update.progressDetail?.current) {
      layers.set(update.id, update.progressDetail.current);
      progress([...layers.values()].reduce((a, b) => a + b, 0));
    }
  }
  const image = await api('/images/' + enc(repo + ':nas-custom') + '/json');
  if (image.Id !== release.config || !image.RepoDigests?.includes(repo + '@' + release.digest)) throw Error('digest');
}

export async function create(name, settings, config) {
  settings.Labels[compose + 'image'] = config;
  const item = await api('/containers/create?name=' + enc(name), settings);
  return item.Id;
}

// Docker 非 TTY 数据按 8 字节帧头复用 stdout / stderr，备份只允许 SQL 输出。
async function* stdout(source) {
  let buffer = Buffer.alloc(0), bytes = 0;
  for await (const chunk of source) {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 8) {
      const size = buffer.readUInt32BE(4);
      if (size > 16777216 || buffer[0] !== 1) throw Error('dump');
      if (buffer.length < size + 8) break;
      yield buffer.subarray(8, size + 8);
      bytes += size;
      buffer = buffer.subarray(size + 8);
    }
  }
  if (buffer.length || bytes < 512) throw Error('incomplete');
}

export async function verifyDump(file, requireLedger = false) {
  await pipeline(createReadStream(file), createGunzip(), async chunks => {
    let size = 0, tail = Buffer.alloc(0);
    const tables = new Set(['admin', 'appsetting', 'card', 'bill', '_prisma_migrations']);
    for await (const chunk of chunks) {
      size += chunk.length;
      const buffer = Buffer.concat([tail, chunk]);
      if (requireLedger && tables.size) {
        for (const m of buffer.toString().matchAll(/^CREATE TABLE \x60([a-z_]+)\x60 /gim)) tables.delete(m[1].toLowerCase());
      }
      tail = buffer.subarray(-256);
    }
    if (requireLedger && tables.size) throw Error('missing ledger tables');
    if (size < 512 || !/-- Dump completed on [^\r\n]+\s*$/.test(tail.toString())) throw Error('incomplete');
  });
}

export const serverId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function checkStartup(ctx, uuid) {
  if (!serverId.test(uuid)) throw Error('db identity');
  if (!ctx.self.Mounts.some(m => m.Destination === storage && m.Type === 'volume' && m.Name && m.RW))
    throw new DeploymentError('缺少可写的 update-state 数据卷，未开始数据库迁移。');
  if (!ctx.app.Image || ctx.app.Image !== ctx.self.Image)
    throw new DeploymentError('请在原项目同时更新 app 和 updater，数据库迁移已暂停。');
}

async function flush(file) {
  const handle = await open(file, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

export async function backup(db, manual = false, uuid = '') {
  if (uuid && !serverId.test(uuid)) throw Error('db identity');
  // 手动与升级前的副本独立轮换，接口不能指定任何路径或导出参数。
  const prefix = manual ? 'manual-' : 'backup-';
  const file = storage + '/' + prefix + Date.now() + '.sql.gz';
  const task = await api('/containers/' + db.Id + '/exec', {
    AttachStdout: true, AttachStderr: true,
    Cmd: ['sh', '-ec', 'export MYSQL_PWD="$MYSQL_PASSWORD"; ' +
      'if [ -n "$1" ]; then test "$(mysql -N -B -u reminder due_reminder -e "SELECT @@server_uuid")" = "$1"; fi; ' +
      'exec mysqldump --single-transaction --quick --no-tablespaces --set-gtid-purged=OFF --hex-blob -u reminder due_reminder', 'dump', uuid],
  });
  try {
    const source = await stream('/exec/' + task.Id + '/start', { Detach: false, Tty: false }, 300000);
    await pipeline(source, stdout, createGzip(), createWriteStream(file + '.part', { flags: 'wx', mode: 0o600 }));
    const result = await api('/exec/' + task.Id + '/json');
    if (result.Running || result.ExitCode !== 0) throw Error('dump');
    await verifyDump(file + '.part', true);
    await flush(file + '.part');
    await link(file + '.part', file);
    await flush(storage);
    const files = (await readdir(storage)).filter(name =>
      name.startsWith(prefix) && /^(manual|backup)-\d+\.sql\.gz$/.test(name) && name !== file.split('/').pop()).sort();
    for (const old of files.slice(0, -2)) await rm(storage + '/' + old);
    return file.split('/').pop();
  } finally { await rm(file + '.part', { force: true }); }
}
