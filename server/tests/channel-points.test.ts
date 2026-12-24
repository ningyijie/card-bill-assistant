import { beforeEach, expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';

const db = vi.hoisted(() => ({
  card: { findMany: vi.fn() }, billTransaction: { findMany: vi.fn() },
  appSetting: { findMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
}));
vi.mock('../src/lib/prisma', () => ({ prisma: db }));
import { collectPointReminders, loadChannelPoints, pointChannel, pointRuleInput, savePointRule } from '../src/modules/offers/channel-points';

const now = fromYmd('2026-12-14');
const card = { id: 1, bankName: '华夏银行', holderName: '测试甲', nickname: '优享白', displayLast4: '0001', rewardProfile: {} };
const ccb = { ...card, id: 5, bankName: '中国建设银行', nickname: '家庭卡' };
const tx = (cardId: number, amount: number, description = '财付通-美团') => ({ cardId, amount, description });
beforeEach(() => {
  vi.resetAllMocks();
  db.card.findMany.mockResolvedValue([card, { ...card, id: 2, bankName: '华夏', holderName: '测试 甲' },
    { ...card, id: 3, rewardProfile: { product: '华夏 UP 白金卡' } }, { ...card, id: 4, holderName: '测试乙' }, ccb]);
  db.appSetting.findMany.mockResolvedValue([]);
  db.billTransaction.findMany.mockResolvedValue([]);
});

it('支付渠道按前缀识别，商家不重复计算，排除华彩生活两个商城', () => {
  expect(['财付通-美团', '支付宝（京东）', '退款-快捷支付：微信支付', '美团支付-商家', '京东快捷', '抖音支付',
    '唯品-商家', '拼多多支付', '携程支付', '华彩生活APP-商家', '苏宁易购-商家', '银联云闪付', '超市-微信',
    '华彩生活-掌上商城', '华彩生活APP-积分商城'].map(pointChannel)).toEqual([
    '微信', '支付宝', '微信', '美团', '京东', '抖音', '唯品会', '拼多多', '携程', '华彩生活', '苏宁易购', '云闪付',
    undefined, undefined, undefined,
  ]);
});

it('华夏同持卡人合计，逐笔取整扣回退款，UP、他人、还款和其他渠道不叠加', async () => {
  db.billTransaction.findMany.mockResolvedValue([tx(1, 10000.9), tx(2, 8100.9), tx(2, -100.8, '退款-财付通'),
    tx(2, 5000, '微信支付-还款'), tx(2, 300, '支付宝-京东'), tx(3, 10000), tx(4, 10000)]);
  const groups = await loadChannelPoints('2026-12', now);
  expect(groups).toHaveLength(3);
  expect(groups[0].channels).toHaveLength(10);
  expect(groups[0].channels).toMatchObject(expect.arrayContaining([
    expect.objectContaining({ channel: '微信', earned: 18000, remaining: 2000, amount: 18001, gap: 2000, stage: 'near' }),
    expect.objectContaining({ channel: '支付宝', earned: 300, stage: 'open' }),
    expect.objectContaining({ channel: '美团', earned: null, stage: null }),
  ]));
  expect(JSON.stringify(groups)).not.toContain('测试甲');
  expect(db.billTransaction.findMany.mock.calls[0][0].where).toMatchObject({ cardId: { in: [1, 2, 4, 5] }, currency: 'CNY',
    transactionDate: { gte: fromYmd('2026-12-01'), lt: fromYmd('2026-12-15') } });
  expect(await collectPointReminders(now)).toMatchObject([{ channelType: 'bark', type: expect.stringMatching(/_微信_near$/),
    fireDate: fromYmd('2026-12-01'), body: expect.stringContaining('2000 分') }]);
});

it('建行微信每笔四舍五入，达到上限只发封顶，跨月归零，未知消费不发', async () => {
  db.billTransaction.findMany.mockResolvedValue([tx(5, 9999.5), tx(5, 800, '支付宝'), tx(1, 30000, '其他消费')]);
  expect(await collectPointReminders(now)).toMatchObject([{ type: expect.stringMatching(/_微信_full$/),
    title: expect.stringContaining('建设银行'), body: expect.stringContaining('10000 / 10000') }]);
  db.billTransaction.findMany.mockResolvedValue([]);
  expect(await collectPointReminders(fromYmd('2027-01-01'))).toEqual([]);
  expect(db.billTransaction.findMany.mock.calls[1][0].where.transactionDate).toEqual({
    gte: fromYmd('2027-01-01'), lt: fromYmd('2027-01-02'),
  });
});

it('自定义倍率和开关同组生效，未填持卡人的卡分开，可添加其他银行与删除自定义上限', async () => {
  db.card.findMany.mockResolvedValue([card, { ...card, id: 2 }, { ...ccb, holderName: null }, { ...ccb, holderName: null, id: 6 },
    { ...card, bankName: '中信银行', id: 7 }]);
  const rule = { limit: 60, rate: 1.5, notify: false, warnAt: 80 };
  await savePointRule({ cardId: 2, channel: '微信', rule });
  await savePointRule({ cardId: 7, channel: '云闪付', rule: { ...rule, notify: true } });
  const saved = db.appSetting.upsert.mock.calls.map(([args]) => args.create);
  db.appSetting.findMany.mockResolvedValue(saved);
  db.billTransaction.findMany.mockResolvedValue([tx(1, 40), tx(5, 6000), tx(6, 6000), tx(7, 35, '云闪付')]);
  const groups = await loadChannelPoints('2026-12', now);
  expect(groups).toHaveLength(4);
  expect(groups[0].channels[0]).toMatchObject({ ...rule, stage: 'full', earned: 60, custom: true });
  expect(groups[3].channels[0]).toMatchObject({ channel: '云闪付', earned: 52, remaining: 8, stage: 'near' });
  expect(await collectPointReminders(now)).toMatchObject([{ type: expect.stringMatching(/_云闪付_near$/) }]);
  await savePointRule({ cardId: 1, channel: '微信', rule: null });
  expect(db.appSetting.deleteMany).toHaveBeenCalledWith({ where: { key: saved[0].key } });
  expect(pointRuleInput.safeParse({ cardId: 1, channel: '微信', rule: { ...rule, limit: 0 } }).success).toBe(false);
  await expect(savePointRule({ cardId: 99, channel: '微信', rule })).rejects.toThrow('在用卡片');
});

it('新增同持卡人卡片沿用已保存的渠道规则，跨卡封顶提醒切换银行', async () => {
  db.card.findMany.mockResolvedValue([card]);
  const rule = { limit: 500, rate: 1, notify: true, warnAt: 80 };
  await savePointRule({ cardId: 1, channel: '微信', rule });
  db.appSetting.findMany.mockResolvedValue([db.appSetting.upsert.mock.calls[0][0].create]);
  db.card.findMany.mockResolvedValue([card, { ...card, id: 8, displayLast4: '0008' }]);
  db.billTransaction.findMany.mockResolvedValue([tx(1, 300), tx(8, 200)]);
  expect(await collectPointReminders(now)).toMatchObject([{
    type: expect.stringMatching(/_微信_full$/), body: expect.stringContaining('同组换卡不重置上限'),
  }]);
});
