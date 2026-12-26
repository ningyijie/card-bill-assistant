import { expect, test } from '@playwright/test';

test('手机端消费分析支持跨卡垫资、CSV 导入及到账预览', async ({ page, request }, info) => {
  await request.post('/__fixture', { data: { reset:true, installed:true, authed:true, upgrade:null } });
  await page.setViewportSize({ width:375, height:812 });
  const card = '工行储蓄卡1234';
  const plan = { id:1, date:'2026-12-05', source:'测试银行（1234）', description:'垫付订单', destination:card,
    expected:1078800, amount:1078477, due:'2026-12-15', notify:true };
  const trend = ['07','08','09','10','11','12'].map((v,i) => ({ month:'2026-'+v, total:i===5?6500:i*2400, paid:1084977,
    credit:5000, debit:1500, advance:1078477, refunds:0, loss:0, realized:0, pending:0, creditRows:2, debitRows:2 }));
  const rows = [
    { key:'a', date:plan.date, type:'credit', account:plan.source, kind:'advance', amount:plan.amount, planId:1, description:plan.description },
    { key:'b', date:plan.date, type:'credit', account:plan.source, kind:'spend', category:'餐饮', amount:5000, description:'咖啡店' },
    { key:'c', date:plan.date, type:'debit', account:card, kind:'spend', category:'交通', amount:1500, description:'地铁' },
    { key:'d', date:plan.due, type:'debit', account:card, kind:'income', amount:-1078800, description:'汇入' },
  ].map(r=>({...r,candidates:[]}));
  await page.route('**/api/returns', route => route.fulfill({json:{today:'2026-12-25',plans:[plan],receipts:[],destinations:[card]}}));
  await page.route('**/api/returns/spending?*', route => route.fulfill({json:{trend,plans:[{...plan,linked:true}],rows,outstanding:plan.expected}}));
  let payload;
  await page.route('**/api/returns/debit', route => {
    payload = route.request().postDataJSON();
    return route.fulfill({json:{added:2,skipped:0}});
  });
  await page.goto('/spending?month=2026-12');
  await expect(page.locator('.sp-total')).toHaveText('¥65.00');
  await expect(page.locator('.sp-movement')).toHaveCount(4);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await expect(page.getByRole('button',{name:'导入储蓄卡流水'})).toBeEnabled();
  await expect(page.getByText('消费分析',{exact:true}).first()).toBeVisible();
  await page.screenshot({path:info.outputPath('spend.png'), animations:'disabled'});
  await page.getByRole('button',{name:/匹配到账/}).click();
  const modal = page.getByRole('dialog');
  await expect(modal.getByRole('button',{name:/确认匹配 1 笔/})).toBeEnabled();
  await modal.getByRole('button',{name:'取消'}).click();
  await page.getByRole('button',{name:'导入储蓄卡流水'}).click();
  await modal.locator('input[type=file]').setInputFiles({name:'bank.csv',mimeType:'text/csv',
    buffer:Buffer.from('日期,摘要,金额\n20261205,地铁,-15\n20261215,汇入,10788')});
  await expect(modal.getByText(/支出 ¥15.00 · 入账 ¥10,788.00/)).toBeVisible();
  await modal.getByRole('button',{name:'确认导入 2 笔'}).click();
  await expect(modal).toBeHidden();
  expect(payload).toEqual([{account:card,date:plan.date,description:'地铁',amount:1500},{account:card,date:plan.due,description:'汇入',amount:-1078800}]);
  await page.getByRole('link',{name:'管理储蓄卡'}).click();
  await expect(page.getByText('常用储蓄卡 · 1 张')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('桌面从首页进入待核对并关联跨卡垫资', async ({page,request}) => {
  await request.post('/__fixture', { data:{ reset:true, installed:true, authed:true, upgrade:null } });
  const month = '2026-12';
  const trend = [{month, credit:990000, creditRows:1, debitRows:0, debit:0, advance:0, paid:990000, refunds:0, loss:0, realized:0, total:990000, pending:1}];
  const item = { key:'c'+'a'.repeat(64), account:'测试银行（1234）', type:'credit', amount:990000, date:'2026-12-11',
    description:'支付宝-某商户', kind:'spend', category:'其他', pending:true, candidates:[99] };
  const plan = { id:99, source:item.account, date:item.date, description:'预售订单', amount:990000, received:0, linked:false };
  await page.route('**/api/returns', r=>r.fulfill({json:{today:'2026-12-25',plans:[],receipts:[]}}));
  await page.route('**/api/returns/spending?*', r=>r.fulfill({json:{trend,rows:[item],plans:[plan],outstanding:990000}}));
  let change;
  await page.route('**/api/returns/spending', r=>{
    change = r.request().postDataJSON();
    return r.fulfill({json:{ok:true}});
  });
  await page.goto('/');
  await expect(page.locator('.sp-summary')).toHaveCount(1);
  await page.getByRole('link',{name:/1 笔待核对，金额可能变化/}).click({timeout:8000});
  await page.locator('.sp-movement button').click();
  await expect(page.getByRole('dialog')).toContainText('预售订单');
  await page.getByRole('button',{name:'确认分类'}).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(change).toEqual({key:item.key,month,kind:'advance',planId:99});
});
