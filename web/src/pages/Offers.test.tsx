import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App, ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import Offers from './Offers';
import { CommunityOfferSettings } from './offers/CommunityOffers';
import type { CatalogOffer, OfferRule, OfferSearchResult } from './offers/types';
import { ResponsiveProvider } from '../responsive';

afterEach(() => vi.restoreAllMocks());

function renderOffers() {
  render(<MemoryRouter><ResponsiveProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <App><Offers /></App>
  </ConfigProvider></ResponsiveProvider></MemoryRouter>);
}

it('手机和桌面共用的查询页面仅凭商户问句显示门槛、卡片及领用路径', async () => {
  vi.spyOn(api, 'get').mockImplementation(async (url) => url.endsWith('/sources') ? [] : {
    cards: [], offers: [], ollamaEnabled: false,
  });
  const response: OfferSearchResult = {
    query: { merchant: '海底捞', date: '2026-11-22' }, tiers: [{ amount: 200, offerId: 1, cardId: 1 }],
    combinations: [], prefersCombination: false,
    results: [{
      offerId: 1, title: '测试满减', verifiedAt: null, status: 'ready', state: null,
      card: { id: 1, bankName: '中信银行', nickname: '悦卡', displayLast4: '1234' },
      neededActions: [], needsCheck: [],
      rule: {
        title: '测试满减', kind: 'activity', threshold: 200, discount: { type: 'fixed', amount: 20 },
        entry: '银行 App → 美食优惠', cardIds: [1], channels: ['wechat'], merchants: ['海底捞'],
        cities: [], stores: [], weekdays: [], stackWith: [],
        requiresClaim: false, requiresRegistration: false, needsEligibility: false, limited: false,
      },
      quote: { pay: null, saving: null, randomMax: null, cashback: null, pointCost: null, comparableCost: null },
    }],
  };
  const ask = vi.spyOn(api, 'post').mockResolvedValue(response);
  renderOffers();
  fireEvent.change(screen.getByLabelText('你想买什么或去哪儿消费'), { target: { value: '今晚吃海底捞' } });
  fireEvent.click(screen.getByRole('button', { name: '查询划算方案' }));
  await waitFor(() => expect(ask).toHaveBeenCalledWith('/api/offers/ask', { question: '今晚吃海底捞' }));
  expect(await screen.findByText('银行 App → 美食优惠')).toBeTruthy();
  expect(screen.getByText(/满.*测试满减.*悦卡/)).toBeTruthy();
  expect(screen.getByText('首选')).toBeTruthy();
});

it('有收录但预算不足时提示筛选条件，并可从查询结果打开来源', async () => {
  const sources = [{ key: 'citic-365', name: '中信活动源', enabled: true, lastSuccess: null, error: null, url: 'https://example.org' }];
  vi.spyOn(api, 'get').mockImplementation(async (url) => url.endsWith('/sources') ? sources : {
    cards: [], offers: [], ollamaEnabled: false,
  });
  vi.spyOn(api, 'post').mockResolvedValue({
    query: { merchant: '海底捞', date: '2026-11-22', budget: 199 },
    tiers: [], combinations: [], results: [], prefersCombination: false, emptyReason: 'filters',
  });
  renderOffers();
  fireEvent.change(screen.getByLabelText('你想买什么或去哪儿消费'), { target: { value: '今晚吃海底捞，预算199元' } });
  fireEvent.click(screen.getByRole('button', { name: '查询划算方案' }));
  expect(await screen.findByText('当前预算、地点、时间或支付方式与已收录的活动条件不符。')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '查看活动来源' }));
  expect(await screen.findByText('中信活动源')).toBeTruthy();
});

it('查询时显示小红书和什么值得买，并可保存带原文地址的活动草稿', async () => {
  const xhs = 'https://www.xiaohongshu.com/explore/00112233445566778899aabb';
  const smzdm = 'https://post.smzdm.com/p/abcd0000/';
  const request = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url.startsWith('/api/offers/community?')) return {
      configured: true, unavailable: [],
      links: [
        { platform: 'xiaohongshu', name: '小红书', url: 'https://www.xiaohongshu.com/search_result/?keyword=offer' },
        { platform: 'smzdm', name: '什么值得买', url: 'https://search.smzdm.com/?s=offer' },
      ],
      leads: [
        { platform: 'xiaohongshu', url: xhs, title: '小红书的奈雪优惠' },
        { platform: 'smzdm', url: smzdm, title: '什么值得买的奈雪优惠', excerpt: '中信银行信用卡奈雪满40元减5元。' },
      ],
    };
    return { cards: [], offers: [], ollamaEnabled: false };
  });
  const submit = vi.spyOn(api, 'post').mockImplementation(async (url) => url.endsWith('/ask') ? {
    query: { merchant: '奈雪', date: '2026-12-04' }, results: [], tiers: [], combinations: [], prefersCombination: false,
  } : {});
  renderOffers();
  fireEvent.change(screen.getByLabelText('你想买什么或去哪儿消费'), { target: { value: '想喝奈雪' } });
  fireEvent.click(screen.getByRole('button', { name: '查询划算方案' }));
  expect(await screen.findByRole('link', { name: '去小红书搜索' })).toBeTruthy();
  expect(screen.getByRole('link', { name: '去什么值得买搜索' })).toBeTruthy();
  expect(request).toHaveBeenCalledWith('/api/offers/community?merchant=' + encodeURIComponent('奈雪'));
  fireEvent.click(screen.getAllByRole('button', { name: '录入活动草稿' })[1]);
  expect(await screen.findByDisplayValue(smzdm)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith('/api/offers', expect.objectContaining({
    review: 'draft', rule: expect.objectContaining({ merchants: ['奈雪'], sourceUrl: smzdm, needsEligibility: true }),
  })));
});

it('公开社区来源可立即同步并展示同步数量和小红书可用性', async () => {
  const read = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/community/daily')) return { enabled: true, drafts: 4, lastAttempt: null, lastSuccess: null, error: null };
    if (url.endsWith('/community/settings')) return { configured: false };
    if (url.endsWith('/sources')) return [];
    return { cards: [], offers: [], ollamaEnabled: false };
  });
  const sync = vi.spyOn(api, 'post').mockResolvedValue({
    updated: 2, duplicates: 1, warning: '小红书免登录搜索暂未返回可读取的笔记。',
  });
  renderOffers();
  fireEvent.click(screen.getByRole('tab', { name: '活动来源' }));
  fireEvent.click(screen.getByRole('button', { name: '小红书和什么值得买' }));
  expect(await screen.findByText(/社区草稿 4 条/)).toBeTruthy();
  expect(screen.getByRole('switch', { name: '每日自动同步社区优惠' }).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: '立即同步公开来源' }));
  await waitFor(() => expect(sync).toHaveBeenCalledWith('/api/offers/community/daily/refresh'));
  expect(await screen.findByText(/新增 2 条草稿，跳过 1 条重复/)).toBeTruthy();
  expect(read).toHaveBeenCalledWith('/api/offers/community/daily');
});

it('Apify 可暂停或调整同步设置，手动同步后显示下次时间', async () => {
  const path = '/api/offers/community/apify';
  let configured = false;
  let synced = false;
  let schedule = { enabled: true, intervalDays: 3, maxNotes: 10 };
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === path) return { configured, schedule, canRun: configured && schedule.enabled && !synced, drafts: synced ? 3 : 0,
      nextEligibleAt: synced ? '2026-12-15T00:00:00.000Z' : null };
    if (url.endsWith('/sources')) return [];
    return { cards: [], offers: [], ollamaEnabled: false };
  });
  const save = vi.spyOn(api, 'put').mockImplementation(async (url, payload) => {
    if (url.endsWith('/schedule')) schedule = payload as typeof schedule;
    else configured = true;
    return { ok: true };
  });
  const sync = vi.spyOn(api, 'post').mockImplementation(async () => {
    synced = true;
    return { notes: 5, images: 2, updated: 3, duplicates: 1, warning: null };
  });
  render(<ConfigProvider theme={{ token: { motion: false } }}>
    <App><CommunityOfferSettings onImported={() => {}} showOffers={() => {}} /></App>
  </ConfigProvider>);
  fireEvent.click(screen.getByText('小红书同步（Apify）'));
  fireEvent.change(screen.getByLabelText('Apify API Token'), { target: { value: 'apify_api_test_only_key_fake' } });
  fireEvent.click(screen.getByRole('button', { name: '保存 Apify 密钥' }));
  const button = await screen.findByRole('button', { name: '立即同步小红书' });
  expect(save).toHaveBeenCalledWith(path, { token: 'apify_api_test_only_key_fake' });
  fireEvent.click(screen.getByRole('switch', { name: '启用小红书同步' }));
  expect(await screen.findByText('同步已暂停')).toBeTruthy();
  expect(button.hasAttribute('disabled')).toBe(true);
  expect(save).toHaveBeenCalledWith(path + '/schedule', { enabled: false, intervalDays: 3, maxNotes: 10 });
  fireEvent.click(screen.getByRole('switch', { name: '启用小红书同步' }));
  expect(await screen.findByText('同步已启用')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('同步间隔（天）'), { target: { value: '7' } });
  fireEvent.change(screen.getByLabelText('单次最多笔记数'), { target: { value: '5' } });
  fireEvent.click(screen.getByRole('button', { name: '保存同步设置' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(path + '/schedule', { enabled: true, intervalDays: 7, maxNotes: 5 }));
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  fireEvent.click(button);
  expect(await screen.findByText(/小红书草稿 3 条.*最早可手动同步/)).toBeTruthy();
  expect(sync).toHaveBeenCalledExactlyOnceWith(path + '/refresh');
  expect(button.hasAttribute('disabled')).toBe(true);
});

it('保存公众号 RSS，遇到微信验证页后保留文章链接并允许粘贴正文', async () => {
  const address = 'http://192.168.1.3:8001/feed/MP_WXS_123456.rss';
  const article = 'https://mp.weixin.qq.com/s/offer_test';
  const feed = { url: '', enabled: false, error: null, lastSuccess: null, lastAttempt: null };
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/werss')) return feed;
    return url.endsWith('/sources') ? [] : { cards: [], offers: [], ollamaEnabled: false };
  });
  const save = vi.spyOn(api, 'put').mockImplementation(async () => {
    Object.assign(feed, { url: address, enabled: true });
    return { ok: true };
  });
  const importArticle = vi.spyOn(api, 'post').mockResolvedValueOnce({ updated: 0, needsContent: true })
    .mockResolvedValueOnce({ updated: 1, needsContent: false });
  renderOffers();
  fireEvent.click(screen.getByRole('tab', { name: '活动来源' }));
  fireEvent.click(screen.getByRole('button', { name: '外部 WeRSS（可选）' }));
  const rssInput = await screen.findByRole('textbox', { name: '公众号 RSS 地址' }) as HTMLInputElement;
  await waitFor(() => expect(rssInput.disabled).toBe(false));
  fireEvent.change(rssInput, { target: { value: address } });
  fireEvent.click(screen.getByRole('button', { name: '保存订阅' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith('/api/offers/werss', { url: address, enabled: true }));
  fireEvent.click(screen.getByRole('button', { name: '导入公众号文章' }));
  const dialog = within(await screen.findByRole('dialog'));
  const linkInput = dialog.getByLabelText('微信文章链接') as HTMLInputElement;
  fireEvent.change(linkInput, { target: { value: article } });
  fireEvent.click(dialog.getByRole('button', { name: '读取文章' }));
  const articleBody = await dialog.findByLabelText('文章正文');
  expect(linkInput.value).toBe(article);
  fireEvent.change(articleBody, { target: { value: '海底捞满 200 元减 50 元' } });
  fireEvent.click(dialog.getByRole('button', { name: '生成活动草稿' }));
  await waitFor(() => expect(importArticle).toHaveBeenLastCalledWith('/api/offers/wechat-article',
    expect.objectContaining({ url: article, text: '海底捞满 200 元减 50 元' })));
}, 30_000);

it('微信读书可从文章长链接添加第二个号，并单独同步和查看记录', async () => {
  const name = '第二个号';
  const bookId = 'MP_WXS_3209006873';
  const collection = {
    accounts: [{ accountId: 'MP_WXS_3209006872', name: '卡羊腿', enabled: true, syncHours: 24 }],
    authorized: true,
  };
  const read = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/weread-collection')) return collection;
    if (url.includes('/wechat-sync-runs')) return { runs: [], nextBefore: null };
    return url.endsWith('/sources') ? [] : { cards: [], offers: [], ollamaEnabled: false };
  });
  const save = vi.spyOn(api, 'put').mockImplementation(async () => {
    collection.accounts.push({ accountId: bookId, name, enabled: true, syncHours: 24 });
    return { ok: true };
  });
  const sync = vi.spyOn(api, 'post').mockResolvedValue({ discovered: 1, updated: 1, missing: 0 });
  renderOffers();
  fireEvent.click(screen.getByRole('tab', { name: '活动来源' }));
  await screen.findByText('卡羊腿');
  fireEvent.click(screen.getByRole('button', { name: '添加公众号' }));
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('公众号名称'), { target: { value: name } });
  fireEvent.change(dialog.getByLabelText('微信读书编号或公众号文章长链接'), {
    target: { value: 'https://mp.weixin.qq.com/s?' + new URLSearchParams({ __biz: btoa('3209006873') }) },
  });
  fireEvent.click(dialog.getByRole('button', { name: '添加订阅' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith('/api/offers/weread-collection',
    { bookId, name, enabled: true, syncHours: undefined }));
  expect(screen.getByRole('switch', { name: '卡羊腿 · 微信读书自动同步' })).toBeTruthy();
  const row = (await screen.findByRole('switch', { name: '第二个号 · 微信读书自动同步' })).closest('.offers-subscription') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: '立即同步' }));
  await waitFor(() => expect(sync).toHaveBeenCalledWith('/api/offers/weread-collection/refresh', { accountId: bookId }));
  fireEvent.click(within(row).getByRole('button', { name: '查看记录' }));
  await waitFor(() => expect(read).toHaveBeenCalledWith('/api/offers/wechat-sync-runs?' +
    new URLSearchParams({ source: 'weread', account: name, accountId: bookId })));
  expect(read.mock.calls.some(([url]) => url.includes('/wechat-collection'))).toBe(false);
}, 30_000);

it('微信读书限频时保留手动导入入口', async () => {
  const collection = { accounts: [{ accountId: 'MP_WXS_3209006872', name: '卡羊腿', enabled: true, syncHours: 24 }], authorized: true,
    retryAfter: new Date(Date.now() + 60_000).toISOString() };
  vi.spyOn(api, 'get').mockImplementation(async (url) => url.endsWith('/weread-collection') ? collection
    : url.endsWith('/sources') ? [] : { cards: [], offers: [], ollamaEnabled: false });
  renderOffers();
  fireEvent.click(screen.getByRole('tab', { name: '活动来源' }));
  expect(await screen.findByText(/后可重试/)).toBeTruthy();
  expect((screen.getByRole('button', { name: '立即同步' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: '导入公众号文章' }) as HTMLButtonElement).disabled).toBe(false);
});

it('同步记录显示文章状态，并用原有链接和标题打开补录', async () => {
  const url = 'https://mp.weixin.qq.com/s/missing_content';
  vi.spyOn(api, 'get').mockImplementation(async (path) => path.endsWith('/wechat-sync-runs') ? {
    runs: [{ id: 1, source: 'weread', trigger: 'scheduled', accountName: '卡羊腿', startedAt: '2026-11-26T00:00:00Z',
      report: { status: 'partial', discovered: 1, updated: 0, skipped: 0, missing: 1, message: '1 篇文章缺少可读正文。',
        articles: [{ url, title: '本周活动', state: 'missing', drafts: 0 }] } }], nextBefore: null,
  } : { cards: [], offers: [], ollamaEnabled: false });
  renderOffers();
  fireEvent.click(screen.getByRole('tab', { name: '同步记录' }));
  expect(await screen.findByText('本周活动')).toBeTruthy();
  expect(screen.getByRole('link', { name: '查看原文' }).getAttribute('href')).toBe(url);
  fireEvent.click(screen.getByRole('button', { name: '补录正文' }));
  expect((await screen.findByLabelText('微信文章链接') as HTMLInputElement).value).toBe(url);
  expect((screen.getByLabelText('文章标题（可选）') as HTMLInputElement).value).toBe('本周活动');
  expect(screen.getByLabelText('文章正文')).toBeTruthy();
});

it('我的卡优惠显示已关联卡片的整理结果和领取路径', async () => {
  const rule = { title: '奈雪满40减8', kind: 'activity', cardIds: [1], merchants: ['奈雪'], channels: [],
    threshold: 40, discount: { type: 'fixed', amount: 8 }, sourceText: '公众号未整理的长文', entry: '华彩生活 → 奈雪优惠',
    startsOn: '2026-12-01', endsOn: '2026-12-31', requiresClaim: true };
  vi.spyOn(api, 'get').mockResolvedValue({
    cards: [{ id: 1, bankName: '华夏银行', nickname: 'UP卡', displayLast4: '1234', profile: {} }], ollamaEnabled: true,
    offers: [{ id: 1, rule, review: 'draft', applicableCardIds: [1], records: [] },
      { id: 2, rule: { ...rule, title: '未关联到持有卡', cardIds: [] }, review: 'draft', applicableCardIds: [1], records: [] }],
  });
  renderOffers();
  fireEvent.click(screen.getByRole('tab', { name: '我的卡优惠' }));
  expect(await screen.findByText('奈雪满40减8')).toBeTruthy();
  expect(screen.getByText('华夏银行（1234） · UP卡')).toBeTruthy();
  expect(screen.getByText('华彩生活 → 奈雪优惠')).toBeTruthy();
  expect(screen.getByText(/2026-12-01 至 2026-12-31.*需先领券/)).toBeTruthy();
  expect(screen.queryByText('公众号未整理的长文')).toBeNull();
  expect(screen.queryByText('未关联到持有卡')).toBeNull();
});

it('月度权益显示未达门槛和预计优惠，保存实省后按月更新累计', async () => {
  const card = { id: 12, bankName: '浙商银行', nickname: '文旅卡', displayLast4: '1234', profile: {} };
  const title = '微信和支付宝立减金';
  const rule: OfferRule = { title, kind: 'activity', channels: ['wechat', 'alipay'], cycle: 'month', needsEligibility: true,
    cardIds: [12], merchants: ['消费返现'], cities: [], stores: [], weekdays: [], stackWith: [], limited: false,
    requiresClaim: false, requiresRegistration: false, discount: { type: 'cashback', rate: 1, cap: 100 } };
  const offer: CatalogOffer = { id: 1, rule, review: 'ready', applicableCardIds: [12], records: [], sourceKey: null, verifiedAt: null };
  let amount = 0;
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (!url.includes('/monthly-benefits?')) return { cards: [card], offers: [offer], ollamaEnabled: false };
    return { month: new URLSearchParams(url.split('?')[1]).get('month'), total: amount, rows: [{ offerId: 1, card, title, rule,
      progress: { goal: 10, bank: null, estimate: 8, byCount: true },
      cashback: { spend: 5000, earned: 50, cap: 100, rate: 1, headroom: 50 }, recommend: false,
    }], savings: amount ? [{ offerId: 1, cardId: 12, card, offer: { title }, amount }] : [] };
  });
  const save = vi.spyOn(api, 'put').mockImplementation(async () => { amount = 23.5; return { ok: true }; });
  renderOffers();
  fireEvent.click(screen.getByRole('tab', { name: '月度权益' }));
  expect(await screen.findByText('还差 2 笔')).toBeTruthy();
  expect(screen.getByText(/按 1% 估算 .*50\.00.*标准月上限 .*100\.00/)).toBeTruthy();
  const month = (screen.getByLabelText('权益统计月份') as HTMLInputElement).value;
  fireEvent.click(screen.getByRole('button', { name: '记录此项实省' }));
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.change(dialog.getByRole('spinbutton', { name: '实际累计节省金额' }), { target: { value: '23.50' } });
  fireEvent.click(dialog.getByRole('button', { name: /保\s*存/ }));
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith('/api/offers/monthly-benefits/1/12', { month, amount: 23.5 }));
  expect(await screen.findByText(/已记录实省 .*23\.50/)).toBeTruthy();
});

it('我的权益逐卡说明漏收原因，并可批量同步持有卡的官方来源', async () => {
  const cards = [
    { id: 1, bankName: '华夏银行', nickname: 'UP卡', displayLast4: '1111', profile: {} },
    { id: 2, bankName: '建设银行', nickname: '家庭挚爱', displayLast4: '2222', profile: {} },
    { id: 3, bankName: '兴业银行', nickname: null, displayLast4: '3333', profile: {} },
  ];
  const rule: OfferRule = { title: 'UP成长金兑换', kind: 'benefit', cardIds: [1], merchants: [], cities: [], stores: [],
    channels: [], weekdays: [], stackWith: [], discount: { type: 'service' }, requiresClaim: false,
    requiresRegistration: false, needsEligibility: false, limited: false };
  const offers = [{ id: 1, rule, review: 'ready', applicableCardIds: [1], records: [] }];
  const coverage = [
    { cardId: 1, product: '华夏UP信用卡', official: { status: 'ready' }, sources: [] },
    { cardId: 2, product: '龙卡家庭挚爱信用卡', official: { status: 'unavailable' }, sources: [{
      key: 'ccb', url: 'https://creditcard.ccb.com/', enabled: true, error: '官网 HTTPS 连接失败', lastSuccess: null,
    }] },
    { cardId: 3, product: '', official: { status: 'needs_product' }, sources: [] },
  ];
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => url.endsWith('/benefit-coverage') ? coverage
    : { cards, offers, ollamaEnabled: false });
  const sync = vi.spyOn(api, 'post').mockResolvedValue({ checked: 2, failed: ['建行'] });
  renderOffers();
  fireEvent.click(screen.getByRole('tab', { name: '我的权益' }));
  expect(await screen.findByText('1 / 3 张卡已收录权益')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: '逐卡查看收录状态（2 张暂无权益）' }));
  expect(await screen.findByText('待补充卡产品名称')).toBeTruthy();
  expect(screen.getByText('官网 HTTPS 连接失败')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /2222.*家庭挚爱/ }));
  expect(screen.queryByText('UP成长金兑换')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '同步全部持有卡官网' }));
  expect(await screen.findByText('检查了 2 个官网来源，1 个读取失败')).toBeTruthy();
  expect(sync).toHaveBeenCalledExactlyOnceWith('/api/offers/benefits/refresh');
  expect(get.mock.calls.filter(([url]) => url.endsWith('/benefit-coverage'))).toHaveLength(2);
});

it('按所选卡片显示官网活动和卡片权益，并标出尚需核对的卡种', async () => {
  const cards = [
    { id: 1, bankName: '中信银行', nickname: '悦卡', displayLast4: '1234', profile: { product: '悦卡' } },
    { id: 2, bankName: '中信银行', nickname: '待完善资料', displayLast4: '2345', profile: {} },
    { id: 3, bankName: '华夏银行', nickname: 'UP卡', displayLast4: '3456', profile: { product: 'UP卡' } },
  ];
  const official = (id: number, title: string, applicableCardIds: number[], rule: Partial<OfferRule> = {}): CatalogOffer => ({
    id, applicableCardIds, verifiedAt: null, review: 'ready', sourceKey: `official:${id}`, records: [],
    rule: { title, bankName: '中信银行', kind: 'activity', cardIds: [], merchants: ['海底捞'],
      cities: [], stores: [], channels: [], weekdays: [], discount: { type: 'service' },
      requiresClaim: false, requiresRegistration: false, needsEligibility: false, limited: false, stackWith: [], ...rule },
  });
  vi.spyOn(api, 'get').mockResolvedValue({ cards, ollamaEnabled: false, offers: [
    official(1, '中信精彩365', [1, 2], { needsEligibility: true }),
    official(2, '悦卡权益', [1, 2], { kind: 'benefit', product: '悦卡' }),
    official(3, '华夏UP卡权益', [3], { kind: 'benefit', bankName: '华夏银行', cardIds: [3] }),
    official(4, '已结束活动', [1, 2], { endsOn: '2020-01-01' }),
    official(5, '适用范围未提供', [1, 2, 3], { bankName: undefined }),
  ] });
  const sync = vi.spyOn(api, 'post').mockResolvedValue({ sources: 1, updated: 2, failed: [] });
  renderOffers();
  fireEvent.click(screen.getByRole('tab', { name: '我的卡优惠' }));
  expect(await screen.findByText('中信精彩365')).toBeTruthy();
  expect(screen.getByText('悦卡权益')).toBeTruthy();
  expect(screen.getByText('中信银行（2345） · 待完善资料 · 核对卡种或卡组织')).toBeTruthy();
  expect(screen.queryByText('已结束活动')).toBeNull();
  expect(screen.queryByText('适用范围未提供')).toBeNull();

  fireEvent.mouseDown(screen.getByRole('combobox', { name: '筛选适用卡片' }));
  fireEvent.click(await screen.findByTitle('中信银行（2345） · 待完善资料'));
  await waitFor(() => expect(screen.queryByText('华夏UP卡权益')).toBeNull());
  expect(screen.queryByText('中信银行（1234） · 悦卡 · 资格待核对')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '同步此卡官网' }));
  await waitFor(() => expect(sync).toHaveBeenCalledWith('/api/offers/cards/2/refresh-sources'));
  fireEvent.click(within(screen.getByText('中信精彩365').closest('.ant-card') as HTMLElement)
    .getByRole('button', { name: '收藏 / 跟踪' }));
  expect(within(await screen.findByRole('dialog')).getByText('中信银行（2345） · 待完善资料')).toBeTruthy();
});
