import { useState } from 'react';
import { unlock, type Vault } from './vault';
import { stamp } from './model';
import { backups, deleteBackup, download, readBackup, uploadBackup, type Backup } from './remote';

type Props = {
  vault?: Vault;
  previous?: string;
  run: (fn: () => Promise<void>) => void;
  restore: (v: Vault) => Promise<void>;
  notice: (s: string) => void;
};
export default function Backups({ vault, previous, run, restore, notice }: Props) {
  const [list, setList] = useState<Backup[]>();
  const [file, setFile] = useState<{ name: string; raw: string }>();
  const [preview, setPreview] = useState<Vault>();
  function clear() { setPreview(undefined); setFile(undefined); }
  const refresh = async () => setList(await backups());
  if (file) return <section className="panel stack">
    <h2>恢复到本机</h2>
    <p>{file.name}</p>
    {preview ? <>
      <strong>账本更新于 {stamp(preview.book.changed)}</strong>
      <p>待同步 {preview.book.pending.length} 笔 · 账单 {preview.book.nas?.bills.length ?? 0} 笔 · 消费 {preview.book.nas?.plans.length ?? 0} 笔 · 到账 {preview.book.nas?.receipts.length ?? 0} 笔</p>
      <p className="warning">{vault ? '将替换本机账本（含 ' + vault.book.pending.length + ' 笔待同步），并保留本次恢复前的副本。解锁口令不变。' :
        '恢复后，请用这份备份的口令解锁本机账本。'}NAS 账目不会改变。</p>
      <button className="primary" onClick={() => run(async () => { await restore(preview); clear(); })}>确认恢复到本机</button>
    </> : <form className="stack" onSubmit={e => {
      e.preventDefault();
      const password = String(new FormData(e.currentTarget).get('password'));
      run(async () => setPreview(await unlock(file.raw, password)));
    }}>
      <label>备份口令<input type="password" required name="password" autoComplete="off" /></label>
      <button className="primary" type="submit">验证并预览</button>
    </form>}
    <button onClick={clear}>取消</button>
  </section>;
  return <>
    {vault && <section className="panel stack">
      <h2>加密备份</h2>
      <p>包含本机待同步记录和上次读取的 NAS 副本。请保管好本机口令，换机恢复时需要它。</p>
      <button className="primary" onClick={() => download(vault.raw)}>导出加密文件</button>
      <button onClick={() => run(async () => {
        await uploadBackup(vault.raw);
        notice('已备份到 NAS，未写入业务账目。');
        await refresh();
      })}>备份到 NAS</button>
      <small>NAS 每个账号最多 10 份，单份上限 8 MiB。整库恢复仍需单独备份 MySQL 和部署配置。</small>
    </section>}
    <section className="panel stack">
      <h2>恢复账本</h2>
      <label className="load">从文件恢复<input type="file" accept=".json,application/json" onChange={e => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) run(async () => {
          if (f.size > 64 * 1024 * 1024) throw new Error('文件超过 64 MiB，请检查是否为小管家备份');
          setFile({ name: f.name, raw: await f.text() });
        });
      }}/></label>
      {previous && <button onClick={() => setFile({ name: '上次恢复前的副本', raw: previous })}>查看恢复前副本</button>}
      <button onClick={() => run(refresh)}>查看 NAS 备份</button>
      {list && (!list.length ? <p>NAS 上还没有本机账本备份。</p> : list.map(row =>
        <article key={row.id}>
          <strong>{stamp(row.createdAt)}</strong>
          <div className="tools">
            <button onClick={() => run(async () => setFile({ name: 'NAS · ' + stamp(row.createdAt), raw: await readBackup(row.id) }))}>恢复</button>
            <button onClick={() => run(async () => download(await readBackup(row.id)))}>导出</button>
            <button onClick={() => {
              if (confirm('永久删除 NAS 上 ' + stamp(row.createdAt) + ' 的加密备份？不会更改账目。')) {
                run(async () => { await deleteBackup(row.id); await refresh(); });
              }
            }}>删除</button>
          </div>
        </article>))}
    </section>
  </>;
}
