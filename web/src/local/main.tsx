import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { loginWithProof } from '../lib/loginProof';
import { empty, mergeSnapshot, nextBatch, type Book, type Change } from './model';
import { derive, load, persist, seal, unlock, type Stored, type Vault } from './vault';
import { LoginRequired, pull, push } from './remote';
import Journal from './Journal';
import Backups from './Backups';
import './local.css';

function Local() {
  const [stored, setStored] = useState<Stored>();
  const [vault, setVault] = useState<Vault>();
  const [backup, setBackup] = useState(false);
  const [login, setLogin] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [offline, setOffline] = useState('正在准备离线界面…');
  const existing = !!stored?.current;
  const book = vault?.book;

  useEffect(() => {
    if (!window.isSecureContext || !crypto.subtle || !window.indexedDB) {
      setOffline('本机模式尚未启用');
      setError('请通过 HTTPS 打开小管家并允许使用本机存储，当前环境无法加密保存。');
      return;
    }
    load().then(setStored).catch(e => setError(e.message));
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      const timer = setTimeout(() => setOffline('尚未完成离线准备，请联网重新打开'), 20000);
      navigator.serviceWorker.register('/local/sw.js', { scope: '/local/', updateViaCache: 'none' })
        .then(() => navigator.serviceWorker.ready)
        .then(() => {
          clearTimeout(timer);
          setOffline('离线界面已就绪');
        }).catch(() => { clearTimeout(timer); setOffline('离线界面不可用，请检查网络后重试'); });
      return () => clearTimeout(timer);
    }
    setOffline('当前环境不支持离线启动');
  }, []);

  // 页面切换时不将解锁密钥带入浏览器的返回缓存；在后台停留过久也重新锁定。
  useEffect(() => {
    if (!vault) return;
    let hidden = 0;
    const lock = () => location.reload();
    const visibility = () => {
      if (document.hidden) hidden = Date.now();
      else if (hidden && Date.now() - hidden > 180000) lock();
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) lock(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pageshow', restore);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pageshow', restore);
    };
  }, [vault]);

  function run(fn: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true); setNotice(''); setError('');
    const task = navigator.locks ? navigator.locks.request('card-local-write', fn) : fn();
    task.catch(e => {
      if (e instanceof LoginRequired) setLogin(true);
      setError(e instanceof Error ? e.message : '操作失败，请重试');
      window.scrollTo(0, 0);
    }).finally(() => { working.current = false; setBusy(false); });
  }
  async function commit(next: Vault, restoring = false) {
    setStored(await persist(stored?.current, next.raw, restoring));
    setVault(next);
  }
  function open(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const password = String(data.get('password'));
    run(async () => {
      if (stored?.current) setVault(await unlock(stored.current, password));
      else {
        if (password.trim().length < 10) throw new Error('请设置至少 10 个字符的独立口令');
        if (password !== data.get('again')) throw new Error('两次口令不一致');
        await commit(await seal(empty(), await derive(password)));
      }
      navigator.storage?.persist?.().catch(() => {});
    });
  }
  async function save(next: Book) {
    await commit(await seal({ ...next, changed: new Date().toISOString() }, vault!.secret));
  }
  const change = async (pending: Change[]) => {
    await save({ ...book!, pending });
    setNotice('已更新本机账本，尚未同步到 NAS。');
  };
  function sync(upload: boolean) {
    if (!book || !vault) return;
    const batch = nextBatch(book.pending);
    if (upload && !confirm('将本批 ' + batch.length + ' 笔记录写入当前 NAS，并读取最新账目。确认已核对？')) return;
    run(async () => {
      if ((await load()).current !== vault.raw) throw new Error('另一窗口已更改账本，请锁定后重新打开');
      const ack = upload ? await push({ ...book, pending: batch }) : undefined;
      try {
        const next = mergeSnapshot(book, await pull());
        await save(ack ? { ...next, pending: book.pending.filter(c => !batch.includes(c)) } : next);
      } catch (e) {
        if (ack) throw new Error('NAS 已确认写入，但本机未能刷新。请原样重试同步，相同记录会跳过。');
        throw e;
      }
      setNotice(ack ? '同步完成，写入 ' + ack.applied + ' 笔，跳过已同步 ' + ack.skipped + ' 笔。' :
        '已读取 NAS，保留本机 ' + book.pending.length + ' 笔待同步记录。');
    });
  }
  return <main>
    <header>
      <div className="line"><img alt="" width="34" height="34" src="/local/icon.svg"/><h1>本机账本</h1></div>
      <div className="tools">{vault && <button disabled={busy} onClick={() => location.reload()}>锁定</button>}
        <a href="/">进入 NAS ↗</a></div>
    </header>
    <fieldset className="stack" disabled={busy}>
      {!!vault && <nav><button aria-pressed={!backup} onClick={() => { setBackup(false); setNotice(''); setError(''); }}>本机记录</button>
        <button aria-pressed={backup} onClick={() => { setBackup(true); setNotice(''); setError(''); }}>备份与恢复</button></nav>}
      {busy && <div role="status" className="feedback">正在处理…</div>}
      {error && <div role="alert" className="feedback warning">{error}</div>}
      {notice && <div role="status" className="feedback">{notice}</div>}
      {login && <form className="panel stack" onSubmit={e => {
        e.preventDefault();
        const password = String(new FormData(e.currentTarget).get('nas'));
        run(async () => {
          const signal = new AbortController();
          await loginWithProof('admin', password, signal.signal);
          setLogin(false); setNotice('已登录，请再次点击刚才的操作。');
        });
      }}>
        <h2>登录 NAS</h2>
        <input type="hidden" name="username" autoComplete="username" value="admin" />
        <label>NAS 管理员密码<input name="nas" type="password" autoComplete="current-password" required /></label>
        <div className="bar"><button className="primary">登录 NAS</button>
          <button type="button" onClick={() => { setError(''); setLogin(false); }}>取消</button></div>
      </form>}
      {stored && !vault && !backup && <>
        {!existing && /iPhone|iPad|iPod/.test(navigator.userAgent) && !matchMedia('(display-mode: standalone)').matches &&
          <p className="warning">推荐先在 Safari 选择「分享 → 添加到主屏幕」，再从图标创建账本，避免分散在两个存储空间。</p>}
        <section className="hero">
          <div className="line"><span>守候信用卡小管家</span><span className="badge">本机模式</span></div>
          <h2>{existing ? '解锁本机账本' : '离线记账，手动同步'}</h2>
          <p>{existing ? '无需联网即可查看已保存的记录。' : '先把消费和回款存到这台设备。核对后，再同步到自己的 NAS。'}</p>
        </section>
        <form className="panel stack" onSubmit={open}>
          <label>{existing ? '本机口令' : '设置本机口令'}<input name="password" type="password" required
            autoComplete="off" placeholder={existing ? '输入口令' : '至少 10 个字符，与 NAS 密码分开'} /></label>
          {!existing && <>
            <label>确认口令<input name="again" type="password" required autoComplete="off" placeholder="再次输入本机口令"/></label>
            <small>本机账本和备份用此口令加密。请妥善保管，遗忘后无法找回。</small>
          </>}
          <button className="primary">{existing ? '解锁' : '创建本机账本'}</button>
          {!existing && <button type="button" onClick={() => { setBackup(true); setError(''); }}>从备份恢复</button>}
        </form>
      </>}
      {stored && backup && <>
        {!vault && <button onClick={() => { setBackup(false); setError(''); }}>返回创建账本</button>}
        <Backups vault={vault} run={run} previous={stored.previous} notice={setNotice}
          restore={async v => {
            await commit(await seal(v.book, vault?.secret ?? v.secret), true);
            setNotice('已恢复到本机，NAS 账目未更改。'); setBackup(false);
          }}/>
      </>}
      {book && !backup && <Journal book={book} save={change} run={run} refresh={() => sync(false)} sync={() => sync(true)}/>}
    </fieldset>
    <footer>
      <strong>{offline}</strong>
      <p>iPhone 请在 Safari 中选择「分享 → 添加到主屏幕」，再从图标打开。清除网站数据可能移除本机账本，请定期导出加密备份。</p>
    </footer>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Local/>);
