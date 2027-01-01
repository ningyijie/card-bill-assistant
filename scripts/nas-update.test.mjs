import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { label, latest, newer } from '../server/nas-update/release.mjs';
import { context, spec, checkServices, preparationError, verifyDump, checkStartup, storage } from '../server/nas-update/engine.mjs';
import { protect } from '../server/nas-update/before-migrate.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { install } from '../server/nas-update/install.mjs';

test('回读区分完整的 mysqldump、缺少结尾的 SQL 和损坏的 gzip', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dump-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'test.sql.gz');
  const sample = '-- sample\n'.repeat(100);
  const complete = gzipSync(sample + '-- Dump completed on 2026-12-31 11:00:00\n');
  await writeFile(file, complete);
  await verifyDump(file);
  await assert.rejects(verifyDump(file, true), /missing ledger/);
  const tables = ['admin','AppSetting','Card','Bill','_prisma_migrations'].map(n => 'CREATE TABLE \x60'+n+'\x60 (i INT);\n').join('');
  await writeFile(file, gzipSync(sample + tables + '-- Dump completed on 2026-12-31 11:00:00\n'));
  await verifyDump(file, true);
  await writeFile(file, gzipSync(sample));
  await assert.rejects(verifyDump(file), /incomplete/);
  await writeFile(file, complete.subarray(0, complete.length - 2));
  await assert.rejects(verifyDump(file));
});
const old = { version:'0.9.5-0.8', uuid:'12345678-1234-1234-1234-123456789abc', current:false, empty:false };
const ready = { startupBackup:true, busy:false };
const receipt = { version:old.version, completed:1234567, file:'backup-1234567.sql.gz' };
test('旧库启动只重试只读探测，必须收到当前版本的本次备份回执', async () => {
  const calls = [];
  const result = await protect(old, async path => {
    calls.push(path);
    if (calls.length === 1) throw Error('starting');
    return path === '/status' ? ready : receipt;
  }, async () => {});
  assert.deepEqual(calls, ['/status','/status','/before-migrate/' + old.uuid]);
  assert.deepEqual(result, { kind:'verified', file:receipt.file });
  for (const response of [null, {}, {...receipt,version:'older'}, {...receipt,file:'manual-1.sql.gz'}]) {
    await assert.rejects(protect(old, async path => path === '/status' ? ready : response), /receipt/);
  }
  let attempts = 0;
  await assert.rejects(protect(old, async path => {
    if (path === '/status') return {...ready,upgradeBackup:receipt};
    attempts++;
    throw Error('backup failed');
  }), /backup failed/);
  assert.equal(attempts,1);
  await assert.rejects(protect(old,async()=>({busy:false}),async()=>{}),/not ready/);
});
test('空库和同容器正常重启不轮换备份，待迁移时不能沿用旧文件', async () => {
  const stop = () => { throw Error('unexpected'); };
  assert.equal((await protect({...old,empty:true},stop)).kind,'new');
  assert.equal((await protect({...old,current:true,previous:old},stop)).kind,'restart');
  const web = async () => ({busy:true,phase:'verifying',target:old.version,backup:receipt.file});
  assert.equal((await protect({...old,current:true},web)).kind,'web');
  await assert.rejects(protect({...old,previous:old},web,async()=>{}), /not ready/);
  await assert.rejects(protect({...old,current:true,previous:{...old,uuid:'other'}},async()=>({phase:'manual'})),/manual/);
});
test('没有独立持久化备份卷、镜像不匹配或数据库识别失败时禁止继续', () => {
  const ctx = { self:{Image:'a', Mounts:[{Destination:storage,Type:'volume',Name:'state',RW:true}]},app:{Image:'a'} };
  checkStartup(ctx,old.uuid);
  assert.throws(()=>checkStartup(ctx,'invalid'));
  ctx.self.Mounts[0].RW=false;
  assert.throws(()=>checkStartup(ctx,old.uuid), /update-state/);
  ctx.self.Mounts[0].RW=true;
  ctx.app.Image='b';
  assert.throws(()=>checkStartup(ctx,old.uuid), /同时更新/);
});
const app = {
  Id: 'a'.repeat(64), Name: '/project-app-1', Config: { User: 'node', Image: 'test.aliyuncs.com/test/app:nas-custom', Env: [], Labels: {} },
  HostConfig: { PortBindings: { '3000/tcp': [{ HostPort: '3010' }] }, NetworkMode: 'project_default' },
  Mounts: [{ Type: 'volume', Destination: '/app/data/skins', Name: 'project_skins', RW: true }],
  NetworkSettings: { Networks: { project_default: {} } },
};
test('NAS revision order is numeric and checks exact config bytes', async () => {
  assert.ok(newer('0.9.4-0.10','0.9.4-0.9'));
  assert.ok(!newer('0.9.4-0.10','0.9.5-0.1'));
  const data = JSON.stringify({ architecture: 'amd64', os: 'linux', config: { Labels: {
    [label+'version']: '0.9.4-0.6', [label+'schema']: 'a'.repeat(40),
  } } });
  const config = 'sha256:' + createHash('sha256').update(data).digest('hex');
  const request = body => async url => url.includes('/blobs/') ? new Response(body) : Response.json({ config: { digest: config } });
  const repo = 'test.aliyuncs.com/test/app';
  assert.equal((await latest(repo,request(data))).version, '0.9.4-0.6');
  await assert.rejects(latest(repo,request('bad')), /digest/);
  await assert.rejects(latest('invalid.example/test/app',request(data)), /registry/);
});
test('reject unsafe deployment, preserve app ports, storage and alias', () => {
  assert.throws(()=>spec({...app,Mounts:[...app.Mounts,{ Type:'bind' }]}));
  const payload = spec(app);
  assert.deepEqual(payload.HostConfig.PortBindings, app.HostConfig.PortBindings);
  assert.deepEqual(payload.NetworkingConfig.EndpointsConfig.project_default.Aliases,['app']);
});
test('backup failure never stops the active container', async () => {
  let stopped = false;
  await assert.rejects(install({app},{},()=>{},()=>{}, {
    pull: async()=>{}, inspect: async()=>app, backup: async()=>{ throw Error('dump'); }, stop: ()=>{stopped=true;},
  }), /dump/);
  assert.equal(stopped,false);
});
test('digest change at creation removes only the just-created container and restores the original', async () => {
  let labels;
  const events=[];
  await install({app},{config:'current'},phase=>events.push(phase),()=>{}, {
    pull: async()=>{}, backup: async()=>'dump', stop: async()=>{}, renameContainer: async()=>{},
    create: async(name, spec)=>{ labels=spec.Labels; return 'new'; },
    inspect: async id=>id==='new'?{Id:id,Config:{Labels:labels},Image:'changed'}:{...app,State:{Running:false}},
    remove: async id=>events.push('removed '+id), start: async id=>events.push('started '+id),
  });
  assert.deepEqual(events.slice(-3),['removed new','started '+app.Id,'reverted']);
});
test('deployment errors identify the failed check without exposing Docker configuration', () => {
  const mount = { Type:'volume', Name:'control', Destination:'/app/data/update', RW:false };
  const self = { Config: { Image:app.Config.Image }, Mounts:[{...mount,RW:true}] };
  const current = {...app, Mounts:[mount], Config:{...app.Config, Env:['DATABASE_URL=mysql://reminder:secret@db:3306/due_reminder']}};
  const db = { Config: { Image:'mysql:8.4', Env:['MYSQL_USER=reminder','MYSQL_DATABASE=due_reminder'] } };
  checkServices(self, current, db);
  const is = pattern => e => pattern.test(preparationError(e)) && !preparationError(e).includes('secret');
  assert.throws(()=>checkServices(self, {...current,Mounts:[{...mount,RW:true}]},db), is(/控制卷/));
  assert.throws(()=>checkServices(self, current,{Config:{Image:'secret'}}), is(/db 镜像/));
  assert.throws(()=>checkServices(self, {...current,Config:{...current.Config,Env:['DATABASE_URL=secret']}},db),is(/DATABASE_URL/));
  assert.throws(()=>spec({...app,HostConfig:{...app.HostConfig,SecurityOpt:['secret']}}), is(/安全配置/));
  assert.doesNotMatch(preparationError(Error('secret')), /secret/);
});

function deployment() {
  const service = 'com.docker.compose.service', project = 'com.docker.compose.project';
  const volume = { Type:'volume', Name:'control', Destination:'/app/data/update', RW:true };
  const network = { IPAddress:'172.25.0.3', MacAddress:'02:42:ac:19:00:03' };
  const item = (name, letter, group = 'main') => ({
    Id: letter.repeat(64), Names: ['/' + group + '-' + name + '-1'], State: 'running',
    Labels: { [service]:name, [project]: group }, NetworkSettings: { Networks: { default:network } },
  });
  const updater = item('updater','d'), primary = item('app','a'), db = item('db','b');
  const other = item('updater','e','other');
  other.NetworkSettings = { Networks:{ default:{ ...network, IPAddress:'172.26.0.3' } } };
  const items = [other, item('app','f','other'), updater, primary, db];
  const local = { hostname:'custom', interfaces:[{ internal:false,address:network.IPAddress,mac:network.MacAddress }],
    mounts:'8 1 8:1 /@docker/containers/' + updater.Id + '/hostname /etc/hostname rw - ext4 /dev/sda1 rw' };
  const waits = [], hints = [], queries = [];
  const read = async path => {
    queries.push(path);
    if (path.startsWith('/containers/json?')) return items;
    const c = items.find(i => path === '/containers/' + i.Id + '/json');
    if (!c) throw Error('Docker 404');
    return { Id:c.Id, State:{Status:c.State}, Mounts:[{...volume, RW:c === updater}],
      Config:{ Labels:c.Labels, Image:c===db?'mysql:8.4':app.Config.Image, Hostname:'custom',
        Env:c===db?['MYSQL_DATABASE=due_reminder','MYSQL_USER=reminder']:['DATABASE_URL=mysql://reminder:secret@db:3306/due_reminder'] } };
  };
  const options = { read, local:async()=>local, wait:async ms=>waits.push(ms), onRetry:text=>hints.push(text) };
  return { options, local, updater, primary, db, other, items, waits, hints, queries, read };
}

test('kernel mount identity wins over stale hostname and excludes a different Compose project', async () => {
  const f = deployment();
  f.local.hostname = 'old-name';
  const previous = { ...f.primary, Names:['/main-app-1-nas-previous'], Id:'c'.repeat(64) };
  f.items.push(previous);
  const result = await context(f.options);
  assert.equal(result.app.Id, f.primary.Id);
  assert.equal(result.db.Id, f.db.Id);
  assert.equal(f.queries[0], '/containers/' + f.updater.Id + '/json');
  assert.deepEqual(f.waits, []);
});

test('custom hostname with no mount info requires unique matching IP and MAC and hostname', async () => {
  const f = deployment();
  f.local.mounts = '';
  assert.equal((await context(f.options)).app.Id, f.primary.Id);
  f.local.hostname = 'unrelated';
  await assert.rejects(context(f.options), /网络身份/);
  f.local.hostname = 'custom';
  f.other.NetworkSettings = f.updater.NetworkSettings;
  await assert.rejects(context(f.options), /2 个 updater.*重试 2 次/);
  f.local.interfaces = [];
  await assert.rejects(context(f.options), /0 个 updater/);
});

test('refresh all component IDs after Docker 404 during a rebuild', async () => {
  const f = deployment();
  const old = f.primary.Id;
  f.options.read = async path => {
    if (path === '/containers/' + old + '/json') {
      f.primary.Id = 'c'.repeat(64);
      throw Error('Docker 404');
    }
    return f.read(path);
  };
  assert.equal((await context(f.options)).app.Id, f.primary.Id);
  assert.deepEqual(f.waits,[1000]);
  assert.match(f.hints[0], /app.*404/);
  assert.equal(f.queries.filter(q=>q.includes(f.updater.Id)).length,2);
});

test('stop after two retries and show only the failing service, not configuration', async () => {
  for (const name of ['updater','app','db']) {
    const f = deployment();
    const missing = name === 'app' ? f.primary : f[name];
    f.options.read = async path => {
      if (path.includes(missing.Id)) throw Error('Docker 404');
      return f.read(path);
    };
    await assert.rejects(context(f.options), error => {
      const message = preparationError(error);
      assert.ok(message.includes('读取 ' + name + ' 容器') && message.includes('404'));
      assert.doesNotMatch(message, /secret|mysql:|[a-f0-9]{64}/);
      return true;
    });
    assert.deepEqual(f.waits,[1000,3000]);
  }
});

test('conflicting mount IDs and permanent Docker permissions never trigger retries', async () => {
  const f = deployment();
  f.local.mounts += '\n' + f.local.mounts.replace(f.updater.Id, f.other.Id);
  await assert.rejects(context(f.options), /标识冲突/);
  assert.equal(f.queries.length,0);
  const denied = Object.assign(Error('secret'), { code:'EACCES' });
  await assert.rejects(context({...deployment().options,wait:f.options.wait,read:async()=>{throw denied;}}),
    error => preparationError(error).includes('docker.sock'));
  assert.deepEqual(f.waits,[]);
});
