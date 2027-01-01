import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import NasUpdate from './NasUpdate';

afterEach(() => vi.restoreAllMocks());
const release = { digest: 'sha256:' + 'a'.repeat(64), version: '0.9.4-0.7', notes: '测试更新', available: true, compatible: true };
const ready = { enabled: true, daily: true, phase: 'ready', release };

it('数据中心直接备份整库，显示本次升级前副本，不混入安装和更新操作', async () => {
  const initial = { ...ready, databaseBackup: { phase: 'idle' },
    upgradeBackup: { version:'0.9.5-0.8', file:'backup-123.sql.gz', completed:123 } };
  vi.spyOn(api, 'get').mockResolvedValue(initial);
  const post = vi.spyOn(api, 'post').mockResolvedValue(initial);
  render(<NasUpdate backupOnly />);
  expect(await screen.findByText(/升级至 v0.9.5-0.8 前已备份并校验.*backup-123.sql.gz/)).toBeTruthy();
  expect(screen.queryByText('立即更新')).toBeNull();
  expect(screen.queryByText('检查更新')).toBeNull();
  fireEvent.click(screen.getByRole('button', {name:'备份数据'}));
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('确认备份'));
  await waitFor(() => expect(post).toHaveBeenCalledExactlyOnceWith('/api/nas-update/backup', {confirm:true}));
});

it('数据库变更时仍可手动备份，确认后只提交备份，不安装更新', async () => {
  const initial = { ...ready, release: { ...release, compatible: false }, databaseBackup: { phase: 'idle' } };
  const done = { ...initial, databaseBackup: { phase: 'done', file: 'manual-1234.sql.gz', completed: 1234 } };
  vi.spyOn(api, 'get').mockResolvedValueOnce(initial).mockResolvedValue(done);
  const post = vi.spyOn(api, 'post').mockResolvedValue({ ...initial, busy: true, databaseBackup: { phase: 'running' } });
  render(<NasUpdate version="0.9.5-0.7" />);
  fireEvent.click(await screen.findByText('立即备份数据库'));
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('确认备份'));
  expect(await screen.findByText(/manual-1234.sql.gz/)).toBeTruthy();
  expect(post).toHaveBeenCalledExactlyOnceWith('/api/nas-update/backup', { confirm: true });
  expect(screen.queryByText('立即更新')).toBeNull();
});

it('备份尚在执行时，禁止同时升级或重复备份', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ ...ready, busy: true, databaseBackup: { phase: 'running' } });
  render(<NasUpdate version="0.9.5-0.7" />);
  expect((await screen.findByText('立即备份数据库')).closest('button')?.disabled).toBe(true);
  expect(screen.getByText('检查更新').closest('button')?.disabled).toBe(true);
  expect(screen.queryByText('立即更新')).toBeNull();
});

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

it('保留旧更新器失败时间并区分上次成功检查，不自动安装', async () => {
  const error = '无法核对 Compose 项目、数据库或小管家配置，请检查升级配置。';
  vi.spyOn(api, 'get').mockResolvedValue({ enabled: true, phase: 'failed', checked: 1000, error,
    history: [{ phase: 'failed', at: 2000, error }] });
  const post = vi.spyOn(api, 'post');
  render(<NasUpdate version="0.9.4-0.14" />);
  expect(await screen.findByText(/上次检查未完成/)).toBeTruthy();
  expect(screen.getByText(/上次成功检查.*确认后才会安装更新/)).toBeTruthy();
  expect(screen.getByText(/不会自动安装/)).toBeTruthy();
  expect(screen.queryByText('立即更新')).toBeNull();
  expect(post).not.toHaveBeenCalled();
});

it('显示后台定位重试进度，期间禁止重复提交检查和安装', async () => {
  vi.spyOn(api,'get').mockResolvedValue({ enabled:true, phase:'preparing', busy:true,
    retryHint:'读取 app 容器时 Docker 返回 404，正在重新定位容器（1/2）。' });
  render(<NasUpdate version="0.9.4-0.17" />);
  expect(await screen.findByText(/正在重新定位容器/)).toBeTruthy();
  expect(screen.getByText('检查更新').closest('button')?.disabled).toBe(true);
  expect(screen.queryByText('立即更新')).toBeNull();
});
