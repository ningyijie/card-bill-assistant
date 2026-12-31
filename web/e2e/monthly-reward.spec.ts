import { expect, test } from '@playwright/test';

test('本月实省展示支付优惠和待核对原因，可返回原消费', async ({ page, request }) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await page.setViewportSize({ width: 375, height: 812 });
  const card = { id: 7, bankName: '示例银行', displayLast4: '1234', nickname: '测试卡', profile: {} };
  await page.route('**/api/offers/catalog', route => route.fulfill({ json: { cards: [card], offers: [] } }));
  await page.route('**/api/offers/monthly-benefits?*', route => route.fulfill({ json: {
    rows: [], savings: [], billRewardEntries: [], cardSavings: [{ key: '7', ...card, cardId: 7, cardLast4: '1234',
      cashback: 0, cardCredit: 0, discount: 3.23, total: 3.23, manual: 0, pending: 1, currency: 'CNY',
      payments: [{ id: 3, date: '2026-12-25', amount: 3.23, label: '立减金', status: 'counted' },
        { id: 4, date: '2026-12-26', amount: 1, label: '红包', status: 'review' }] }],
  } }));
  await page.route('**/api/offers/earnings?*', route => route.fulfill({ json: [] }));
  await page.goto('/use?pane=savings');
  await expect(page.locator('.monthly-total')).toContainText('¥3.23');
  await page.getByRole('button', { name: '核对明细' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('立减金 ¥3.23');
  await expect(dialog).toContainText('疑似重复');
  await expect(dialog.getByRole('link', { name: '查看消费' }).last()).toHaveAttribute('href', '/returns?plan=4');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('本期用卡同时显示门槛、封顶差额和次月时间，桌面及手机可读', async ({ page, request }, info) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  await page.clock.setFixedTime(new Date('2026-12-13T12:00:00+08:00'));
  const cards = [
    { id: 1, bankName: '浙商银行', displayLast4: '1234', nickname: '文旅卡', profile: {} },
    { id: 2, bankName: '华夏银行', displayLast4: '5678', nickname: 'UP 白金卡', profile: {} },
  ];
  const common = { byCount: true, bank: null, goal: 10, startsOn: '2026-12-01', endsOn: '2026-12-31', basis: 'calendar_month' };
  const spendGoals = [
    { ...common, card: cards[0], ruleId: 'a'.repeat(24), name: '文旅卡每月消费10笔，返现1%', estimate: 10, remaining: 0, reminder: true },
    { ...common, card: cards[1], ruleId: 'reward-2', name: 'UP 成长金兑换', estimate: 8, remaining: 2, priority: true, automatic: true },
  ];
  const rows = [
    { offerId: 1, title: '文旅卡微信与支付宝消费返现', recommend: true, card: cards[0], linkedGoalId: spendGoals[0].ruleId,
      progress: spendGoals[0], rule: { channels: ['wechat', 'alipay'], discount: { type: 'cashback' }, needsEligibility: true },
      cashback: { earned: 5.73, spend: 572.79, cap: 100, headroom: 94.27, rate: 1 },
      reward: { kind: 'tourism', spend: 572.79, spendRemaining: 9427.21, availableOn: '2027-01-10' } },
    { offerId: 2, title: '华夏 UP 成长金兑换', spendPriority: true, card: cards[1], linkedGoalId: spendGoals[1].ruleId,
      progress: spendGoals[1], rule: { channels: [], discount: { type: 'service' } },
      reward: { kind: 'up', spend: 2356.78, availableOn: '2027-01-02',
        tiers: [{ tier: '白金卡', rate: 1, earned: 23.56, cap: 200, redeemCap: 100, spendRemaining: 17644 }] } },
  ];
  await page.route('**/api/offers/catalog', route => route.fulfill({ json: { cards, offers: [], ollamaEnabled: false } }));
  let mutedClaimCards: number[] = [];
  await page.route('**/api/offers/reward-claims/2', route => {
    expect(route.request().method()).toBe('PUT');
    mutedClaimCards = route.request().postDataJSON().enabled ? [] : [2];
    return route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/offers/monthly-benefits?*', route => route.fulfill({ json: {
    rows, spendGoals, mutedClaimCards, savings: [], billRewardEntries: [], cardSavings: [],
  } }));
  await page.route('**/api/offers/earnings?*', route => route.fulfill({ json: [
    { month: '2026-12', cardSavings: [{ cardId: 1, bankName: '浙商银行', currency: 'CNY', total: 100.01 }], fees: [{ cardId: 1, amount: 40 }] },
  ] }));
  await page.goto('/use?pane=advice');
  await expect(page.getByText('今天刷哪张卡？')).toBeVisible();
  await expect(page.locator('.nas-line').first()).toContainText('UP 成长金兑换');
  await page.getByText('本月实省', { exact: true }).first().click();
  await page.getByRole('button', { name: /年趋势与净收益/ }).click();
  await expect(page.getByText('净收益 ¥60.01')).toBeVisible();
  await page.getByText(/逐卡净收益/).click();
  await expect(page.getByText('本卡净额 ¥60.01')).toBeVisible();
  await page.goto('/use');
  const goals = page.getByRole('region', { name: '消费达标' });
  await expect(goals.getByRole('article')).toHaveCount(2);
  await expect(goals).toContainText('¥9,427.21');
  await expect(goals).toContainText('预计可领 ¥5.73');
  await expect(goals).toContainText('笔数已达标');
  await expect(goals).toContainText('1月10日');
  await expect(goals).toContainText('还差 2 笔');
  await expect(goals).toContainText('预计累计 23.56 / 200 UP 金');
  await expect(goals).toContainText('1月2日');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1500 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await goals.screenshot({ path: info.outputPath(`monthly-rewards-${width}.png`), animations: 'disabled' });
  }
  await page.goto('/use?cardId=2');
  const reminder = goals.getByRole('switch', { name: '次月 2 日兑换提醒' });
  await expect(reminder).toBeChecked();
  await reminder.click();
  await expect(reminder).not.toBeChecked();
  await expect(goals.getByRole('article')).toHaveCount(1);
  await expect(goals).not.toContainText('文旅卡');
  await expect(goals.getByRole('button', { name: '查看与核对' })).toHaveCount(0);
  await expect(goals.getByRole('button', { name: '编辑卡片' })).toBeVisible();
  cards[1].nickname = 'UP 卡';
  rows[1].reward.tiers!.push({ tier: '金卡', rate: 0.5, earned: 11.78, cap: 100, redeemCap: 50, spendRemaining: 17644 });
  await page.reload();
  await goals.getByRole('button', { name: '填写卡等级' }).click();
  await expect(page.getByText('卡产品名称', { exact: true })).toBeVisible();
});

test('渠道积分展示合并进度，手机上能调整倍率、预警比例和开关', async ({ page, request }, info) => {
  await request.post('/__fixture', { data: { reset: true, installed: true, authed: true, upgrade: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  const cards = [
    { id: 3, bankName: '建设银行', displayLast4: '1001', nickname: '家庭卡', profile: {} },
    { id: 4, bankName: '华夏银行', displayLast4: '2001', nickname: '优享白', profile: {} },
    { id: 5, bankName: '华夏银行', displayLast4: '2002', nickname: 'Safari', profile: {} },
  ];
  const rule = { channel: '微信', limit: 20000, rate: 1, warnAt: 90, notify: true, preset: true, custom: false };
  const pointGroups = [
    { bank: cards[0].bankName, cards: cards.slice(0, 1), channels: [
      { ...rule, limit: 10000, earned: 10000, remaining: 0, stage: 'full' },
    ] },
    { bank: cards[1].bankName, cards: cards.slice(1), channels: [
      { ...rule, earned: 18500, remaining: 1500, amount: 18500.8, gap: 1500, stage: 'near' },
      { ...rule, channel: '支付宝', earned: 4000, remaining: 16000, stage: 'open' },
      { ...rule, channel: '京东', earned: null, remaining: null, stage: null },
    ] },
  ];
  await page.route('**/api/offers/catalog', route => route.fulfill({ json: { cards, offers: [], ollamaEnabled: false } }));
  await page.route('**/api/offers/monthly-benefits?*', route => route.fulfill({ json: {
    rows: [], spendGoals: [], savings: [], billRewardEntries: [], cardSavings: [], pointGroups, pointChannels: ['微信', '支付宝', '京东'],
  } }));
  await page.route('**/api/offers/channel-points', route => route.fulfill({ json: route.request().method() === 'GET'
    ? { groups: pointGroups, channels: ['微信', '支付宝', '京东'] } : { ok: true } }));
  await page.goto('/use');
  const panel = page.getByRole('region', { name: '渠道积分' });
  await expect(panel.getByRole('article')).toHaveCount(3);
  await expect(panel.getByRole('article').first()).toContainText('预计封顶');
  await expect(panel.getByRole('article').nth(1)).toContainText('封顶约 ¥20,000');
  await expect(panel.getByRole('article').nth(1)).toContainText('还差约 ¥1,500');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1400 });
    await panel.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await panel.screenshot({ path: info.outputPath(`channel-points-${width}.png`), animations: 'disabled' });
  }
  await panel.getByRole('button', { name: /查看全部/ }).click();
  await expect(panel.getByRole('article')).toHaveCount(4);
  await panel.getByRole('link', { name: /调整建设银行/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('个人参考值');
  await dialog.getByLabel('自然月上限（分）').fill('15000');
  await dialog.getByLabel('每元积分').fill('1.5');
  await dialog.getByLabel('预警比例').fill('80');
  await expect(dialog).toContainText('12,000 分预警');
  await dialog.getByRole('switch').click();
  const save = page.waitForRequest(r => r.method() === 'PUT' && r.url().endsWith('/api/offers/channel-points'));
  await dialog.getByRole('button', { name: '保存上限' }).click();
  expect((await save).postDataJSON()).toEqual({ cardId: 3, channel: '微信', rule: {
    limit: 15000, rate: 1.5, warnAt: 80, notify: false,
  } });
  await expect(dialog).not.toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByLabel('搜索积分分组').fill('2002');
  await page.locator('.bp-list button').click();
  await expect(page.locator('.bp-bank')).toContainText('2 张卡共享');
  await expect(page.locator('.bp-row')).toHaveCount(3);
  await page.getByRole('button', { name: '调整支付宝上限' }).click();
  await expect(dialog).toContainText('华夏银行 · 支付宝积分');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toBeHidden();
  await page.setViewportSize({ width: 360, height: 800 });
  // 等待移动导航接管页面，再像实际用户一样点开搜索框输入卡尾。
  await expect(page.getByRole('button', { name: '设置与更多' })).toBeVisible();
  const groupPicker = page.getByLabel('积分分组', { exact: true });
  await groupPicker.click();
  await groupPicker.fill('1001');
  await page.locator('.bp-option').filter({ hasText: '建设银行' }).click();
  await page.locator('.bp-rules').getByRole('button', { name: '添加渠道' }).click();
  await dialog.getByRole('button', { name: '京东' }).click();
  await expect(dialog).toContainText('建设银行 · 京东积分');
  await page.goto('/use?cardId=5');
  await expect(panel).not.toContainText('建设银行');
  await expect(panel).toContainText('优享白');
  await expect(panel).toContainText('Safari');
  await expect(panel).toContainText('剩余 1,500 分');
});
