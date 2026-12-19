import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 393, height: 780 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

test('手机首页滚动和放大后仍能操作设置与末项导航', async ({ page, request, browserName }) => {
  test.skip(browserName !== 'chromium', '通过 CDP 模拟页面缩放');
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await page.goto('/');
  const settings = page.getByRole('button', { name: '设置与更多' });
  await expect(settings).toBeVisible();
  const client = await page.context().newCDPSession(page);
  const root = page.locator('#root');
  await expect.poll(() => root.evaluate(el => (el.scrollTop = 300, el.scrollTop))).toBeGreaterThan(0);
  await client.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.07 });
  await expect.poll(() => page.evaluate(() => window.visualViewport!.scale)).toBeGreaterThan(1);
  for (const button of [settings, page.locator('.mobile-tab-action').last()]) {
    await expect.poll(() => button.evaluate(el => {
      const r = el.getBoundingClientRect();
      const v = window.visualViewport!;
      return r.left >= v.offsetLeft - 1 && r.right <= v.offsetLeft + v.width + 1
        && r.top >= v.offsetTop - 1 && r.bottom <= v.offsetTop + v.height + 1;
    })).toBe(true);
  }
  await settings.click();
  await expect(page.locator('.mobile-more-page')).toBeVisible();
});
