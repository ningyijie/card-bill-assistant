import { expect,test } from '@playwright/test';

for (const width of [375,1440]) test('今日资金、校准、选卡与持卡价值 '+width,async({page,request},info)=>{
  await request.post('/__fixture',{data:{reset:true,installed:true,authed:true,upgrade:null}});
  await page.setViewportSize({width,height:850});
  const card={id:7,label:'测试银行 · 旅行卡 1234',status:'ready',bankName:'测试银行',displayLast4:'1234',
    nickname:'旅行卡',profile:{},p:{},needs:[],references:[],services:[],assets:{},rules:{},spendYtd:500000,purchases90:2};
  const day='2026-12-01';
  const days=Array.from({length:30},(_,i)=>({date:'2026-12-'+String(i+1).padStart(2,'0'),base:i<2?10000:-5000,
    normal:i<1?10000:i===1?20000:5000,out:i===2?15000:0,incoming:i===1?10000:0}));
  const account={name:'测试储蓄卡',id:'a'.repeat(64),amount:10000,days,time:null};
  const writes:unknown[]=[];
  const version='b'.repeat(64);
  await page.route('**/api/returns/funds',r=>{
    if(r.request().method()==='PUT'){
      writes.push(r.request().postDataJSON());
      return r.fulfill({json:{ok:true}});
    }
    return r.fulfill({json:{days,version,accounts:[account],date:day,bills:[],cards:[{id:7,name:card.label}],
      unknown:0,unassigned:0,inboundMissing:0,balance:10000,overdue:0,budget:100000}});
  });
  await page.route('**/api/returns/spending?*',r=>r.fulfill({json:{trend:[{month:'2026-12',total:12500,paid:12500,advance:0,refunds:0,loss:0,
    realized:0,credit:12500,debit:0,creditRows:1,debitRows:0,pending:1}],outstanding:0,plans:[],rows:[]}}));
  await page.route('**/api/returns',r=>r.fulfill({json:{today:day,plans:[],receipts:[]}}));
  await page.route('**/api/offers/catalog',r=>r.fulfill({json:{cards:[card],offers:[]}}));
  await page.route('**/api/offers/monthly-benefits?*',r=>r.fulfill({json:{rows:[],savings:[],billRewardEntries:[],cardSavings:[]}}));
  await page.route('**/api/offers/portfolio**',r=>r.fulfill({json:{date:day,cards:[card],channels:['微信'],lines:[
    {key:'cash',name:'立减金',ids:[7],unit:'元',delta:1,detail:'限微信',amount:0,earned:0,cap:100,warn:90,unknown:false}]}}));
  await page.route('**/api/offers/earnings?*',r=>r.fulfill({json:[{month:'2026-12',fees:[{cardId:7,amount:10}],
    cardSavings:[{cardId:7,total:22,bankName:'测试银行',currency:'CNY'}]}]}));
  const fits=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.goto('/');
  const funds=page.getByRole('button',{name:/资金日历/});
  await expect(funds).toBeVisible();
  await fits();
  await page.locator('.dm-card.nas-review').screenshot({path:info.outputPath('today.png')});
  await funds.click();
  const dialog=page.getByRole('dialog');
  await expect(dialog).toContainText('首次出现缺口');
  await dialog.getByText('含预计回款').click();
  await expect(dialog).not.toContainText('首次出现缺口');
  await fits();
  await page.screenshot({path:info.outputPath('calendar.png'),animations:'disabled'});
  await dialog.getByRole('button',{name:'校准余额'}).click();
  await page.getByLabel('当前可用余额').fill('123.45');
  await page.getByRole('button',{name:'确认当前余额'}).click();
  await expect.poll(()=>writes).toEqual([{version,kind:'balance',amount:12345,account:account.id}]);
  await page.goto('/cards?tab=debit');
  await expect(page.getByRole('button',{name:'校准余额'})).toBeVisible();
  await expect(page.getByRole('button',{name:'导入流水'})).toHaveCount(1);
  await fits();
  await page.goto('/cards?tab=value');
  await expect(page.getByText('净收益 ¥12.00',{exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('value.png'),animations:'disabled'});
  await fits();
  await page.goto('/spending?month=2026-12');
  await page.getByRole('button',{name:'设置预算'}).click();
  await page.getByLabel('每月预算').fill('4000');
  await page.getByRole('button',{name:'保存预算'}).click();
  await expect.poll(()=>writes[1]).toEqual({version,kind:'budget',amount:400000});
  await page.getByRole('button',{name:'2026 年复盘'}).click();
  await expect(page.getByText(/有记录 1 个月/)).toBeVisible();
  await fits();
  await page.goto('/use?pane=advice');
  await page.getByRole('button',{name:'试算 500 元',exact:true}).click();
  await expect(page.getByLabel('消费金额').first()).toHaveValue(/^500(\.00)?$/);
  await expect(page.getByLabel('本笔选卡建议')).toBeVisible();
  await page.getByLabel('消费金额').first().fill('100');
  await page.getByRole('button',{name:/试\s*算/}).first().click();
  await expect(page.getByLabel('本笔选卡建议')).toContainText('立减金 +1 元');
  await fits();
});
