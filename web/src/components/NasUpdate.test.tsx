import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import NasUpdate from './NasUpdate';

afterEach(() => vi.restoreAllMocks());
const release = { digest: 'sha256:' + 'a'.repeat(64), version: '0.9.4-0.7', notes: '测试更新', available: true, compatible: true };
const ready = { enabled: true, daily: true, phase: 'ready', release };

it('检查结果与手动确认分离，只对确认的镜像摘要发出安装请求', async () => {
  vi.spyOn(api, 'get').mockResolvedValue(ready);
  const post = vi.spyOn(api, 'post').mockResolvedValue(ready);
  render(<NasUpdate version="0.9.4-0.6" />);
  fireEvent.click(await screen.findByText('立即更新'));
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('确认升级'));
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/nas-update/install', { digest: release.digest, confirm: true }));
});

it('涉及数据库迁移时不提供安装按钮', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ ...ready, release: { ...release, compatible: false } });
  render(<NasUpdate version="0.9.4-0.6" />);
  expect(await screen.findByText(/数据库迁移/)).toBeTruthy();
  expect(screen.queryByText('立即更新')).toBeNull();
});

it('未配置共享控制卷时提示首次设置', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ enabled: false });
  render(<NasUpdate version="0.9.4-0.6" />);
  expect(await screen.findByText('尚未连接更新服务')).toBeTruthy();
  expect(screen.queryByText('立即更新')).toBeNull();
});
