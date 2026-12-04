import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const setting = vi.hoisted(() => ({ findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() }));
const held = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/prisma', () => ({ prisma: { appSetting: setting } }));
vi.mock('../src/modules/offers/service', () => ({ rewardCards: held }));

import { communitySearchStatus, searchCommunityOffers, setCommunitySearchToken } from '../src/modules/offers/community-offers';

const board = 'https://www.smzdm.com/zy/category/av6ko9y/';
const tavily = 'https://api.tavily.com/search';
const relatedArticle = 'https://post.smzdm.com/p/test1234/';
const xhsNote = 'https://www.xiaohongshu.com/explore/00112233445566778899aabb';
const page = `<a class="haowen-item" href="${relatedArticle}?track=one" title="海底捞信用卡优惠">
  <div class="haowen-content">中信银行信用卡持卡人在海底捞消费满200元减20元。</div>
</a>
<a class="side-haojia-max" href="${relatedArticle}?track=two" title="海底捞信用卡优惠"></a>
<a class="haowen-item" href="https://evil.example/p/test5678/" title="海底捞信用卡优惠"></a>`;

beforeEach(() => {
  vi.clearAllMocks();
  setting.findUnique.mockResolvedValue(null);
  held.mockResolvedValue([{ bankName: '中信银行', id: 3, nickname: '悦卡', profile: {}, displayLast4: '1234' }]);
});
afterEach(() => vi.unstubAllGlobals());

it('没有联网搜索密钥时使用什么值得买公开信用卡频道，并生成两站的站内搜索链接', async () => {
  const network = vi.fn(async (url: string) => {
    expect(url).toBe(board);
    return new Response(page);
  });
  vi.stubGlobal('fetch', network);
  const results = await searchCommunityOffers('海底捞');
  expect(results.configured).toBe(false);
  expect(results.leads).toMatchObject([{
    platform: 'smzdm', url: relatedArticle, draft: {
      bankName: '中信银行', cardIds: [3], threshold: 200, discount: { type: 'fixed', amount: 20 }, needsEligibility: true,
    },
  }]);
  expect(results.links.map(({ url }) => new URL(url).hostname)).toEqual(['www.xiaohongshu.com', 'search.smzdm.com']);
  expect(results.links.every(({ url }) => decodeURIComponent(url).includes('海底捞'))).toBe(true);
  expect(network).toHaveBeenCalledTimes(1);
});

it('搜索平台公开索引时只发送查询词，丢弃其他域名、无关内容与重复笔记', async () => {
  const token = 'tvly-test-token';
  await setCommunitySearchToken({ token });
  const saved = setting.upsert.mock.calls[0][0].create;
  expect(saved.value).not.toContain(token);
  setting.findUnique.mockResolvedValue(saved);
  expect(await communitySearchStatus()).toEqual({ configured: true });
  const network = vi.fn(async (url: string, request?: RequestInit) => {
    if (url === board) return new Response(page);
    expect(url).toBe(tavily);
    expect(request?.redirect).toBe('error');
    const body = JSON.parse(String(request?.body));
    expect(body.query).toBe('海底捞 信用卡 优惠');
    expect(JSON.stringify(body)).not.toContain('悦卡');
    if (body.include_domains[0] === 'smzdm.com') return Response.json({ results: [
      { url: relatedArticle, title: '海底捞信用卡重复活动' },
      { url: 'https://post.smzdm.com/p/notfood/', title: '其他商户信用卡优惠' },
    ] });
    return Response.json({ results: [
      { url: xhsNote + '?utm_medium=tracking', title: '海底捞信用卡优惠攻略' },
      { url: xhsNote.replace('/explore/', '/discovery/item/'), title: '同一篇海底捞信用卡笔记' },
      { url: xhsNote.replace('xiaohongshu.com', 'xiaohongshu.com.evil.example'), title: '海底捞信用卡优惠' },
    ] });
  });
  vi.stubGlobal('fetch', network);
  const result = await searchCommunityOffers('海底捞');
  expect(result.configured).toBe(true);
  expect(result.leads.map(({ url }) => url)).toEqual([relatedArticle, xhsNote]);
  expect(network.mock.calls.filter(([url]) => url === tavily)).toHaveLength(2);
  // 同一关键词短时间内复用公开索引，避免重复消耗额度。
  await searchCommunityOffers('海底捞');
  expect(network.mock.calls.filter(([url]) => url === tavily)).toHaveLength(2);
});

it('联网搜索一站失败时保留另一站结果以及两站的搜索入口', async () => {
  await setCommunitySearchToken({ token: 'tvly-test-token' });
  setting.findUnique.mockResolvedValue(setting.upsert.mock.calls[0][0].create);
  vi.stubGlobal('fetch', vi.fn(async (url: string, request?: RequestInit) => {
    if (url === board) return new Response(page);
    const { include_domains: domains } = JSON.parse(String(request?.body));
    if (domains[0] === 'smzdm.com') return Response.json({ results: [] });
    return new Response('', { status: 429 });
  }));
  const result = await searchCommunityOffers('海底捞');
  expect(result.unavailable).toEqual(['小红书']);
  expect(result.leads.map(({ url }) => url)).toEqual([relatedArticle]);
  expect(result.links).toHaveLength(2);
  await setCommunitySearchToken({ token: null });
  expect(setting.deleteMany).toHaveBeenCalledWith({ where: { key: 'offerCommunitySearchToken' } });
});
