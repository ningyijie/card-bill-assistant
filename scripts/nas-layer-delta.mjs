import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// The application and updater share Docker's blob store. Count each distinct layer once.
function blobs({ layers, config }) {
  const map = new Map();
  for (const part of [...layers, config]) {
    if (!/^sha256:[0-9a-f]{64}$/.test(part.digest) || !Number.isSafeInteger(part.size) || part.size < 0)
      throw Error('Invalid NAS blob descriptor');
    map.set(part.digest, part.size);
  }
  return map;
}

export function delta(previous, current) {
  const old = blobs(previous), next = blobs(current);
  let total = 0, bytes = 0, count = 0;
  for (const [digest, size] of next) {
    total += size;
    if (!old.has(digest)) {
      bytes += size;
      if (digest !== current.config.digest) count++;
    }
  }
  return { total, bytes, count };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  const { total, bytes, count } = delta(read(process.argv[2]), read(process.argv[3]));
  const mib = n => (n / 1048576).toFixed(2) + ' MiB';
  console.log('### NAS 镜像下载量');
  console.log('全量 ' + mib(total) + '，从上版更新需新增 ' + count + ' 层，含配置约 ' + mib(bytes) +
    '，可复用 ' + mib(total - bytes) + '。按本地保留上版全部层估算，不含网络协议开销。');
}
