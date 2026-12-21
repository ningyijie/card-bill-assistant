import { expect, test } from '@playwright/test';
for (const width of [375, 1440])
  test('持卡权益共享预留与规则保存 ' + width, async ({ page, request }) => {
    await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
    await page.setViewportSize({ width, height: 900 });
    const c = {
      id: 5,
      code: 'hxb-safari',
      label: '华夏银行 · 美运Safari 1234',
      status: 'ready',
      p: { alert: true, warn: 90 },
      needs: [],
      references: [],
      assets: {},
      rules: {},
      services: [
        {
          name: '机场 / 高铁',
          key: 'lounge',
          limit: 12,
          remaining: 12,
          active: true,
          start: '2026-01-01',
          end: '2026-12-31',
          choices: [{ label: '机场', cost: 2 }],
          history: [],
        },
      ],
    };
    await page.route('**/api/offers/channel-points', (route) => route.fulfill({ json: { channels: [], groups: [] } }));
    await page.route('**/api/offers/portfolio**', (route) => {
      if (route.request().method() === 'PUT') {
        const op = route.request().postDataJSON();
        if (op.action === 'use') {
          expect(op).toMatchObject({ key: 'lounge', people: 1, date: '2026-12-22', choice: 0, reserved: true });
          c.services[0].remaining = 10;
        } else expect(op).toMatchObject({ action: 'personal', value: { alert: true, warn: 90 } });
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: { cards: [c], channels: ['微信'], lines: [], date: '2026-12-22' } });
    });
    await page.goto('/cards?tab=points&cardId=5');
    await page.getByText('核对奖励条件', { exact: true }).click();
    const modal = page.getByRole('dialog');
    await modal.locator('button[type=submit]').click();
    await expect(modal).toBeHidden();
    await page.getByText('登记使用或预约', { exact: true }).click();
    await modal.getByRole('switch').click();
    await modal.locator('button[type=submit]').click();
    await expect(page.getByText(/余 10 \/ 12/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });

test('下一笔试算保留输入，改金额清除旧结果', async ({ page, request }) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await page.setViewportSize({ width: 375, height: 860 });
  await page.route('**/api/offers/catalog', (r) =>
    r.fulfill({ json: { cards: [], offers: [], ollamaEnabled: false } }),
  );
  await page.route('**/api/offers/monthly-benefits?*', (r) =>
    r.fulfill({
      json: { rows: [], spendGoals: [], savings: [], billRewardEntries: [], cardSavings: [], pointGroups: [] },
    }),
  );
  await page.route('**/api/offers/portfolio**', (r) =>
    r.fulfill({
      json: {
        date: '2026-12-22',
        channels: ['微信'],
        cards: [{ id: 1, label: '文旅卡', assets: {}, services: [], needs: [], references: [] }],
        lines: [
          {
            key: 'a',
            ids: [1],
            name: '文旅立减金',
            earned: 10,
            cap: 100,
            amount: 1000,
            unit: '元',
            delta: new URL(r.request().url()).searchParams.get('plan') === '500' ? 5 : 0,
          },
        ],
      },
    }),
  );
  await page.goto('/use?pane=advice');
  const amount = page.getByLabel('消费金额', { exact: true }).first();
  await amount.fill('500');
  await page.locator('.wl-box button[type=submit]').click();
  await expect(page.getByText('预计增加 5 元')).toBeVisible();
  await expect(amount).toHaveValue(/^500/);
  await amount.fill('300');
  await expect(page.getByText('预计增加 5 元')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
