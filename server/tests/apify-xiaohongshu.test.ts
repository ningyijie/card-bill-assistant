import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RewardOfferInput } from '../src/modules/offers/rules';

const db = vi.hoisted(() => ({
  appSetting: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
  rewardSource: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
  rewardOffer: { findUnique: vi.fn(), count: vi.fn() },
  $transaction: vi.fn(),
}));
const ocr = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn());
const held = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/prisma', () => ({ prisma: db }));
vi.mock('../src/parsers/pipeline', () => ({ withTransactionRetry: (fn: () => unknown) => fn() }));
vi.mock('../src/modules/bills/screenshot-upload', () => ({ recognizeOfferScreenshot: ocr }));
vi.mock('../src/modules/offers/service', () => ({
  rewardCards: held, knownOfferMerchants: async () => ['海底捞'], saveOfferInTransaction: save,
}));

import { apifyImageUrl, apifyKeywords, apifyStatus, hasApifySource, refreshApifyXiaohongshu,
  saveApifySchedule, setApifyToken } from '../src/modules/offers/apify-xiaohongshu';

const now = new Date('2026-12-06T08:00:00+08:00');
const tomorrow = new Date('2026-12-07T08:00:00+08:00');
const nextRun = new Date('2026-12-09T08:00:00+08:00');
const token = 'apify_api_test_only_key_fake';
const image = 'https://sns-webpic-qc.xhscdn.com/poster.jpg';
const cards = [
  { id: 7, bankName: '中信银行', displayLast4: '9944', nickname: '私人记号', profile: {} },
  { id: 9, bankName: '华夏银行', displayLast4: '2288', nickname: null, profile: { product: '华夏银行美国运通Safari信用卡' } },
  { id: 10, bankName: '华夏银行', displayLast4: '7788', nickname: '优享白', profile: {} },
];
const poster = [
  '中信银行信用卡 精彩365 欢聚海底捞',
  '活动时间：2026年9月1日至2026年12月31日',
  '活动规则：动卡空间APP，数量有限，现金或现金加权益购买。',
  '无消费门槛可享-90元购海底捞100元代金券；',
  '月消费满3999元可享-75元购海底捞100元代金券；',
  '月消费满9999元可享-50元购海底捞100元代金券。',
].join('\n');
const dataset = [
  { record_type: 'note', status: 'ok', id: 'opaque-id', title: '海底捞优惠', description: '中信银行精彩365优惠',
    url: null, publishedAt: '2026-09-04T12:06:22Z', images: [{ url: image }] },
  { record_type: 'note', status: 'ok', title: '精彩365', description: '还有一个中信权益，有要的吗？ #权益变现',
    publishedAt: '2026-12-05T12:06:22Z' },
  { record_type: 'note', status: 'ok', title: '华夏Safari信用卡', description: '华夏Safari信用卡持卡人每年可享6次机场贵宾厅，出行权益。',
    publishedAt: '2026-01-21T09:00:00Z' },
  { record_type: 'note', status: 'ok', title: '浦发信用卡海底捞优惠', description: '浦发银行信用卡在海底捞消费满200元减50元。',
    url: null, publishedAt: '2026-12-05T12:06:22Z' },
  { record_type: 'note', status: 'ok', title: '中信银行爱吃信用卡海底捞优惠', description: '中信银行爱吃信用卡在海底捞消费满200元减50元。',
    url: null, publishedAt: '2026-12-05T12:06:22Z' },
  { record_type: 'note', status: 'ok', title: '中信银行悦卡信用卡海底捞优惠', description: '中信银行悦卡信用卡在海底捞消费满200元减50元。',
    url: null, publishedAt: '2026-12-05T12:06:22Z' },
  { record_type: 'target', status: 'ok', note: 'maxResults reached' },
];

const settings = new Map<string, string>();
let state: { lastAttempt?: Date; lastSuccess?: Date; error?: string | null };
const drafts = new Map<string, RewardOfferInput>();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('ENCRYPTION_KEY', '0'.repeat(64));
  vi.stubEnv('REMINDER_HOUR', '8');
  settings.clear();
  state = {};
  drafts.clear();
  held.mockResolvedValue(cards);
  ocr.mockResolvedValue(poster);
  db.appSetting.findUnique.mockImplementation(async ({ where }) => {
    const value = settings.get(where.key);
    return value === undefined ? null : { value };
  });
  db.appSetting.upsert.mockImplementation(async ({ create }) => { settings.set(create.key, create.value); });
  db.appSetting.deleteMany.mockImplementation(async ({ where }) => { settings.delete(where.key); });
  db.rewardSource.findUnique.mockImplementation(async () => state);
  db.rewardSource.upsert.mockImplementation(async ({ update }) => { state = { ...state, ...update }; });
  db.rewardSource.update.mockImplementation(async ({ data }) => { state = { ...state, ...data }; });
  db.rewardOffer.findUnique.mockImplementation(async ({ where }) => drafts.has(where.sourceKey) ? { id: 1 } : null);
  db.rewardOffer.count.mockImplementation(async () => drafts.size);
  db.$transaction.mockImplementation((callback) => callback(db));
  save.mockImplementation(async (_tx, rule, _review, _id, source) => drafts.set(source.sourceKey, rule));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function network(usage: unknown, maxNotes = 10) {
  return vi.fn(async (address: string, init?: RequestInit) => {
    if (address === image) {
      expect(init?.headers).not.toHaveProperty('Authorization');
      return new Response('image bytes', { headers: { 'Content-Type': 'image/jpeg' } });
    }
    const url = new URL(address);
    expect(url.hostname).toBe('api.apify.com');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer ' + token });
    if (url.pathname.includes('/users/me/usage/monthly')) return Response.json(usage);
    expect(url.searchParams.get('maxTotalChargeUsd')).toBe('0.10');
    const body = JSON.parse(init?.body as string);
    expect(body).toMatchObject({ maxResults: 2, maxItems: maxNotes, enrichNoteDetails: true, includeComments: false });
    expect(JSON.stringify(body)).not.toMatch(/9944|2288|私人记号|apify_api/);
    return Response.json(dataset);
  });
}

it('正文和海报合并生成持卡优惠，保留各档、过滤其他卡与闲置权益，并跨天去重', async () => {
  const request = network({ data: { totalUsageCreditsUsdAfterVolumeDiscount: 0.043 } });
  vi.stubGlobal('fetch', request);
  await setApifyToken({ token });
  expect(settings.get('offerApifyToken')).not.toContain(token);
  expect(await apifyStatus(now)).toMatchObject({ schedule: { enabled: true, intervalDays: 3, maxNotes: 10 }, canRun: true });
  expect(await apifyStatus(now)).not.toHaveProperty('token');
  expect(await refreshApifyXiaohongshu(true, now)).toMatchObject({ notes: 6, images: 1, updated: 4, warning: null });
  expect([...drafts.values()].map((rule) => rule.title)).toEqual([
    expect.stringContaining('无消费门槛，90元购100元券'),
    expect.stringContaining('月消费满3999元，75元购100元券'),
    expect.stringContaining('月消费满9999元，50元购100元券'),
    expect.stringContaining('机场贵宾厅'),
  ]);
  expect([...drafts.values()].map((rule) => rule.cardIds)).toEqual([[7], [7], [7], [9]]);
  expect([...drafts.values()][2]).toMatchObject({ startsOn: '2026-09-01', endsOn: '2026-12-31', cycle: 'month' });
  expect([...drafts.values()][2].threshold).toBeUndefined();
  expect([...drafts.values()].every((rule) => !rule.sourceUrl)).toBe(true);
  expect(save.mock.calls.every(([, , review]) => review === 'draft')).toBe(true);
  expect((await refreshApifyXiaohongshu(true, now)).warning).toContain('还未到下次同步时间');
  expect((await refreshApifyXiaohongshu(true, tomorrow)).warning).toContain('还未到下次同步时间');
  expect(await apifyStatus(tomorrow)).toMatchObject({ canRun: false, nextEligibleAt: nextRun, nextScheduledAt: nextRun });
  expect(request).toHaveBeenCalledTimes(3);
  expect(await refreshApifyXiaohongshu(false, nextRun)).toMatchObject({ updated: 0, duplicates: 4 });
});

it('没有密钥、接近免费额度或用量查询异常时不发起计费运行', async () => {
  const request = network({ data: { totalUsageCreditsUsdAfterVolumeDiscount: 4.85 } });
  vi.stubGlobal('fetch', request);
  expect(await refreshApifyXiaohongshu(false, now)).toMatchObject({ updated: 0, warning: null });
  expect(request).not.toHaveBeenCalled();
  await setApifyToken({ token });
  expect((await refreshApifyXiaohongshu(true, now)).warning).toContain('免费额度');
  expect(request).toHaveBeenCalledTimes(1);
  expect(state.lastAttempt).toBe(now);
  expect((await refreshApifyXiaohongshu(true, tomorrow)).warning).toContain('还未到下次同步时间');
  expect(request).toHaveBeenCalledTimes(1);
  vi.stubGlobal('fetch', network({ data: {} }));
  expect((await refreshApifyXiaohongshu(true, nextRun)).warning).toContain('无法核验');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('暂停时保留密钥且手动与自动均不请求，启用后采用配置的笔记限额', async () => {
  const request = network({ data: { totalUsageCreditsUsdAfterVolumeDiscount: 0.043 } }, 5);
  vi.stubGlobal('fetch', request);
  await setApifyToken({ token });
  await saveApifySchedule({ enabled: false, intervalDays: 7, maxNotes: 5 });
  expect(await apifyStatus(now)).toMatchObject({ configured: true, canRun: false, nextScheduledAt: null });
  expect((await refreshApifyXiaohongshu(true, now)).warning).toContain('同步已暂停');
  await refreshApifyXiaohongshu(false, now);
  expect(request).not.toHaveBeenCalled();
  await saveApifySchedule({ enabled: true, intervalDays: 7, maxNotes: 5 });
  expect(await refreshApifyXiaohongshu(true, now)).toMatchObject({ notes: 5, updated: 4 });
  await setApifyToken({ token: null });
  expect(await apifyStatus(now)).toMatchObject({ configured: false, schedule: { enabled: false, intervalDays: 7, maxNotes: 5 } });
  expect(await hasApifySource()).toBe(true);
});

it('只识别可信配图并按日轮换有限的公开卡名关键词', () => {
  expect(apifyImageUrl('http://sns-webpic-qc.xhscdn.com/poster.jpg')).toBe(image);
  expect(apifyImageUrl('https://127.0.0.1/poster.jpg')).toBeUndefined();
  expect(apifyImageUrl('https://sns-webpic-qc.xhscdn.com.private.example/poster.jpg')).toBeUndefined();
  const portfolio = Array.from({ length: 14 }, (_, index) => ({ ...cards[0], bankName: String.fromCharCode(0x4e10 + index) + '甲银行' }));
  const schedule = { intervalDays: 3, maxNotes: 10 };
  const windows = ['2026-12-06', '2026-12-09', '2026-12-12'].map((date) => apifyKeywords(portfolio, date, schedule));
  expect(windows.map((keywords) => keywords.length)).toEqual([5, 5, 5]);
  expect(new Set(windows.flat()).size).toBe(14);
});
