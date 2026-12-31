import { expect, test } from '@playwright/test';

for (const width of [375, 1440]) test('功能搜索和回款明细筛选 ' + width, async ({ page, request }) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await page.setViewportSize({ width, height: 840 });
  await page.route('**/api/returns', r => r.fulfill({ json: {
    today: '2026-12-15', receipts: [],
    plans: ['旅行', '出行'].map((description, index) => ({
      id: index + 1, date: '2026-12-02', due: '2026-12-1' + (index ? 8 : 2), description,
      amount: 123456 + index, expected: 123456 + index, source: '信用卡', destination: '储蓄卡 1234', notify: true,
    })),
  } }));
  await page.goto('/bills');
  if (width < 768) {
    await page.getByRole('button', { name: '设置与更多' }).click();
    await page.getByRole('button', { name: '搜索功能' }).click();
  } else {
    await expect(page.getByRole('button', { name: '搜索功能' })).toBeVisible();
    await page.keyboard.press('Control+k');
  }
  const search = page.getByLabel('输入功能名称');
  await expect(search).toBeFocused();
  await search.fill('年费');
  await expect(page.getByRole('option', { name: /年费管理/ })).toBeVisible();
  await search.fill('回款');
  await expect(page.getByRole('option', { selected: true })).toContainText('回款概览');
  await search.press('ArrowDown');
  await expect(page.getByRole('option', { selected: true })).toContainText('记回款');
  await search.press('ArrowUp');
  await search.press('Enter');
  await expect(page).toHaveURL(/returns\?view=all/);
  await page.getByRole('button', { name: '收起分析' }).click();
  await expect(page.locator('.ro-details')).toBeHidden();
  await page.reload();
  await expect(page.getByRole('button', { name: '展开分析' })).toBeVisible();
  const input = page.getByLabel('搜索回款记录');
  await input.fill('¥1,234.56');
  await expect(page.locator('.return-record')).toHaveCount(1);
  await expect(page.locator('.return-record')).toContainText('旅行');
  await expect(page.locator('.return-balance')).toContainText('2,469.13');
  await expect(page.getByText('整日登记')).toHaveCount(0);
  await input.fill('储蓄卡1234');
  await expect(page.locator('.return-record')).toHaveCount(2);
  await input.fill('无匹配');
  await expect(page.getByText('当前范围未找到匹配记录')).toBeVisible();
  await page.getByRole('button', { name: '清空搜索' }).click();
  await expect(page.getByText('整日登记')).toBeVisible();
  await page.getByRole('button', { name: /查看到期未收/ }).click();
  await expect(page).toHaveURL(/view=due/);
  await expect(page.locator('.return-panel')).not.toContainText('出行');
  await expect(page.locator('.return-panel')).toContainText('旅行');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
});

test('手机账单直接应用输入的关键词和清除筛选', async ({ page, request }) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await page.setViewportSize({ width: 375, height: 840 });
  await page.goto('/bills');
  await page.getByRole('button', { name: /筛\s*选/ }).click();
  await page.getByPlaceholder('搜索银行、卡尾或提醒').fill('0988');
  await page.getByRole('button', { name: '查看结果' }).click();
  await expect(page.locator('.bill-applied')).toContainText('0988');
  await expect(page).toHaveURL(/q=0988/);
  await page.locator('.bill-applied').getByRole('button').click();
  await expect(page).not.toHaveURL(/q=0988/);
});
