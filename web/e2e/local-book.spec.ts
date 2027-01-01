import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const password = 'fixture-account-2468';
test.beforeEach(async ({ request }) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
});
async function create(page: Page) {
  await page.getByLabel('设置本机口令').fill(password);
  await page.getByLabel('确认口令').fill(password);
  await page.getByRole('button', { name: '创建本机账本' }).click();
  await expect(page.getByText('保存在本机')).toBeVisible();
}
async function purchase(page: Page) {
  await page.getByText('＋ 记消费').click();
  await page.getByLabel('摘要').fill('测试订单');
  await page.getByLabel('实付金额').fill('99.01');
  await page.getByText('保存到本机').click();
  await expect(page.getByText('1. 消费 · 测试订单')).toBeVisible();
}

test('本机启动与断网重开，手动上传，旧备份恢复和重复同步', async ({ page, context, request }, info) => {
  await page.setViewportSize({ width: 390, height: 850 });
  const calls: string[] = [];
  page.on('request', req => { if (req.url().includes('/api/')) calls.push(req.url()); });
  page.on('dialog', dialog => dialog.accept());
  await page.goto('/local/');
  await expect(page.getByText('离线界面已就绪')).toBeVisible();
  await page.screenshot({ path: info.outputPath('create.png') });
  await create(page);
  await context.setOffline(true);
  await purchase(page);
  await page.reload();
  await page.getByLabel('本机口令').fill(password);
  await page.getByRole('button', { name: '解锁' }).click();
  await expect(page.getByText('1. 消费 · 测试订单')).toBeVisible();
  expect(calls).toEqual([]);
  await page.getByText('＋ 记回款').click();
  await page.getByLabel('匹配消费').selectOption('0');
  await page.getByLabel('到账金额').fill('9.05');
  await page.getByText('保存到本机').click();
  await expect(page.getByText('2. 到账 · 测试订单 回款')).toBeVisible();
  await context.setOffline(false);
  await page.getByText('读取 NAS', { exact: true }).click();
  await expect(page.getByText('已读取 NAS，保留本机 2 笔待同步记录。')).toBeVisible();
  expect((await (await request.get('/api/local')).json()).plans).toEqual([]);
  await page.getByText('标记已还').first().click();
  await expect(page.getByText(/3\. 结清/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('pending.png'), fullPage: true });
  await page.getByText('备份与恢复').click();
  await page.getByText('备份到 NAS', { exact: true }).click();
  await expect(page.getByText(/已备份到 NAS/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('backups.png') });
  const list = await (await request.get('/api/local/backups')).json();
  expect(list).toHaveLength(1);
  const raw = await (await request.get('/api/local/backups/' + list[0].id)).text();
  expect(raw).not.toContain('测试订单');
  expect(raw).not.toContain(password);
  await page.getByText('本机记录', { exact: true }).click();
  await page.getByText('同步到 NAS', { exact: true }).click();
  await expect(page.getByText(/同步完成，写入 3 笔/)).toBeVisible();
  const posted = await (await request.get('/api/local')).json();
  expect(posted.plans).toMatchObject([{ amount: 9901, left: 8996 }]);
  expect(posted.receipts).toMatchObject([{ amount: 905 }]);
  expect(posted.bills.filter((b: {paid:boolean})=>!b.paid)).toHaveLength(3);
  await page.getByText('备份与恢复').click();
  await page.getByText('查看 NAS 备份').click();
  await page.getByRole('button', { name: '恢复', exact: true }).click();
  await page.getByLabel('备份口令').fill('wrong');
  await page.getByText('验证并预览').click();
  await expect(page.getByRole('alert')).toContainText('口令不正确');
  await page.getByLabel('备份口令').fill(password);
  await page.getByText('验证并预览').click();
  await page.getByText('确认恢复到本机').click();
  await expect(page.getByText('待同步记录', { exact: true })).toBeVisible();
  await page.getByText('同步到 NAS', { exact: true }).click();
  await expect(page.getByText(/跳过已同步 3 笔/)).toBeVisible();
  await page.getByText('备份与恢复').click();
  await expect(page.getByText('查看恢复前副本')).toBeVisible();
});

test('窄屏文件备份恢复至新设备，登录过期和手动刷新', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 750 });
  await page.goto('/local/');
  await create(page);
  await purchase(page);
  await page.getByText('备份与恢复').click();
  const download = page.waitForEvent('download');
  await page.getByText('导出加密文件').click();
  const file = await (await download).path();
  await page.evaluate(async () => new Promise<void>((resolve,reject) => {
    const req = indexedDB.deleteDatabase('card-local-v1');
    req.onsuccess = () => resolve(); req.onerror = () => reject(req.error);
  }));
  await page.reload();
  await page.getByText('从备份恢复').click();
  await page.locator('input[type=file]').setInputFiles(file);
  await page.getByLabel('备份口令').fill(password);
  await page.getByText('验证并预览').click();
  await page.getByText('确认恢复到本机').click();
  await expect(page.getByText('1. 消费 · 测试订单')).toBeVisible();
  await request.post('/__fixture', { data: { authed: false } });
  await page.getByText('读取 NAS', { exact: true }).click();
  await page.getByLabel('NAS 管理员密码').fill('fixture');
  await page.getByRole('button', { name: '登录 NAS' }).click();
  await expect(page.getByText(/已登录/)).toBeVisible();
  await page.getByText('读取 NAS', { exact: true }).click();
  await expect(page.getByText(/已读取 NAS/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('账号隔离、版本冲突、重复提交和备份接口', async ({request}) => {
  const endpoint = '/api/local';
  const snapshot = async () => (await request.get(endpoint)).json();
  const { account, bills, cards } = await snapshot();
  expect(cards[0]).not.toHaveProperty('cardNoFullEnc');
  expect(cards[0]).not.toHaveProperty('holderName');
  const plan = { uid: randomUUID(), kind: 'plan', data: { amount: 1050, expected: 1050,
    description: '模拟消费', date: '2025-01-01', due: '2025-01-02' } };
  const sync = (changes: unknown[], user = account) => request.post(endpoint + '/sync', { data: { account: user, changes } });
  expect((await sync([plan], '0'.repeat(64))).status()).toBe(409);
  const bill = bills.find((b:{paid:boolean}) => !b.paid);
  await request.put('/api/bills/' + bill.id + '/paid', {data:{action:'full'}});
  expect((await sync([plan,{uid:randomUUID(), kind:'paid', target:{id:bill.id, version:bill.version}}])).status()).toBe(409);
  expect((await snapshot()).plans).toEqual([]);
  expect(await (await sync([plan])).json()).toMatchObject({ applied: 1, skipped: 0 });
  expect(await (await sync([plan])).json()).toMatchObject({ applied: 0, skipped: 1 });
  expect((await sync([{ ...plan, data: { ...plan.data, amount: 420 } }])).status()).toBe(409);
  const first = (await snapshot()).plans[0];
  const receipt = { kind: 'receipt', uid: randomUUID(), target: {id: first.id, version:first.version},
    data: { description:'到账', date:'2025-01-02', amount:800 } };
  expect((await sync([receipt])).ok()).toBeTruthy();
  expect((await sync([{ ...receipt, uid:randomUUID(), data:{...receipt.data, amount: 1} }])).status()).toBe(409);
  expect((await snapshot()).plans[0].left).toBe(250);
  expect((await request.post(endpoint + '/backups', { data: Buffer.from('plain text') })).status()).toBe(400);
  await request.post('/__fixture', { data: { authed:false } });
  expect((await request.get(endpoint)).status()).toBe(401);
  expect((await request.get(endpoint + '/backups')).status()).toBe(401);
  expect((await sync([plan])).status()).toBe(401);
});

test('数据中心切换本机，写入后未能刷新时原样重试，远程更改手动拉取', async ({ page, request }) => {
  await page.goto('/data');
  await page.getByRole('link', { name: '打开本机账本' }).click();
  await create(page);
  page.on('dialog', dialog => dialog.accept());
  await page.getByText('读取 NAS', { exact: true }).click();
  await expect(page.getByText(/已读取 NAS/)).toBeVisible();
  await purchase(page);
  await request.post('/__fixture', { data: { failNext: '/api/local' } });
  await page.getByText('同步到 NAS', { exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('原样重试');
  await page.getByText('同步到 NAS', { exact: true }).click();
  await expect(page.getByText(/跳过已同步 1 笔/)).toBeVisible();
  const after = await (await request.get('/api/local')).json();
  expect(after.plans).toHaveLength(1);
  await request.put('/api/bills/' + after.bills[0].id + '/paid', { data: { action: 'full' } });
  await expect(page.getByText('标记已还')).toHaveCount(4);
  await page.getByText('刷新 NAS 副本').click();
  await expect(page.getByText('标记已还')).toHaveCount(3);
});

test('另一窗口写入后旧窗口不能覆盖或上传旧账本', async ({ page, context }) => {
  await page.goto('/local/');
  await create(page);
  await page.getByText('读取 NAS', { exact: true }).click();
  await expect(page.getByText(/已读取 NAS/)).toBeVisible();
  await purchase(page);
  const second = await context.newPage();
  await second.goto('/local/');
  await second.getByLabel('本机口令').fill(password);
  await second.getByRole('button', { name: '解锁' }).click();
  await expect(second.getByText('1. 消费 · 测试订单')).toBeVisible();
  page.on('dialog', dialog => dialog.accept());
  second.on('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: '移除' }).click();
  await expect(page.getByText('1. 消费 · 测试订单')).toHaveCount(0);
  await second.getByText('同步到 NAS', { exact: true }).click();
  await expect(second.getByRole('alert')).toContainText('另一窗口');
  await second.getByText('刷新 NAS 副本').click();
  await expect(second.getByRole('alert')).toContainText('另一窗口');
});
