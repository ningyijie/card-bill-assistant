import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { label, latest, newer } from '../server/nas-update/release.mjs';
import { spec, checkServices, preparationError } from '../server/nas-update/engine.mjs';
import { install } from '../server/nas-update/install.mjs';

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
