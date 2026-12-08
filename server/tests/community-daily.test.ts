import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RewardOfferInput } from '../src/modules/offers/rules';

const db = vi.hoisted(() => ({
  rewardSource: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
  rewardOffer: { findUnique: vi.fn(), count: vi.fn() },
  $transaction: vi.fn(),
}));
const save = vi.hoisted(() => vi.fn());
const held = vi.hoisted(() => vi.fn());
const apifySource = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/prisma', () => ({ prisma: db }));
vi.mock('../src/parsers/pipeline', () => ({ withTransactionRetry: (fn: () => unknown) => fn() }));
vi.mock('../src/modules/offers/apify-xiaohongshu', () => ({ hasApifySource: apifySource }));
vi.mock('../src/modules/offers/service', () => ({
  knownOfferMerchants: vi.fn(async () => []), rewardCards: held, saveOfferInTransaction: save,
}));

import { communityDailyStatus, configureCommunityDaily, refreshCommunityDaily } from '../src/modules/offers/community-daily';

const board = 'https://www.smzdm.com/zy/category/av6ko9y/';
const offers = 'https://www.smzdm.com/zy/specialty/app6lu22o/';
const feed = 'https://post.smzdm.com/feed';
const chinaNow = new Date('2026-12-04T08:00:00+08:00');
const xhs = 'https://www.xiaohongshu.com/explore/00112233445566778899aabb';
const cards = [
  { id: 9, bankName: '中信银行', displayLast4: '4444', nickname: '悦卡', profile: {} },
  { id: 4, bankName: '兴业银行', displayLast4: '8888', nickname: '悠逸', profile: { product: '悠逸商旅白金信用卡' } },
];
const boardPage = `<a class="haowen-item" title="各银行信用卡优惠" href="https://post.smzdm.com/p/topic2026/">
  <div class="haowen-content">1、中信银行信用卡可在示例茶社消费满40元减10元，2026年12月1日至2026年12月31日。2、浦发银行信用卡在奈雪消费满40元减8元。3、中信银行信用卡在瑞幸消费满20元减5元，2026年11月1日至2026年11月30日。</div>
</a>
<a class="haowen-item" title="兴业悠逸商旅白金信用卡权益" href="https://post.smzdm.com/p/travel2026/">
  <div class="haowen-content">兴业银行悠逸商旅白金信用卡持卡人每年可享2次机场贵宾厅服务。</div>
</a>`;
const feedPage = `<rss version="2.0"><channel><title>原创频道</title>
  <item><title>中信银行信用卡星巴克活动</title><link>https://post.smzdm.com/p/rss2026/</link>
    <description>中信银行信用卡在星巴克消费满50元减10元。</description></item>
  <item><title>示例水杯</title><link>https://post.smzdm.com/p/other2026/</link><description>日常好物</description></item>
</channel></rss>`;

let state: { enabled: boolean; lastAttempt?: Date; lastSuccess?: Date; error?: string | null } | undefined;
const stored = new Map<string, RewardOfferInput>();
beforeEach(() => {
  vi.clearAllMocks();
  state = undefined;
  stored.clear();
  held.mockResolvedValue(cards);
  apifySource.mockResolvedValue(false);
  db.$transaction.mockImplementation((callback) => callback(db));
  db.rewardSource.findUnique.mockImplementation(async () => state);
  db.rewardSource.upsert.mockImplementation(async ({ create, update }) => {
    state = state ? { ...state, ...update } : create;
  });
  db.rewardSource.update.mockImplementation(async ({ data }) => { state = { ...state!, ...data }; });
  db.rewardOffer.findUnique.mockImplementation(async ({ where }) => stored.has(where.sourceKey) ? { id: 1 } : null);
  db.rewardOffer.count.mockImplementation(async () => stored.size);
  save.mockImplementation(async (_tx, rule, _review, _id, source) => stored.set(source.sourceKey, rule));
});
afterEach(() => vi.unstubAllGlobals());

it('首次每日任务免密钥读取公开频道，筛选持卡优惠和权益，重复运行跳过已有草稿', async () => {
  const network = vi.fn(async (onlyUrl: string | URL) => {
    const url = String(onlyUrl);
    if (url === board || url === offers) return new Response(boardPage);
    if (url === feed) return new Response(feedPage);
    return new Response('<title>信用卡权益优惠 - 小红书搜索</title>');
  });
  vi.stubGlobal('fetch', network);
  expect(await communityDailyStatus()).toMatchObject({ enabled: true, drafts: 0 });
  expect(await refreshCommunityDaily(false, chinaNow)).toEqual({
    updated: 3, duplicates: 0, warning: '小红书免登录搜索暂未返回可读取的笔记。',
  });
  expect([...stored.values()]).toMatchObject([
    { kind: 'activity', cardIds: [9], merchants: ['示例茶社'], discount: { type: 'fixed', amount: 10 }, endsOn: '2026-12-31' },
    { kind: 'benefit', cardIds: [4], merchants: ['机场贵宾厅'] },
    { kind: 'activity', cardIds: [9], merchants: ['星巴克'] },
  ]);
  expect(save.mock.calls.every(([, , review]) => review === 'draft')).toBe(true);
  const requested = network.mock.calls.map(([url]) => String(url));
  expect(requested.some((url) => /4444|8888|中信|兴业|tavily/.test(decodeURIComponent(url)))).toBe(false);
  await refreshCommunityDaily(false, chinaNow);
  expect(network).toHaveBeenCalledTimes(requested.length);
  expect(await refreshCommunityDaily(true, chinaNow)).toMatchObject({ updated: 0, duplicates: 3 });
  expect(await communityDailyStatus()).toMatchObject({ drafts: 3, lastAttempt: chinaNow });
});

it('小红书公开列表有可读笔记时收录，关闭后自动同步暂停而手动同步仍可用', async () => {
  vi.stubGlobal('fetch', vi.fn(async (onlyUrl: string | URL) => {
    const url = String(onlyUrl);
    if (url === board || url === offers) return new Response(boardPage);
    if (url === feed) return new Response(feedPage);
    if (url === xhs) return new Response('<meta property="og:description" content="中信银行信用卡持卡人在海底捞消费满200元减50元。">');
    return new Response(`<a href="${xhs}">海底捞信用卡优惠</a>`);
  }));
  await configureCommunityDaily(false);
  expect(await refreshCommunityDaily(false, chinaNow)).toEqual({ updated: 0, duplicates: 0, warning: null });
  expect(fetch).not.toHaveBeenCalled();
  expect(await refreshCommunityDaily(true, chinaNow)).toMatchObject({ updated: 4, warning: null });
  expect([...stored.values()].find((rule) => rule.sourceUrl === xhs)).toMatchObject({ cardIds: [9], merchants: ['海底捞'] });
  expect(await communityDailyStatus()).toMatchObject({ enabled: false, drafts: 4 });
});

it('由 Apify 管理的小红书暂停后，公开社区同步仅拉取什么值得买', async () => {
  apifySource.mockResolvedValue(true);
  const request = vi.fn(async (address: string | URL) => new Response(String(address) === feed ? feedPage : boardPage));
  vi.stubGlobal('fetch', request);
  expect(await refreshCommunityDaily(true, chinaNow)).toMatchObject({ updated: 3, warning: null });
  expect(request.mock.calls.every(([address]) => new URL(address).hostname.endsWith('.smzdm.com'))).toBe(true);
});
