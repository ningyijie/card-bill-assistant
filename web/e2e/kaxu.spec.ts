import { test, expect, type Page } from '@playwright/test';

const btn=(p: Page, name: string) => p.getByRole('button', {name, exact:true}).first();
const password='only-synthetic-2027';
const phone='https://pocket.kaxu.chatgpt.site';
const nas='https://example.test';
async function create(page:Page) {
  await page.locator('input[name=pass]').fill(password);
  await page.locator('input[name=repeat]').fill(password);
  await btn(page,'创建账本').click();
}
test.beforeEach(async ({request})=>{
  await request.post('/__fixture',{data:{reset:true,installed:true,authed:true,upgrade:null}});
});

test('只在本机保存，解析邮件文字，跨模式保留和离线重开',async({page,context})=>{
  const calls:string[]=[];
  page.on('request',r=>{if(r.url().includes('/api/')||r.url().includes('/kaxu-sync'))calls.push(r.url())});
  await page.goto('/kaxu/');
  await expect(page.getByText('离线界面已就绪')).toBeVisible();
  await expect(btn(page,'本地模式')).toHaveAttribute('aria-pressed','true');
  await create(page);
  await btn(page,'加卡片').click();
  await page.getByLabel('银行名称').fill('测试银行');
  await page.getByLabel('卡号尾四位').fill('0308');
  await btn(page,'保存到本机').click();
  await btn(page,'账单').click();
  await btn(page,'从邮件导入账单').click();
  await page.getByLabel('账单文字').fill('测试银行 尾号0308 本期应还金额：人民币1,020.39 元，到期还款日2026年12月26日，账单日2026年12月05日');
  await btn(page,'识别并核对').click();
  await expect(page.locator('dialog [name=amount]')).toHaveValue('1020.39');
  await expect(page.locator('dialog [name=due]')).toHaveValue('2026-12-26');
  await expect(page.locator('dialog [name=date]')).toHaveValue('2026-12-05');
  await btn(page,'保存到本机').click();
  await btn(page,'我的').click();
  await expect(btn(page,'只读取 NAS 最新数据')).toHaveCount(0);
  await btn(page,'本地 + NAS').click();
  await expect(btn(page,'只读取 NAS 最新数据')).toBeVisible();
  await btn(page,'本地模式').click();
  await context.setOffline(true);
  await page.reload();
  await page.locator('[name=pass]').fill(password);
  await btn(page,'解锁').click();
  await expect(page.locator('.money')).toHaveText('¥1,020.39');
  expect(calls).toEqual([]);
});

test('私人手机版临时配对、自助授权、双向同步并切回本地',async({page,context,request})=>{
  // 使用两个虚拟 HTTPS 测试域名，所有网络请求都交给本地内存服务。
  await context.route('**/*',async route=>{
    const r=route.request();
    const url=new URL(r.url());
    if(url.origin===phone) {
      await route.fulfill({response:await request.get('/kaxu'+url.pathname)});
    } else if(url.origin===nas){
      const h=await r.allHeaders();
      const headers:Record<string,string>={};
      for(const name of ['origin','content-type','authorization'])if(h[name])headers[name]=h[name];
      const response=await request.fetch(url.pathname,{method:r.method(),headers,data:r.postDataBuffer()??undefined});
      await route.fulfill({response});
    }else await route.abort();
  });
  await page.goto(phone);
  await btn(page,'本地 + NAS').click();
  await create(page);
  await btn(page,'连接 NAS').click();
  await page.getByLabel('NAS 地址').fill(nas);
  await btn(page,'下一步').click();
  const href=await page.getByText('在 NAS 获取连接码').getAttribute('href');
  const admin=await context.newPage();
  await admin.goto(href!);
  await btn(admin,'确认授权并生成连接码').click();
  const value=await admin.locator('#pairValue').inputValue({timeout:5000});
  await page.locator('input[name=code]').fill(value);
  await btn(page,'确认连接').click();
  await btn(page,'只读取 NAS 最新数据').click({timeout:5000});
  await expect(page.getByText('已更新 NAS 副本')).toBeVisible();
  await btn(page,'首页').click();
  await btn(page,'加卡片').click();
  await page.getByLabel('银行名称').fill('移动银行');
  await page.getByLabel('卡号尾四位').fill('7412');
  await btn(page,'保存到本机').click();
  await btn(page,'我的').click();
  await btn(page,'手动双向同步（1 笔待提交）').click();
  await btn(page,'确认同步 1 笔').click();
  await expect(page.getByText('已写入 1 笔',{exact:false})).toBeVisible();
  const snapshot=await (await request.get('/api/local')).json();
  expect(snapshot.cards.some((c:{name:string})=>c.name==='移动银行 7412')).toBe(true);
  await btn(page,'本地模式').click();
  await expect(btn(page,'只读取 NAS 最新数据')).toHaveCount(0);
  await btn(page,'卡片').click();
  await expect(page.getByText('移动银行 7412')).toBeVisible();
  await btn(page,'我的').click();
  await btn(page,'本地 + NAS').click();
  await expect(btn(page,'连接 NAS')).toBeVisible();
});
