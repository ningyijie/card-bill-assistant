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

test('手机放大后回款筛选和列表末尾不被固定导航遮住', async ({ page, request, browserName }) => {
  test.skip(browserName !== 'chromium', '通过 CDP 模拟页面缩放');
  await page.setViewportSize({ width: 402, height: 660 });
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  const plans = Array.from({ length: 8 }, (_, i) => ({
    id: i + 1, date: '2026-12-20', due: '2027-01-03', description: '订单' + i,
    amount: 10000, expected: 10000, destination: '示例卡', source: '', notify: true,
  }));
  await page.route('**/api/returns', route => route.fulfill({ json: { today: '2026-12-21', plans, receipts: [] } }));
  await page.goto('/returns');
  const filters = page.locator('.return-selects');
  await expect(filters).toBeVisible();
  const filtersClear = () => filters.evaluate(el => {
    const header = document.querySelector('.mobile-app-header')!.getBoundingClientRect();
    const gap = el.getBoundingClientRect().top - header.bottom;
    const padding = parseFloat(getComputedStyle(el.closest('.page-mobile')!).paddingTop);
    const reachable = [...el.querySelectorAll('.ant-select')].every(select => {
      const r = select.getBoundingClientRect();
      return select.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    return Math.abs(header.top - window.visualViewport!.offsetTop) < 1 && gap > 0 && gap <= padding + 1 && reachable;
  });
  await expect.poll(filtersClear).toBe(true);

  // 单改 scale 时 offsetTop 仍为 0，需先以屏幕下方为中心捏合，再还原到手机聚焦后的比例。
  const client = await page.context().newCDPSession(page);
  const scale = (pageScaleFactor: number) => client.send('Emulation.setPageScaleFactor', { pageScaleFactor });
  await client.send('Input.synthesizePinchGesture', { x: 201, y: 645, scaleFactor: 1.2, gestureSourceType: 'touch' });
  await scale(16 / 15);
  await expect.poll(() => page.evaluate(() => window.visualViewport!.offsetTop)).toBeGreaterThan(30);
  await expect.poll(filtersClear).toBe(true);

  // 放大后视口靠上时，多余的高度落在底部。
  await scale(1);
  await scale(16 / 15);
  const root = page.locator('#root');
  await expect.poll(() => root.evaluate(el => {
    el.scrollTop = el.scrollHeight;
    const viewport = window.visualViewport!;
    const bottom = viewport.offsetTop + viewport.height;
    const nav = document.querySelector('.mobile-bottom-nav')!.getBoundingClientRect();
    return window.innerHeight - bottom > 30 && Math.abs(nav.bottom - bottom) < 1
      && document.querySelector('.return-panel')!.getBoundingClientRect().bottom < nav.top;
  })).toBe(true);
  await root.evaluate(el => { el.scrollTop = 0; });
  await scale(1);
  await expect.poll(filtersClear).toBe(true);
});
