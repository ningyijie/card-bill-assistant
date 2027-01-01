import type { Book, Snapshot } from './model';
import { limit } from './vault';

export class LoginRequired extends Error {}
async function request(path: string, options: RequestInit = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch('/api/local' + path, {
      ...options, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
    });
    if (response.status === 401) throw new LoginRequired('请先登录 NAS，再重试刚才的操作。');
    const result = await response.text();
    if (!response.ok) {
      const error = JSON.parse(result).error;
      throw new Error(error || 'NAS 请求失败');
    }
    return result;
  } catch (error) {
    if (error instanceof TypeError || error instanceof DOMException || error instanceof SyntaxError) {
      throw new Error('无法确认 NAS 响应，请检查网络后重试。本机记录已保留。');
    }
    throw error;
  } finally { clearTimeout(timer); }
}
export const pull = async (): Promise<Snapshot> => JSON.parse(await request(''));
export async function push(book: Book) {
  if (!book.nas) throw new Error('请先读取 NAS 数据');
  if (!book.pending.length) throw new Error('同一张卡关联的本机账单过多，请先拆分这批记录');
  if ((book.nas.mobileVersion ?? 1) < 2 && book.pending.some(c => c.kind === 'bill' || c.kind === 'card')) {
    throw new Error('请升级 NAS 并刷新副本后，再提交本机卡片和账单');
  }
  const changes = book.pending.map(item => item.kind === 'paid' ?
    { uid: item.uid, kind: item.kind, target: item.target } : item.kind === 'bill' ?
      { uid: item.uid, kind: item.kind, target: item.target, data: item.data } : item);
  const result = JSON.parse(await request('/sync', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: book.nas.account, changes }),
  }));
  if (result.account !== book.nas.account || result.applied + result.skipped !== changes.length) {
    throw new Error('未能核对同步结果，本机记录已保留。');
  }
  return result as { applied: number; skipped: number };
}
export type Backup = { id: string; createdAt: string };
export const backups = async (): Promise<Backup[]> => JSON.parse(await request('/backups'));
export const readBackup = (id: string) => request('/backups/' + encodeURIComponent(id));
export const deleteBackup = (id: string) => request('/backups/' + encodeURIComponent(id), { method: 'DELETE' });
export async function uploadBackup(raw: string) {
  if (raw.length > limit) throw new Error('超过 NAS 单份 8 MiB 上限，请导出到文件');
  await request('/backups', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: raw });
}
export function download(raw: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
  a.download = '小管家-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
