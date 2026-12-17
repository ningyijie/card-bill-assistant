import { api } from '../../api/client';
import { readDrafts, type Capture, type Kind } from './ledger';

export async function captureDrafts(files: File[], kind: Kind, accounts: string[], destination: string, active: { current: boolean }) {
  if (files.length > 10 || files.reduce((sum, file) => sum + file.size, 0) >= 24 * 1024 * 1024) {
    throw new Error('每批最多 10 张，总大小须小于 24 MB');
  }
  const form = new FormData();
  for (const file of files) form.append('images', file);
  const capture = await api.uploadForm<{ id: string }>('/api/bill-images?purpose=' + kind, form);
  for (let attempt = 0; active.current && attempt < 340; attempt++) {
    const result = await api.get<Capture>('/api/bill-images/' + encodeURIComponent(capture.id));
    if (result.status === 'ready') return readDrafts(result, kind, accounts, destination);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('识别超时，请分批重试');
}
