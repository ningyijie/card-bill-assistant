import { expect, test } from '@playwright/test';

test('新增消费刷新日合计，同日超过 12 笔不拆页，月份切换后重新统计', async ({ page, request }) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  const plans = Array.from({ length: 24 }, (_, i) => ({
    id: i + 1, date: i < 12 ? '2026-12-23' : '2026-11-' + i, amount: 25000, expected: 25000,
    due: '2027-01-02', description: '酒店券 · 订单尾号' + (100000 + i), destination: '', source: '', notify: true,
  }));
  await page.route('**/api/returns', route => route.fulfill({ json: { today: '2026-12-23', plans, receipts: [] } }));
  await page.route('**/api/returns/plans', route => {
    const [row] = route.request().postDataJSON();
    plans.push({ ...row, id: plans.length + 1 });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/returns');
  const days = page.locator('.rd-day');
  const first = days.first().locator('.rd-day-toggle');
  await expect(days).toHaveCount(12);
  await expect(first).toContainText('¥3,000.00');
  await page.getByRole('button', { name: '记消费' }).click();
  const editor = page.getByRole('dialog', { name: '记录消费' });
  await editor.getByPlaceholder('商户或订单简称').fill('酒店券');
  await editor.getByLabel('消费金额').fill('14.50');
  await editor.getByRole('button', { name: '确认保存 1 笔' }).click();
  await expect(first).toContainText('13 笔');
  await expect(first).toContainText('¥3,014.50');
  await expect(days.first().locator('.rd-title-toggle')).toContainText('¥3,014.50');
  await page.locator('.return-panel .ant-pagination-next').click();
  await expect(days).toHaveCount(1);
  await expect(days.first()).toHaveAttribute('aria-label', '2026-11-12 消费汇总');
  await page.getByRole('combobox', { name: '回款统计月份' }).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').getByText('2026-12').click();
  await expect(first).toContainText('¥3,014.50');
  await expect(page.locator('.return-panel .ant-pagination')).toHaveCount(0);
});

for (const width of [390, 1440]) test('按消费日汇总同名订单，按卡筛选并展开原单 ' + width, async ({ page, request }, info) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  await page.setViewportSize({ width, height: width < 500 ? 844 : 980 });
  const product = '全国酒店预订代金券';
  const plans = [2970, 5940, 6930, 5940, 9900, 4951, 2970, 1250, 2350].map((price, i) => ({
    id: i + 1, amount: price * 100, expected: (i === 7 ? 1200 : price) * 100,
    date: i < 6 ? '2026-12-22' : i < 8 ? '2026-12-21' : '2026-12-18',
    description: i === 5 || i === 8 ? '旅行礼品券' : i === 7 ? '出行服务' : product + ' · 订单尾号10000' + i,
    due: i < 6 ? '2027-01-01' : i < 8 ? '2026-12-31' : '2026-12-28',
    destination: i < 5 ? '工行储蓄卡' : '招行储蓄卡', source: '示例消费卡', notify: true,
  }));
  const receipts = [1, 2, 7, 9].map(id => ({
    id, description: '到账 ' + id, date: '2026-12-27', amount: plans[id-1].amount,
    destination: plans[id-1].destination, allocations: [{ planId: id, amount: plans[id-1].amount }],
  }));
  await page.route('**/api/returns', route => route.fulfill({ json: { today: '2026-12-28', plans, receipts } }));
  await page.goto('/returns');
  const days = page.locator('.rd-day');
  const day = page.getByRole('region', { name: '2026-12-22 消费汇总' });
  const title = day.getByRole('button', { name: new RegExp(product) });
  await expect(days).toHaveCount(3);
  await expect(days.first()).toHaveAttribute('aria-label', '2026-12-22 消费汇总');
  await expect(day.locator('.rd-day-toggle')).toContainText('¥36,631.00');
  await expect(title).toHaveCount(1);
  await expect(title).toContainText('5 笔');
  await expect(title).toContainText('¥31,680.00');
  await expect(title).toContainText('¥22,770.00');
  await expect(day.locator('.return-record')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('daily-' + width + '.png'), animations: 'disabled' });
  if (width === 390) await page.setViewportSize({ width, height: 1460 });
  await page.locator('.return-panel').screenshot({ path: info.outputPath('groups-' + width + '.png'), animations: 'disabled' });
  if (width === 390) await page.setViewportSize({ width, height: 844 });
  await title.click();
  await expect(day.locator('.return-record')).toHaveCount(5);
  await expect(day.getByText(product + ' · 订单尾号100004')).toBeVisible();
  await day.getByRole('button', { name: '登记到账' }).first().click();
  await expect(page.getByRole('dialog', { name: '记录回款' })).toBeVisible();
  await page.getByRole('button', { name: /取\s*消/ }).click();
  await page.getByRole('button', { name: '全部收起' }).click();
  await expect(title).toHaveCount(0);
  await expect(days).toHaveCount(3);
  await page.getByRole('button', { name: '全部展开' }).click();
  if (width === 390) for (const narrow of [320, 375, 430, 390]) {
    await page.setViewportSize({ width: narrow, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(narrow);
    expect(await page.locator('.return-daily').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await page.getByRole('combobox', { name: '筛选收款卡' }).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').getByText('工行储蓄卡').click();
  await expect(days).toHaveCount(1);
  await expect(day.locator('.rd-day-toggle')).toContainText('¥31,680.00');
  await page.getByText('逐笔明细', { exact: true }).click();
  await expect(page.locator('.return-record')).toHaveCount(5);
  await page.getByText('按日汇总', { exact: true }).click();
  await expect(title).toBeVisible();
});

for (const width of [390, 1440]) test('回款跟踪，核对截图并收齐 ' + width, async ({ page, request }, info) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  await page.setViewportSize({ width, height: width < 500 ? 844 : 980 });
  const p = { id: 1, amount: 60000, expected: 60000, description: '订单 A', date: '2026-12-02', due: '2026-12-09', destination: '工行1234', source: '示例卡', notify: true };
  const plans = [p, { ...p, id: 2, description: '订单 B', amount: 120000, expected: 119000, date: '2026-12-08', due: '2026-12-15' },
    { ...p, id: 3, description: '订单 C', date: '2026-12-14', due: '2026-12-21' }];
  const receipts = [{ id: 1, amount: 20000, description: '首笔', date: '2026-12-05', destination: p.destination, allocations: [{ planId: 1, amount: 20000 }] }];
  await page.route('**/api/offers/catalog', route => route.fulfill({ json: { cards: [], offers: [], ollamaEnabled: false } }));
  await page.route('**/api/offers/monthly-benefits?*', route => route.fulfill({ json: { rows: [], savings: [], billRewardEntries: [], cardSavings: [] } }));
  await page.route('**/api/returns', route => route.fulfill({ json: { today: '2026-12-15', plans, receipts } }));
  await page.route('**/api/bill-images?purpose=receipts', route => route.fulfill({ json: { id: 'capture' } }));
  await page.route('**/api/bill-images?purpose=plans', route => route.fulfill({ json: { id: 'spend' } }));
  await page.route('**/api/bill-images/spend', route => route.fulfill({ json: { status: 'ready', pages: [
    { index: 1, fields: {}, transactions: [{ date: '2026-12-12', description: '测试商户', amount: 123.45 }] },
  ] } }));
  await page.route('**/api/bill-images/capture', route => route.fulfill({ json: { status: 'ready', pages: [
    { index: 1, fields: { tail: '1234' }, transactions: [{ date: '2026-12-15', description: '尾款', amount: 400 }] },
  ] } }));
  await page.route('**/api/returns/receipts', route => {
    const [value] = route.request().postDataJSON();
    expect(value.planIds).toEqual([1]);
    expect(value.amount).toBe(40000);
    receipts.push({ ...value, id: 2, allocations: [{ planId: 1, amount: value.amount }] });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/use');
  await expect(page.getByText('本期进度', { exact: true })).toBeVisible();
  await expect(page.locator('.ant-segmented').getByText('回款跟踪')).toHaveCount(0);
  const entry = width < 500 ? page.getByRole('button', { name: '回款', exact: true }) : page.getByRole('menuitem', { name: /回款跟踪/ });
  await entry.click();
  await expect(page).toHaveURL(/\/returns$/);
  if (width < 500) await expect(entry).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('逾期 6 天')).toBeVisible();
  await expect(page.getByText('¥2,190.00', { exact: true })).toBeVisible();
  await expect(page.getByText('今日到期')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({ path: info.outputPath('returns-' + width + '.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: '记消费' }).click();
  await expect(page.getByLabel('默认回款天数')).toHaveValue('10');
  await page.locator('input[type=file]').last().setInputFiles({ name: 'spend.png', mimeType: 'image/png', buffer: Buffer.from('fixture') });
  await expect(page.getByPlaceholder('商户或订单简称')).toHaveValue('测试商户');
  await expect(page.getByRole('dialog').locator('input[type=date]').last()).toHaveValue('2026-12-22');
  await expect(page.getByRole('dialog').locator('.ant-input-number-input').last()).toHaveValue('123.45');
  await page.screenshot({ path: info.outputPath('spend-' + width + '.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '记回款' }).click();
  await page.getByRole('button', { name: '匹配储蓄卡流水' }).click();
  const batch = page.getByRole('dialog');
  await batch.locator('input[type=file]').setInputFiles(['a.png', 'b.png'].map(name => ({
    name, mimeType: 'image/png', buffer: Buffer.from(name),
  })));
  await expect(batch.getByText('确认匹配 1 笔')).toBeVisible();
  await expect(batch.getByText(/晚到 6 天/).first()).toBeVisible();
  await batch.getByLabel('匹配天数').fill('3');
  await expect(batch.getByText('确认匹配 0 笔')).toBeVisible();
  await batch.getByLabel('匹配天数').fill('7');
  await expect(batch.getByText('确认匹配 1 笔')).toBeVisible();
  expect(await batch.locator('.ant-modal-body').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('statement-' + width + '.png'), animations: 'disabled' });
  await batch.getByRole('button', { name: /取\s*消/ }).click();
  await page.getByRole('button', { name: '记回款' }).click();
  await page.locator('input[type=file]').last().setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: Buffer.from('fixture') });
  await expect(page.getByText('同卡同额，仅一笔匹配，请核对。')).toBeVisible();
  await page.screenshot({ path: info.outputPath('match-' + width + '.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '确认保存 1 笔' }).click();
  await expect(page.getByText('¥1,790.00', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '已收齐', exact: true }).click();
  await expect(page.getByText('订单 A', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '到期未收 1' }).click();
  await expect(page.getByText('订单 B', { exact: true })).toBeVisible();
  await expect(page.getByText('订单 A', { exact: true })).toHaveCount(0);
  await page.goto('/use?pane=returns&plan=3');
  await expect(page).toHaveURL(/\/returns\?plan=3$/);
  await expect(page.locator('.return-focus')).toContainText('订单 C');
});

for (const width of [390, 1440]) test('按标题设置回款日并启用账单识别 ' + width, async ({ page, request }, info) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  await page.setViewportSize({ width, height: width < 500 ? 844 : 980 });
  await page.addInitScript(() => localStorage.setItem('returns.defaultDays', '7'));
  const rules: unknown[] = [];
  await page.route('**/api/returns', route => route.fulfill({ json: { today: '2026-12-15', plans: [], receipts: [], rules } }));
  await page.route('**/api/returns/rules', route => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ keyword: '星辰', days: 15, destination: '招行 1234', billFrom: '2026-12-15' });
    rules.push({ ...body, id: 1 });
    return route.fulfill({ json: { created: 0 } });
  });
  await page.goto('/returns');
  await page.getByRole('button', { name: '回款规则' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: /标题关键词/ }).fill('星辰');
  await dialog.getByLabel('规则天数').fill('15');
  await dialog.getByRole('combobox', { name: /收款卡/ }).fill('招行 1234');
  await dialog.getByText('从账单自动登记消费').click();
  await expect(dialog.locator('input[type=date]')).toHaveValue('2026-12-15');
  expect(await dialog.evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(width);
  await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('rules-' + width + '.png') });
  await dialog.getByRole('button', { name: '保存并识别账单' }).click();
  await expect(dialog.getByText('15 天回款')).toBeVisible();
  await dialog.getByRole('button', { name: /完\s*成/ }).click();
  await page.getByRole('button', { name: '记消费' }).click();
  await expect(dialog.getByLabel('默认回款天数')).toHaveValue('10');
  await expect(dialog.locator('input[type=date]').last()).toHaveValue('2026-12-25');
  await dialog.getByPlaceholder('商户或订单简称').fill('支付宝-星辰广场');
  await expect(dialog.locator('input[type=date]').last()).toHaveValue('2026-12-30');
  const destination = dialog.locator('.return-draft').getByRole('combobox', { name: /收款卡/ });
  await expect(destination).toHaveValue('招行 1234');
  await expect(page.locator('.ant-message-notice')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('matched-' + width + '.png') });
  await dialog.locator('input[type=date]').last().fill('2026-12-31');
  await dialog.getByPlaceholder('商户或订单简称').fill('支付宝-星辰广场南店');
  await expect(dialog.locator('input[type=date]').last()).toHaveValue('2026-12-31');
  await dialog.getByRole('button', { name: '按规则重算日期' }).click();
  await expect(dialog.locator('input[type=date]').last()).toHaveValue('2026-12-30');
  await destination.fill('');
  await expect(destination).toHaveValue('');
  await dialog.getByText('使用规则收款卡').click();
  await expect(destination).toHaveValue('招行 1234');
  await destination.fill('');
  await dialog.locator('.ant-input-number-input').nth(1).fill('100');
  const submitted = page.waitForRequest(req => req.url().endsWith('/api/returns/plans'));
  await page.route('**/api/returns/plans', route => route.fulfill({ json: { ok: true } }));
  await dialog.getByRole('button', { name: '确认保存 1 笔' }).click();
  expect((await submitted).postDataJSON()[0]).toMatchObject({ destination: '', amount: 10000, due: '2026-12-30' });
  await expect(dialog).toHaveCount(0);
});

for (const width of [390, 1440]) test('回款截图内新增常用卡并统一两笔消费的回款设置 ' + width, async ({ page, request }, info) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await page.setViewportSize({ width, height: width < 500 ? 844 : 980 });
  await page.emulateMedia({ reducedMotion: width < 500 ? 'reduce' : 'no-preference' });
  const account = '招行储蓄卡 1234';
  let destinations: string[] = [];
  await page.route('**/api/returns', route => route.fulfill({ json: { today: '2026-12-15', plans: [], receipts: [], destinations } }));
  await page.route('**/api/returns/destinations', route => {
    expect(route.request().postDataJSON()).toEqual({ previous: [], destinations: [account] });
    destinations = [account];
    return route.fulfill({ json: { destinations } });
  });
  await page.route('**/api/bill-images?purpose=plans', route => route.fulfill({ json: { id: 'orders' } }));
  await page.route('**/api/bill-images/orders', route => route.fulfill({ json: { status: 'ready', pages: [
    { index: 1, fields: {}, transactions: [
      { date: '2026-12-12', description: '订单 A', amount: 100 },
      { date: '2026-12-13', description: '订单 B', amount: 200 },
    ] },
  ] } }));
  await page.route('**/api/returns/plans', route => route.fulfill({ json: { ok: true } }));
  await page.goto('/returns');
  await page.getByRole('button', { name: '记消费' }).click();
  const dialog = page.getByRole('dialog', { name: '记录消费' });
  await dialog.locator('input[type=file]').setInputFiles({ name: 'orders.png', mimeType: 'image/png', buffer: Buffer.from('fixture') });
  const group = dialog.getByRole('region', { name: '第 1 张回款设置' });
  await group.getByLabel('预计回款日').fill('2026-12-25');
  await dialog.getByRole('button', { name: '管理收款卡' }).click();
  const manager = page.getByRole('dialog', { name: '常用收款卡' });
  await manager.getByLabel('新增收款卡').fill(account);
  await manager.getByRole('button', { name: '保存收款卡' }).click();
  await expect(manager).toHaveCount(0);
  await group.getByRole('combobox', { name: /收款卡/ }).click();
  const option = page.locator('.ant-select-dropdown:visible .ant-select-item-option').getByText(account);
  await expect(option).toBeInViewport();
  await option.click();
  await expect(option).toBeHidden();
  await expect(dialog.getByRole('button', { name: /2026-12-25 · 招行储蓄卡 1234/ })).toHaveCount(2);
  expect(await dialog.locator('.ant-modal-body').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('shared-' + width + '.png'), animations: 'disabled' });
  const submitted = page.waitForRequest(req => req.url().endsWith('/api/returns/plans'));
  await dialog.getByRole('button', { name: '确认保存 2 笔' }).click();
  expect((await submitted).postDataJSON()).toMatchObject([10000, 20000].map(amount => ({ amount, due: '2026-12-25', destination: account })));
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: '收款卡', exact: true }).click();
  await expect(manager.getByLabel('第 1 张收款卡简称')).toHaveValue(account);
});

for (const width of [390, 1440]) test('多张消费截图沿用本批收款卡和天数，上传后可统一改卡和指定日期 ' + width, async ({ page, request }, info) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  await page.setViewportSize({ width, height: width < 500 ? 844 : 980 });
  const account = '工行储蓄卡 2056';
  const destination = '招行储蓄卡 1234';
  const due = '2027-01-08';
  const orders = [
    { date: '2026-12-20', description: '订单 A', amount: 100 },
    { date: '2026-12-21', description: '订单 B', amount: 200 },
    { date: '2026-12-22', description: '订单 C', amount: 300 },
  ];
  await page.route('**/api/returns', route => route.fulfill({ json: {
    today: '2026-12-23', plans: [], receipts: [], destinations: [account],
  } }));
  await page.route('**/api/bill-images?purpose=plans', route => route.fulfill({ json: { id: 'batch' } }));
  await page.route('**/api/bill-images/batch', route => route.fulfill({ json: { status: 'ready', pages: [
    { index: 1, fields: {}, transactions: orders.slice(0, 2) },
    { index: 2, fields: {}, transactions: orders.slice(2) },
  ] } }));
  await page.route('**/api/returns/plans', route => route.fulfill({ json: { ok: true } }));
  await page.goto('/returns');
  await page.getByRole('button', { name: '记消费' }).click();
  const dialog = page.getByRole('dialog', { name: '记录消费' });
  await dialog.getByLabel('默认回款天数').fill('14');
  const card = dialog.getByRole('combobox', { name: /本批收款卡/ });
  await card.click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').getByText(account).click();
  await expect(card).toHaveValue(account);
  await dialog.locator('input[type=file]').setInputFiles(['a.png', 'b.png'].map(name => ({
    name, mimeType: 'image/png', buffer: Buffer.from(name),
  })));
  await expect(dialog.getByText('可保存 3 笔')).toBeVisible();
  await expect(dialog.getByRole('button', { name: /2027-01-03 · 工行储蓄卡 2056/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /2027-01-04 · 工行储蓄卡 2056/ })).toBeVisible();
  const single = dialog.locator('.return-draft').last();
  await expect(single.getByPlaceholder('商户或订单简称')).toHaveValue('订单 C');
  await expect(single.getByLabel('预计回款日')).toHaveValue('2027-01-05');
  await expect(single.getByRole('combobox', { name: /收款卡/ })).toHaveValue(account);
  await card.fill(destination);
  await card.blur();
  await dialog.getByRole('button', { name: '指定日期' }).click();
  await dialog.getByLabel('本批回款日', { exact: true }).fill(due);
  await expect(dialog.getByRole('button', { name: /2027-01-08 · 招行储蓄卡 1234/ })).toHaveCount(2);
  await expect(single.getByLabel('预计回款日')).toHaveValue(due);
  await expect(single.getByRole('combobox', { name: /收款卡/ })).toHaveValue(destination);
  expect(await dialog.locator('.ant-modal-body').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('batch-' + width + '.png'), animations: 'disabled' });
  const submitted = page.waitForRequest(req => req.url().endsWith('/api/returns/plans'));
  await dialog.getByRole('button', { name: '确认保存 3 笔' }).click();
  expect((await submitted).postDataJSON()).toMatchObject(orders.map(order => ({
    ...order, amount: order.amount * 100, due, destination,
  })));
  await expect(dialog).toHaveCount(0);
});

test('回款跟踪在窄屏切换月份和长卡名后保持在视口内', async ({ page, request }) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  const destination = '示例银行储蓄卡 · ' + 'A'.repeat(42);
  const plans = Array.from({ length: 8 }, (_, i) => ({
    id: i + 1, amount: 1078500, expected: 1078500, date: '2026-12-20', due: '2027-01-03',
    description: '订单' + i, destination, source: '示例卡', notify: true,
  }));
  await page.route('**/api/returns', route => route.fulfill({ json: { today: '2026-12-21', plans, receipts: [] } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/returns');
  await expect(page.locator('.return-balance')).toContainText('86,280.00');
  for (const name of ['回款统计月份', '筛选收款卡']) {
    const input = page.getByRole('combobox', { name });
    await input.focus();
    expect(await input.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    await input.press('ArrowDown');
    await input.press('ArrowDown');
    await input.press('Enter');
  }
  await expect(page.locator('.return-selects')).toContainText(destination);
  for (const width of [320, 375, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    for (const el of await page.locator('.return-selects .ant-select, .return-balance, .return-panel').all()) {
      const rect = await el.boundingBox();
      expect(rect!.x).toBeGreaterThan(0);
      expect(rect!.x + rect!.width).toBeLessThan(width);
    }
  }
});
