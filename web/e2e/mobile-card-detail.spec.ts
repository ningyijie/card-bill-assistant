import { expect, test, type Locator } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });

test.beforeEach(async ({ page, request }) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  await page.goto('/cards');
});

async function expectCentered(face: Locator) {
  await expect.poll(() => face.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return Math.abs((rect.left + rect.right - window.innerWidth) / 2);
  })).toBeLessThanOrEqual(1);
}

test('单卡详情在不同手机宽度下居中且无需横滑', async ({ page }, info) => {
  await page.locator('.bank-card').filter({ hasText: '中信银行' }).click();
  const track = page.locator('.mobile-card-detail-carousel');
  const face = track.locator('.bank-card-face');
  await expect(face).toHaveCount(1);
  for (const width of [390, 320, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await expectCentered(face);
    expect(await track.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    if (width === 390) {
      const first = await track.getByText('本期进度').boundingBox();
      const last = await track.getByText('年费减免记录').boundingBox();
      expect(first!.y).toBeCloseTo(last!.y, 0);
      expect(Math.abs(first!.x + last!.x + last!.width - width)).toBeLessThanOrEqual(2);
      await page.screenshot({ path: info.outputPath('card-center-390.png'), animations: 'disabled' });
    }
  }
});

test('多卡详情横滑到首尾时卡面居中', async ({ page }) => {
  await page.locator('.bank-card').filter({ hasText: '交通银行' }).first().click();
  const track = page.locator('.mobile-card-detail-carousel');
  const faces = track.locator('.bank-card-face');
  await expect(faces).toHaveCount(4);
  await expectCentered(faces.first());
  await track.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  await expectCentered(faces.last());
});
