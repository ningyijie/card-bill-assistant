import { expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';
const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  card: { findMany: vi.fn() },
  billTransaction: { findMany: vi.fn() },
  appSetting: { findMany: vi.fn() },
}));
vi.mock('../src/lib/prisma', () => ({ prisma: db }));
import {
  personal,
  extra,
  yue,
  upGroup,
  customReward,
  quotaPeriod,
  quota,
} from '../src/modules/offers/portfolio-engine';
import { services, emptyBook, parameters, readBooks } from '../src/modules/offers/portfolio-store';
import { portfolio, portfolioReminders } from '../src/modules/offers/portfolio';
const day = '2026-12-29';
const tx = (amount: number, id = 1, channel = '微信') => ({ id, day, cents: amount * 100, channel });
it('悦卡按段奖励，生日月、新户及上限后的基础积分分开', () => {
  const p = personal.parse({ birthday: 5, assets: 'high', limit: 30000 });
  expect(yue([tx(25000)], p, '2026-12')).toMatchObject({ total: 170000, earned: 145000, gap: 7858 });
  expect(yue([tx(25000)], p, '2026-05')?.total).toBe(200000);
  expect(yue([tx(35000)], p, '2026-12')).toMatchObject({ total: 235000, earned: 200000, rate: 1, gap: 0 });
  expect(yue([tx(10000)], { ...p, approved: '2026-10-10', assets: 'low', limit: 500 }, '2026-12')?.earned).toBe(4000);
  expect(yue([], personal.parse({}), '2026-12')).toBeNull();
});
it('多卡累积，扣除退款，非指定渠道只计笔数', () => {
  expect(
    upGroup(
      [
        { id: 1, white: true },
        { id: 2, white: false },
      ],
      [tx(11000), tx(-1000), tx(4000, 2), tx(1000, 2, '其他')],
    ),
  ).toMatchObject({ count: 3, amount: 14000, earned: 120 });
  const r = extra.parse({
    name: '返现',
    unit: '元',
    rate: 0.01,
    cap: 100,
    channels: ['微信'],
    count: 2,
    starts: day,
    tiers: [{ from: 1000, rate: 0.02 }],
  });
  expect(customReward([tx(1200), tx(-500), tx(500, 1, '支付宝')], r).earned).toBe(0);
  expect(customReward([tx(1200), tx(-500), tx(500)], r).earned).toBe(14);
});
it('权益共享、周期边界和分段存储', () => {
  const book = emptyBook();
  book.events.lounge = { test: { people: 2, units: 4, label: '机场', date: day, reserved: true } };
  expect(services(book, 'hxb-safari', day)[0].remaining).toBe(8);
  expect(
    quotaPeriod(
      quota.parse({
        name: 'x',
        limit: 1,
        choices: [{ label: 'x', cost: 1 }],
        start: '2024-02-29',
        cycle: 'anniversary',
      }),
      day,
    ),
  ).toEqual({ start: '2026-02-28', end: '2027-02-27' });
  const key = 'nas.wallet.v1.1.personal.2026-12:';
  const b = readBooks([
    { key: key + 1, value: 'true}' },
    { key: key + 0, value: '{"installment":' },
  ]).get(1)!;
  expect(parameters(b, '2026-12').installment).toBe(true);
  expect(parameters(b, '2027-01').installment).toBe(false);
});
it('旧卡无需编辑，新卡自动识别，按持卡人隔离，提醒键稳定', async () => {
  const now = fromYmd(day);
  const card = {
    id: 1,
    holderName: '测试甲',
    bankName: '浙商银行',
    displayLast4: '1234',
    nickname: '文旅卡',
    rewardProfile: {},
  };
  db.card.findMany.mockResolvedValue([
    card,
    { ...card, id: 2, nickname: '红利卡' },
    { ...card, id: 3, holderName: '测试乙' },
    { ...card, id: 4, bankName: '华夏银行', nickname: '美运Safari' },
  ]);
  db.billTransaction.findMany.mockResolvedValue(
    [1, 2].map((cardId) => ({ cardId, amount: 5000, description: '财付通-商户', transactionDate: now })),
  );
  db.appSetting.findMany.mockResolvedValue([]);
  const p = await portfolio('2026-12', 0, '', now);
  expect(p.cards[3].services.length).toBe(6);
  expect(p.lines).toMatchObject([
    { ids: [1, 2], earned: 100 },
    { ids: [3], unknown: true },
  ]);
  expect(JSON.stringify(p)).not.toContain('测试甲');
  expect(await portfolioReminders(now)).toEqual(await portfolioReminders(now));
  expect(await portfolioReminders(now)).toHaveLength(7);
});

it('持卡价值跨年看近九十天笔数，年度净消费只含今年，排除还款', async () => {
  const now = fromYmd('2027-01-02');
  db.card.findMany.mockResolvedValue([{ id:1, holderName:'测试', bankName:'示例银行',
    displayLast4:'9999', nickname:'生活', rewardProfile:{} }]);
  db.appSetting.findMany.mockResolvedValue([]);
  const item = {cardId:1, amount:10, description:'财付通-测试', transactionDate:now};
  db.billTransaction.findMany.mockResolvedValue([item, {...item,transactionDate:fromYmd('2026-12-31')},
    {...item,amount:-2.35}, {...item,description:'自动还款',amount:-100}]);
  const report = await portfolio('2027-01',0,'',now,undefined,true);
  expect(report.cards[0]).toMatchObject({purchases90:2, spendYtd:765});
  expect((await portfolio('2027-01',0,'',now)).cards[0]).not.toHaveProperty('purchases90');
});

import { updateBook } from '../src/modules/offers/portfolio-store';
import { rewardClauses } from '../src/modules/offers/official-card-terms';
it('未预设的卡片同样抽取官网奖励上限与例外，避免重复', () => {
  const rule = '每月积分上限为20000分';
  expect(rewardClauses([rule, rule, '网页导航', '不享受积分累积的交易'])).toEqual([rule, '不享受积分累积的交易']);
});
it('重复预约只扣一次，不能超额，撤销后恢复', async () => {
  let rows: { key: string; value: string }[] = [];
  db.$transaction.mockImplementation((fn) =>
    fn({
      card: { findFirst: async () => ({ bankName: '华夏银行', nickname: 'Safari' }) },
      appSetting: {
        findMany: async () => rows,
        deleteMany: async ({ where }: { where: { key: { startsWith: string } } }) => {
          rows = rows.filter((r) => !r.key.startsWith(where.key.startsWith));
        },
        createMany: async ({ data }: { data: typeof rows }) => {
          rows.push(...data);
        },
      },
    }),
  );
  const op = {
    action: 'use',
    key: 'lounge',
    choice: 0,
    token: 'f005d06d-1234-4a22-94ae-b51021201111',
    date: day,
    people: 4,
    reserved: true,
  };
  await updateBook(1, op);
  await updateBook(1, op);
  expect(services(readBooks(rows).get(1)!, 'hxb-safari', day)[0].remaining).toBe(4);
  await expect(updateBook(1, { ...op, token: 'f005d06d-1234-4a22-94ae-b51021201112' })).rejects.toThrow('可用权益不足');
  await updateBook(1, { ...op, action: 'undo' });
  expect(rows).toHaveLength(0);
});
