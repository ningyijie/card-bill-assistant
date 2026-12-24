import { expect, test } from '@playwright/test';

for (const width of [375, 1440]) test('非专属卡官网试算和补全确认 ' + width, async ({ page, request }, info) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await page.setViewportSize({ width, height: 900 });
  const rule = { name: '微信消费返现', unit: '元', rate: 0.01, cap: 100, channels: ['微信'],
    cycle: 'month', scope: 'card', starts: '2026-12-01' };
  const c = { id: 5, label: '示例银行 · 旅行信用卡 1234', status: 'ready', p: { alert: true, warn: 90 },
    url: 'https://example.org', needs: [], references: [], assets: {}, rules: {}, services: [],
    suggestions: [
      { source: '微信消费返现1%，每月返现上限100元。', rule,
        preview: { ...rule, amount: 900, earned: 9, unknown: false, goal: { target: 10000, gap: 9100 } } },
      { source: '支付宝每月积分上限为2万分', rule: { ...rule, name: '支付宝消费积分', cap: 20000,
        rate: undefined, unit: '积分', channels: ['支付宝'] } },
    ] };
  const writes: unknown[] = [];
  await page.route('**/api/offers/channel-points', route => route.fulfill({ json: { channels: [], groups: [] } }));
  await page.route('**/api/offers/portfolio**', route => {
    if (route.request().method() === 'PUT') {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { cards: [c], channels: ['微信', '支付宝'], lines: [], date: '2026-12-22' } });
  });
  await page.goto('/cards?tab=points&cardId=5');
  await expect(page.locator('.wl-target')).toContainText('¥10,000');
  await expect(page.locator('.wl-target')).toContainText('¥9,100');
  await expect(page.getByText('待补充奖励比例')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({ path: info.outputPath('generic-' + width + '.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '补全规则' }).click();
  const modal = page.getByRole('dialog');
  await expect(modal.locator('#rate')).toHaveValue('');
  await expect(modal.locator('#cap')).toHaveValue(/^20000(\.00)?$/);
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  expect(writes).toHaveLength(0);
  await page.getByRole('button', { name: '核对并启用' }).click();
  await modal.locator('button[type=submit]').click();
  await expect(modal).toBeHidden();
  expect(writes).toMatchObject([{ action: 'extra', value: rule }]);
});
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

for (const width of [375, 1440]) test('悦卡复用个人条件，核对账单额度后一次启用，保留人工修改 ' + width, async ({ page, request }, info) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await page.setViewportSize({ width, height: 860 });
  const c = {
    id: 5, code: 'citic-yue', label: '中信银行 · 悦卡白金卡 1234', status: 'ready', title: '中信银行悦卡信用卡',
    p: { alert: true, warn: 90, birthday: 5, assets: 'mid' }, canShare: true,
    sources: { birthday: '同一持卡人', assets: '同一持卡人 · 同银行' },
    needs: ['待核对 · 固定额度'], references: [], assets: {}, rules: {}, services: [],
  };
  let read = 0;
  const saves: unknown[] = [];
  await page.route('**/api/offers/channel-points', r => r.fulfill({ json: { channels: [], groups: [] } }));
  await page.route('**/api/offers/portfolio**', route => {
    if (route.request().url().endsWith('/statement-hints')) {
      read++;
      return route.fulfill({ json: { status: 'read', date: '2026-12-18', limit: 25000, approved: '2026-12-02' } });
    }
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      saves.push(body.value);
      c.p = body.value;
      c.needs = [];
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { cards: [c], lines: [], channels: [], date: '2026-12-22' } });
  });
  await page.goto('/cards?tab=points&cardId=5');
  const review = page.getByRole('button', { name: '核对奖励条件' });
  await review.click();
  const modal = page.getByRole('dialog');
  const amount = modal.getByRole('spinbutton', { name: /固定额度/ });
  await expect(amount).toHaveValue('25000.00');
  await expect(modal.getByText('5 月', { exact: true })).toBeVisible();
  await expect(modal.getByText('超过 5 万至 20 万')).toBeVisible();
  expect(saves).toHaveLength(0);
  await expect(modal.getByText(/账单核卡日/)).toBeVisible();
  expect(await modal.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await expect(modal.getByRole('button', { name: '一键确认并启用' })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('conditions-' + width + '.png'), animations: 'disabled' });
  await modal.getByRole('button', { name: '一键确认并启用' }).click();
  await expect(modal).toBeHidden();
  expect(saves).toEqual([{ birthday: 5, assets: 'mid', limit: 25000, alert: true, warn: 90 }]);
  await review.click();
  await expect(amount).toHaveValue('25000.00');
  expect(read).toBe(1);
  await amount.fill('35000');
  await modal.getByText('核对账单').click();
  await expect(modal.getByText(/账单核卡日/)).toBeVisible();
  await expect(amount).toHaveValue('35000.00');
  await modal.getByText('已确认符合新户资格').click();
  await expect(modal.locator('input[type=date]')).toHaveValue('2026-12-02');
  await modal.getByRole('button', { name: '一键确认并启用' }).click();
  await expect(modal).toBeHidden();
  expect(saves[1]).toMatchObject({ limit: 35000, approved: '2026-12-02' });
  await expect(page.getByText('阶梯试算已启用')).toBeVisible();
  await page.setViewportSize({ width: 320, height: 568 });
  await review.click();
  await expect(modal.getByRole('button', { name: '一键确认并启用' })).toBeInViewport({ ratio: 1 });
  await modal.getByText('已确认符合新户资格').click();
  await modal.getByRole('button', { name: '一键确认并启用' }).click();
  await expect(modal).toBeHidden();
  expect(saves[2]).not.toHaveProperty('approved');
});

test('首次核对时慢账单保留手填额度，未确认新户前仍需资产档', async ({ page, request }) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await page.setViewportSize({ width: 375, height: 667 });
  const card = {
    id: 5, code: 'citic-yue', label: '中信银行 · 悦卡 1234', status: 'ready',
    p: { birthday: 6, alert: false, warn: 80 }, sources: { birthday: '本卡已保存' },
    needs: ['待核对 · 固定额度、日均资产档'], references: [], assets: {}, rules: {}, services: [],
  };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const saves: unknown[] = [];
  await page.route('**/api/offers/channel-points', r => r.fulfill({ json: { channels: [], groups: [] } }));
  await page.route('**/api/offers/portfolio**', async route => {
    if (route.request().url().endsWith('/statement-hints')) {
      await pending;
      return route.fulfill({ json: { status: 'read', date: '2026-12-18', limit: 25000, approved: '2026-12-01' } });
    }
    if (route.request().method() === 'PUT') {
      saves.push(route.request().postDataJSON().value);
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { cards: [card], lines: [], channels: [], date: '2026-12-22' } });
  });
  await page.goto('/cards?tab=points&cardId=5');
  await page.getByRole('button', { name: '核对奖励条件' }).click();
  const modal = page.getByRole('dialog');
  const amount = modal.getByRole('spinbutton', { name: /固定额度/ });
  await amount.fill('36500');
  release();
  await expect(modal.getByText(/账单核卡日/)).toBeVisible();
  await expect(amount).toHaveValue(/^36500/);
  await modal.locator('button[type=submit]').click();
  await expect(modal.getByText('请选择本月日均资产档')).toBeVisible();
  expect(saves).toHaveLength(0);
  await modal.getByText('已确认符合新户资格').click();
  await expect(modal.locator('input[type=date]')).toHaveValue('2026-12-01');
  await modal.locator('button[type=submit]').click();
  await expect(modal).toBeHidden();
  expect(saves).toEqual([{ ...card.p, limit: 36500, approved: '2026-12-01' }]);
});

for (const width of [375, 1440]) test('资料未齐时显示参考档，切换不保存，确认后仅展示实际进度 ' + width, async ({ page, request }, info) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await page.setViewportSize({ width, height: 900 });
  const c = {
    id: 5, code: 'citic-yue', label: '中信银行 · 悦卡白金卡 1234', status: 'ready', title: '中信银行悦卡信用卡',
    p: { alert: true, warn: 90 }, needs: ['待核对 · 固定额度、生日月、日均资产档'],
    references: [], assets: {}, rules: {}, services: [], guide: '按自然月分段计分。奖励次月底前补入，封顶后仍有基础分。',
  };
  const values = [32858, 28572, 71667, 66667, 207500, 200000];
  const scenarios = values.map((target, i) => ({
    label: ['超过20万', '超过5万至20万', '不超过5万'][Math.floor(i / 2)],
    rate: ['4 / 6 / 8', '8', '2 / 3 / 4', '4', '1 / 1.5 / 2', '2'][i],
    cap: 200000, earned: [145000,175000,62500,75000,17500,25000][i], target, gap: target - 25000,
  }));
  let reference = true;
  let writes = 0;
  await page.route('**/api/offers/channel-points', r => r.fulfill({ json: { channels: [], groups: [] } }));
  await page.route('**/api/offers/portfolio**', route => {
    if (route.request().method() !== 'GET') writes++;
    const line = { key: 'yue', ids: [5], name: '悦卡奖励积分', unit: '分', amount: 25000,
      reference, earned: reference ? 0 : 200000, cap: reference ? 0 : 200000,
      url: 'https://creditcard.ecitic.com/h5/info/220510/index.html',
      detail: '按计积分交易估算，封顶后仍有基础分。',
      goal: { scenarios, target: reference ? undefined : 25000, gap: reference ? undefined : 0,
        basis: '假设固定额度 ≥ ¥25,000',
        note: '奖励上限为固定额度的 8 倍，最高 20 万分。普通月按 5,000、10,000 元分段，生日月统一倍率。新户前三个自然月按最高资产档。金额按整元估算。' } };
    return route.fulfill({ json: { cards: [c], lines: [line], channels: [], date: '2026-12-22' } });
  });
  await page.goto('/cards?tab=points&cardId=5');
  await expect(page.locator('.wl-target')).toContainText('¥32,858');
  await expect(page.locator('.wl-target')).toContainText('¥7,858');
  await expect(page.locator('.wl-scenarios button')).toHaveCount(6);
  await page.screenshot({ path: info.outputPath('targets-' + width + '.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '超过20万生日月 ¥28,572' }).click();
  await expect(page.locator('.wl-target')).toContainText('¥3,572');
  await expect(page.locator('.wl-numbers')).toContainText('175,000');
  expect(writes).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  reference = false;
  c.needs = [];
  await page.reload();
  await expect(page.getByText('已封顶', { exact: true })).toBeVisible();
  await expect(page.getByText(/后续消费可考虑换卡/)).toBeVisible();
  await expect(page.getByText('参考试算')).toHaveCount(0);
});
