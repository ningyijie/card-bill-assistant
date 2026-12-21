import http from 'node:http';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { createWriteStream } from 'node:fs';
import { rename, rm, readdir } from 'node:fs/promises';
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
  if (error?.message === 'Docker 404') return 'Docker 找不到对应容器，请检查 updater 是否使用默认主机名、项目是否正在重建。';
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

// 从更新器自身的 Compose 标签定位项目，不接受页面指定的镜像、服务名、路径或命令。
export async function context() {
  const self = await inspect(process.env.HOSTNAME);
  const project = self.Config.Labels[compose + 'project'];
  const repo = self.Config.Image.replace(/:nas-custom$/, '');
  if (!project || self.Config.Labels[compose + 'service'] !== 'updater')
    throw new DeploymentError('updater 缺少正确的 Compose 项目或服务标签，请从原项目启动更新服务。');
  if (!repoPattern.test(repo) || self.Config.Image !== repo + ':nas-custom')
    throw new DeploymentError('updater 镜像地址不符合要求，请使用阿里云 ACR 仓库的 nas-custom 标签。');
  const filters = enc(JSON.stringify({ label: [compose + 'project=' + project] }));
  const items = await api('/containers/json?all=1&filters=' + filters);
  const find = async name => {
    const matches = items.filter(c => c.Labels[compose + 'service'] === name && !c.Names.some(n => n.endsWith('-nas-previous')));
    if (matches.length !== 1) throw new DeploymentError('当前 Compose 项目中找到 ' + matches.length + ' 个 ' + name + ' 容器，请核对项目和服务名。');
    if (matches[0].State !== 'running') throw new DeploymentError(name + ' 容器未运行，请等待启动完成后重新检查。');
    return inspect(matches[0].Id);
  };
  const app = await find('app'), db = await find('db');
  checkServices(self, app, db);
  return { repo, app, db };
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

export async function backup(db) {
  const file = storage + '/backup-' + Date.now() + '.sql.gz';
  const task = await api('/containers/' + db.Id + '/exec', {
    AttachStdout: true, AttachStderr: true,
    Cmd: ['sh', '-ec', 'export MYSQL_PWD="$MYSQL_PASSWORD"; exec mysqldump --single-transaction --quick --no-tablespaces --set-gtid-purged=OFF --hex-blob -u reminder due_reminder'],
  });
  try {
    const source = await stream('/exec/' + task.Id + '/start', { Detach: false, Tty: false }, 300000);
    await pipeline(source, stdout, createGzip(), createWriteStream(file + '.part', { flags: 'wx', mode: 0o600 }));
    const result = await api('/exec/' + task.Id + '/json');
    if (result.Running || result.ExitCode !== 0) throw Error('dump');
    await rename(file + '.part', file);
    const files = (await readdir(storage)).filter(name => /^backup-\d+\.sql\.gz$/.test(name)).sort();
    for (const old of files.slice(0, -3)) await rm(storage + '/' + old);
    return file.split('/').pop();
  } finally { await rm(file + '.part', { force: true }); }
}
