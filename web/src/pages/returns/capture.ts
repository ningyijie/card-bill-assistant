import { api } from '../../api/client';
import { readDrafts, type Capture, type Kind } from './ledger';

export async function captureDrafts(files: File[], kind: Kind, accounts: string[], destination: string,
  active: { current: boolean }, progress?: (text: string) => void) {
  if (files.length > 10 || files.reduce((sum, file) => sum + file.size, 0) >= 24 * 1024 * 1024) {
    throw new Error('每批最多 10 张，总大小须小于 24 MB');
  }
  const form = new FormData();
  for (const file of files) form.append('images', file);
  const { id } = await api.uploadForm<{ id: string }>('/api/bill-images?purpose=' + kind, form);
  let last: Capture | undefined;
  try {
    // 按连续无进度时间判断超时。长截图逐张串行，整批用时可能超过五分钟。
    for (let idle = 0; active.current && idle < 340; idle++) {
      const result = await api.get<Capture>('/api/bill-images/' + encodeURIComponent(id));
      if (!active.current) break;
      if (result.status === 'ready') return readDrafts(result, kind, accounts, destination, files, id);
      if (!last || result.pages.length > last.pages.length) {
        idle = 0;
        last = result;
        progress?.('已识别 ' + result.pages.length + ' / ' + (result.total ?? files.length) + ' 张');
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error('识别超时，请分批重试');
  } catch (e) {
    if (!active.current || !last?.pages.length) throw e;
    const partial = readDrafts(last, kind, accounts, destination, files, id);
    partial.warnings.unshift('识别中断，已保留前 ' + last.pages.length + ' 张结果，其余截图请重新上传。');
    return partial;
  }
}
