import { createHash } from 'node:crypto';

const hash = data => 'sha256:' + createHash('sha256').update(data).digest('hex');
export const label = 'io.card-bill.nas.';
export const repoPattern = /^([a-z0-9-]+(?:\.[a-z0-9-]+)*\.aliyuncs\.com)\/([a-z0-9_-]+\/[a-z0-9._-]+)$/;
const versionPattern = /^\d{1,5}\.\d{1,5}\.\d{1,5}-\d{1,5}\.\d{1,5}$/;

export function newer(candidate, current) {
  if (!versionPattern.test(current) || !versionPattern.test(candidate)) throw Error('version');
  const old = current.split(/[.-]/).map(Number);
  const next = candidate.split(/[.-]/).map(Number);
  const i = next.findIndex((v, n) => v !== old[n]);
  return i >= 0 && next[i] > old[i];
}

export function metadata(labels) {
  const version = labels[label + 'version'];
  const schema = labels[label + 'schema'];
  if (!versionPattern.test(version) || !/^[a-f0-9]{40,64}$/.test(schema)) throw Error('metadata');
  return { version, schema, notes: (labels[label + 'notes'] || '').slice(0, 500) };
}

async function read(res, limit = 1024 * 1024) {
  if (!res.ok) throw Error('registry');
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > limit) throw Error('size');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// 只查询更新服务自身所在的 ACR 公共仓库，匿名令牌不出该仓库。
export async function latest(repo, request = fetch) {
  const [, host, name] = repo.match(repoPattern) || [];
  if (!host) throw Error('registry');
  const root = 'https://' + host + '/v2/' + name;
  const signal = AbortSignal.timeout(23000);
  const get = (url, headers = {}) => request(url, { signal, headers, redirect: 'manual' });
  const accept = 'application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json';
  const headers = { accept };
  const url = root + '/manifests/nas-custom';
  let manifest = await get(url, headers);
  if (manifest.status === 401) {
    const challenge = manifest.headers.get('www-authenticate') || '';
    await manifest.body?.cancel();
    const auth = new URL(challenge.match(/realm="([^"]+)"/)?.[1] || '');
    if (!/^https:\/\/dockerauth\.cn-[a-z0-9-]+\.aliyuncs\.com\/auth$/.test(auth.href)) throw Error('realm');
    auth.search = new URLSearchParams({ service: challenge.match(/service="([^"]+)"/)?.[1] || '', scope: 'repository:' + name + ':pull' });
    const token = JSON.parse(await read(await get(auth), 65536)).token;
    if (!token) throw Error('token');
    headers.authorization = 'Bearer ' + token;
    manifest = await get(url, headers);
  }
  const bytes = await read(manifest);
  const digest = hash(bytes);
  const config = JSON.parse(bytes).config?.digest;
  if (!/^sha256:[a-f0-9]{64}$/.test(config)) throw Error('config');
  let blob = await get(root + '/blobs/' + config, { authorization: headers.authorization || '' });
  if ([302, 307].includes(blob.status)) {
    const location = new URL(blob.headers.get('location'));
    await blob.body?.cancel();
    if (location.protocol !== 'https:' || !location.hostname.endsWith('.aliyuncs.com')) throw Error('redirect');
    blob = await get(location);
  }
  const raw = await read(blob);
  if (hash(raw) !== config) throw Error('digest');
  const image = JSON.parse(raw);
  if (image.os !== 'linux' || image.architecture !== 'amd64') throw Error('platform');
  return { ...metadata(image.config.Labels), digest, config };
}
