import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Flex, Modal, Switch, Typography } from 'antd';
import { api } from '../api/client';

const path = '/api/nas-update';
const phases: Record<string, string> = {
  idle: '尚未检查', preparing: '核对部署配置', checking: '正在检查阿里云镜像', pulling: '正在下载并校验镜像',
  backup: '正在备份数据库', switching: '正在切换应用，页面可能短暂断开', verifying: '正在检查新版运行状态',
  failed: '本次操作未完成', reverted: '新版启动失败，已请求启动原容器', manual: '请在绿联 Docker 检查容器状态', done: '升级成功',
};
type State = {
  enabled: boolean; phase: string; daily: boolean; checked?: number; busy: boolean; bytes?: number;
  target?: string; error?: string; retryHint?: string; cleanup?: boolean;
  databaseBackup?: { phase: 'idle' | 'running' | 'done' | 'failed'; completed?: number; file?: string; error?: string };
  upgradeBackup?: { version: string; completed: number; file: string };
  release?: { version: string; notes: string; digest: string; available: boolean; compatible: boolean };
  history?: { at: number; version?: string; phase: string; error?: string; backup?: string }[];
};
const time = (ts: number) => new Date(ts).toLocaleString('zh-CN', { hour12: false });
const reason = (e: unknown) => e instanceof Error ? e.message : '连接失败，请稍后重试';

export default function NasUpdate({ version, backupOnly = false }: { version?: string; backupOnly?: boolean }) {
  const [state, setState] = useState<State>();
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [backupConfirm, setBackupConfirm] = useState(false);
  const waiting = useRef(false);
  useEffect(() => {
    let active = true;
    let timer: number;
    let failures = 0;
    async function poll() {
      try {
        const next = await api.get<State>(path);
        if (!active) return;
        setState(next);
        if (waiting.current) setError('');
        failures = 0;
        if (version && next.phase === 'done' && next.target && version !== next.target) {
          const info = await api.get<{ version: string }>('/api/app');
          if (active && info.version === next.target) { window.location.reload(); return; }
        }
        if (!next.busy) { waiting.current = false; return; }
      } catch (e) {
        if (!active) return;
        if (!waiting.current || ++failures > 100) { setError(reason(e)); return; }
        setError('正在等待服务响应，恢复后将自动刷新。');
      }
      if (active) timer = window.setTimeout(poll, 2000);
    }
    if (!sending) void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [sending, version]);

  async function submit(action: 'check' | 'install' | 'daily' | 'backup') {
    if (sending || state?.busy) return;
    setConfirm(false);
    setBackupConfirm(false);
    setSending(true);
    setError('');
    try {
      if (action === 'daily') await api.put(path + '/daily', { enabled: !state?.daily });
      else {
        waiting.current = true;
        const payload = action === 'install' ? { confirm: true, digest: state?.release?.digest }
          : action === 'backup' ? { confirm: true } : {};
        setState(await api.post<State>(path + '/' + action, payload));
      }
    } catch (e) { waiting.current = false; setError(reason(e)); }
    finally { setSending(false); }
  }
  const release = state?.release;
  const backup = state?.databaseBackup;
  const failure = state?.phase === 'failed' && state.history?.[0]?.phase === 'failed' ? state.history[0] : undefined;
  const legacy = state?.error?.startsWith('无法核对 Compose 项目');
  const busy = sending || state?.busy || state?.phase === 'manual';
  return <section aria-label={backupOnly ? '备份数据' : '系统更新'} style={{ marginBlock: backupOnly ? 0 : 16 }}>
    <Flex vertical gap={10}>
      {!backupOnly && <Flex wrap gap={8} align="center" justify="space-between">
        <strong>系统更新 · NAS 定制版</strong>
        {state?.enabled && <Flex align="center" gap={6}>每日检查并通过已启用的 Bark 提醒
          <Switch aria-label="每日检查更新" disabled={busy} checked={state.daily} onChange={() => submit('daily')} /></Flex>}
      </Flex>}
      {state && !state.enabled && <Alert type="info" title="尚未连接更新服务" description="首次启用请在绿联 Docker 为此项目配置 updater 和共享控制卷。已配置时，请检查更新容器是否正常运行。" />}
      {state?.enabled && <>
        {!backupOnly && <>
        <Typography.Text type="secondary">阿里云 ACR · {state.checked ? '上次成功检查 ' + time(state.checked) : '暂无成功检查记录'} · 确认后才会安装更新</Typography.Text>
        {state.phase !== 'idle' && <Alert showIcon type={state.error || state.phase === 'reverted' ? 'warning' : state.busy ? 'info' : 'success'}
          title={failure ? (failure.version ? '上次安装未完成' : '上次检查未完成') + ' · ' + time(failure.at) :
            state.phase === 'ready' ? release?.available ? '发现新版本 v' + release.version : '当前已是最新版本' :
            (phases[state.phase] || state.phase) + (state.phase === 'pulling' && state.bytes ? ' · 已下载 ' + Math.round(state.bytes / 1048576) + ' MB' : '')}
          description={state.error || state.retryHint || (state.cleanup ? '旧容器未能自动清理，请检查绿联 Docker。' : undefined)} />}
        {state.error?.startsWith('Docker 找不到对应容器') && <Typography.Text type="secondary">这是旧版更新器的提示。请在绿联 Docker 原项目中一并更新 updater 和 app，再点击「检查更新」。保留数据库及数据卷。</Typography.Text>}
        {legacy && <Typography.Text type="secondary">此记录没有具体失败项。请点击「检查更新」重新核对，不会自动安装。若仍显示相同提示，请确认绿联 Docker 中的 updater 也已更新。</Typography.Text>}
        {release?.available && !state.busy && <>
          <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{release.notes}</div>
          {!release.compatible && <Alert type="warning" title="涉及基础版本或数据库迁移，请备份后通过绿联 Docker 升级。" />}
        </>}
        <Flex wrap gap={8}>
          <Button disabled={busy} onClick={() => submit('check')}>检查更新</Button>
          {release?.available && release.compatible && !state.busy && <Button type="primary" disabled={busy}
            onClick={() => setConfirm(true)}>立即更新</Button>}
        </Flex>
        </>}
        {backup ? <Flex vertical gap={6}>
          <Flex wrap gap={8} align="center" justify="space-between">
            <strong>{backupOnly ? '小管家数据库' : '数据库备份'}</strong>
            <Button type={backupOnly ? 'primary' : 'default'} disabled={busy} loading={backup.phase === 'running'} onClick={() => setBackupConfirm(true)}>
              {backupOnly ? '备份数据' : '立即备份数据库'}
            </Button>
          </Flex>
          {backup.phase === 'running' && <Typography.Text>正在导出并校验数据库，可稍后再来查看结果。</Typography.Text>}
          {backup.phase === 'failed' && <Alert type="error" title="本次备份未完成" description={backup.error} />}
          {backup.completed && backup.file && <Typography.Text style={{ overflowWrap: 'anywhere' }}>
            最近一次手动备份校验通过 · {time(backup.completed)} · {backup.file}
          </Typography.Text>}
          {state.upgradeBackup && <Typography.Text style={{ overflowWrap: 'anywhere' }}>
            升级至 v{state.upgradeBackup.version} 前已备份并校验 · {time(state.upgradeBackup.completed)} · {state.upgradeBackup.file}
          </Typography.Text>}
          <Typography.Text type="secondary">保存在 NAS 的 update-state 卷。手动备份和升级前备份各保留最近 3 份。请另存部署配置、密钥和皮肤。</Typography.Text>
        </Flex> : <Typography.Text type="secondary">如需单独备份数据库，请在绿联原项目中一并更新 updater 和 app。</Typography.Text>}
        {!backupOnly && !!state.history?.length && <details><summary>更新历史</summary>
          {state.history.map(row => <p key={row.at}>{time(row.at)} · {row.version ? '安装 v' + row.version : '检查更新'} · {phases[row.phase]}
            {row.error && <><br />{row.error}</>}
            {row.backup && <br />}{row.backup && '备份文件 ' + row.backup}</p>)}
        </details>}
      </>}
      {error && <Alert type="warning" title={error} action={<Button onClick={() => window.location.reload()}>刷新状态</Button>} />}
    </Flex>
    <Modal open={backupConfirm} title="将数据库备份到 NAS？" okText="确认备份" cancelText="取消"
      onCancel={() => setBackupConfirm(false)} onOk={() => submit('backup')} okButtonProps={{ disabled: !!busy }}>
      <p>将导出小管家数据库并回读校验。服务会继续运行，不会安装更新或恢复数据。</p>
      <p>手动备份超过 3 份时会移除最早的一份。请将需要长期保留的副本另存到私有存储。</p>
    </Modal>
    <Modal open={confirm} title={'确认升级至 v' + release?.version + '？'} okText="确认升级" cancelText="暂不更新"
      onCancel={() => setConfirm(false)} onOk={() => submit('install')} okButtonProps={{ disabled: !!busy }}>
      <p>请先保存正在编辑的内容。系统会校验镜像并备份数据库，再短暂重启小管家。MySQL 将保持运行。</p>
      <p>新版启动失败时将尝试恢复原容器。备份保留最近 3 份，不自动覆盖数据库。</p>
    </Modal>
  </section>;
}
