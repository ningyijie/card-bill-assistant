import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page, request }) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  await page.route('**/api/offers/catalog', route => route.fulfill({ json: { cards: [], offers: [], ollamaEnabled: false } }));
  await page.route('**/api/offers/sources', route => route.fulfill({ json: [] }));
  await page.route('**/api/offers/weread-collection', route => route.fulfill({
    json: { authorized: false, accounts: [], activeAccountId: null },
  }));
  await page.route('**/api/offers/wechat-sync-runs', route => route.fulfill({ json: { runs: [], nextBefore: null } }));
});

test('电脑侧栏独立进入同步工具，设置按分类显示且链接可刷新', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await request.post('/api/settings/notification-channels', {
    data: { type: 'bark', name: '我的手机', enabled: true, config: { url: 'https://example.test/phone' } },
  });
  await page.goto('/settings');
  const settings = page.getByRole('navigation', { name: '设置分类' });
  await expect(settings.getByRole('link')).toHaveCount(4);
  await expect(page.getByRole('button', { name: '添加渠道' })).toBeVisible();
  await expect(page.getByLabel('原密码', { exact: true })).not.toBeVisible();
  await expect(page.locator('.settings-page')).not.toContainText('邮箱绑定');
  await expect(page.locator('.notification-channel-name')).toHaveText('我的手机');
  await expect(page.getByRole('button', { name: '添加渠道' })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('desktop-settings.png'), animations: 'disabled' });
  await settings.getByRole('link', { name: '账号安全' }).click();
  await expect(page.getByLabel('原密码', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('原密码', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '添加渠道' })).toHaveCount(0);
  for (const [name, path] of [['邮箱绑定', '/email'], ['解析器中心', '/parsers'], ['活动来源', '/sources']]) {
    const item = page.getByRole('menuitem', { name });
    await item.click();
    await expect(page).toHaveURL(path);
    await expect(item).toHaveClass(/ant-menu-item-selected/);
  }
  await page.getByRole('tab', { name: '公众号同步记录' }).click();
  await expect(page).toHaveURL('/sources?tab=wechat-runs');
  await expect(page.getByLabel('同步来源')).toBeVisible();
  await page.goto('/settings?section=unknown');
  await expect(settings.getByRole('link', { name: '通知提醒' })).toHaveAttribute('aria-current', 'page');
});

test('手机从齿轮直达各分类，返回工具页，保留回款等主入口和原同步入口', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/bills');
  await page.getByRole('button', { name: '设置与更多' }).click();
  const more = page.getByRole('region', { name: '更多功能' });
  await expect(more.getByRole('button', { name: '主题外观' })).toBeVisible();
  await expect(page.locator('.mobile-tab-action')).toHaveText(['首页', '账单', '用卡', '回款', '卡片']);
  await page.screenshot({ path: info.outputPath('mobile-shortcuts.png'), animations: 'disabled' });
  const back = page.getByLabel('返回', { exact: true });
  for (const name of ['账号安全', '主题外观', '关于系统', '通知提醒']) {
    await more.getByRole('button', { name }).click();
    await expect(page.getByRole('link', { name })).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.settings-grid:visible')).toHaveCount(1);
    await back.click();
    await expect(more).toBeVisible();
  }
  await more.getByRole('button', { name: '活动来源' }).click();
  await expect(page.getByRole('tab', { name: '公众号同步记录' })).toBeVisible();
  await back.click();
  await expect(more).toBeVisible();
  await back.click();
  await expect(more).toBeHidden();
  await expect(page).toHaveURL('/bills');
});

test('数据概览、还款日历与卡片年费入口可独立访问', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/offers/models', r => r.fulfill({ json: { enabled: false, models: [] } }));
  await page.route('**/api/offers/community/apify', r => r.fulfill({ json: { configured: false } }));
  await page.route('**/api/offers/community/daily', r => r.fulfill({ json: { enabled: false } }));
  await page.goto('/data');
  await expect(page.getByText('未授权', { exact: true })).toBeVisible();
  await expect(page.getByText(/内置 OCR 不受影响/)).toBeVisible();
  await page.route('**/api/agenda?*kind=credit_bill*', r => r.fulfill({ json: { items: [], total: 0 } }));
  await page.goto('/bills?calendar=1');
  await expect(page.getByRole('dialog')).toContainText('暂无待还账单');
  await page.route('**/api/cards/annual-fee-overview', r => r.fulfill({ json: { asOf: '2026-12-21', spending: [] } }));
  await page.goto('/cards?tab=annual');
  await expect(page.getByLabel('筛选年费卡片')).toBeVisible();
  await page.getByText('我的卡片', { exact: true }).first().click();
  await expect(page).toHaveURL(/cards\?tab=list/);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/offers/monthly-benefits?*', r => r.fulfill({ json: { rows: [], cardSavings: [], spendGoals: [] } }));
  await page.getByRole('button', { name: '用卡概览' }).first().click();
  await expect(page.getByRole('dialog')).toContainText('暂无本期目标');
});
