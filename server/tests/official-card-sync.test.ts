import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  card: { findUnique: vi.fn(), update: vi.fn() },
  rewardOffer: { findUnique: vi.fn(), updateMany: vi.fn() },
  $transaction: vi.fn(),
}));
const saveOffer = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/prisma', () => ({ prisma: db }));
vi.mock('../src/modules/offers/service', () => ({ saveOfferInTransaction: saveOffer }));
vi.mock('../src/parsers/pipeline', () => ({ withTransactionRetry: (callback: () => unknown) => callback() }));

import { discoverOfficialCard } from '../src/modules/offers/official-card-discovery';
import { syncOfficialCard, visibleOfficialProfile } from '../src/modules/offers/official-card-sync';
import { extractOfficialAnnualFee } from '../src/modules/offers/official-card-terms';

const directory = 'https://creditcard.hxb.com.cn/creditcard/cpzx/cpjs/hxbjxl/index.shtml';
const title = '华夏示例白金信用卡';
const product = new URL('test-product.shtml', directory).href;
const altWrittenProduct = new URL('test-normalized-product.shtml', directory).href;
const sample = `<main><h1>${title}</h1>
  <table>
    <tr><td>产品名称</td><td>年费标准</td><td>优惠政策</td></tr>
    <tr><td>${title}</td><td>主卡：人民币700元/卡/年；附卡：人民币200元/卡/年</td><td>主卡、附卡：免年费。</td></tr>
  </table>
  <p>示例茶饮35元代金券</p>
  <p>（一）示例茶饮35元代金券</p>
  <p>2026年12月1日-2027年1月31日，持卡人可在指定门店领取优惠券。</p>
  <p>（二）指定机场贵宾厅</p>
  <p>2026年12月1日-2026年12月31日，核卡90天内累计消费满5000元送机场贵宾厅权益。</p>
  <p>持卡人享全年道路救援服务，需提前预约。</p>
  </main>`;
const card = { id: 7, bankName: '华夏银行', nickname: null, rewardProfile: { product: title }, officialProfile: null,
  annualFeePolicy: null, businessRole: 'standalone', status: 'active', hidden: false };

beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockImplementation((callback) => callback(db));
  db.card.findUnique.mockResolvedValue(card);
  db.rewardOffer.findUnique.mockResolvedValue(null);
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
    if (url.href === directory) return new Response(`<a href="${product}">${title}</a>
      <a href="${product}?cardId=1">华夏同名示例信用卡</a><a href="${product}?cardId=2">华夏银行 同名示例卡</a>
      <a href="${altWrittenProduct}">华夏银行・示例鲸鱼白金信用卡</a>`);
    if (url.href === product) return new Response(sample);
    if (url.href === altWrittenProduct) return new Response('<h1>华夏银行示例鲸鱼白金信用卡</h1>');
    return new Response('', { status: 404 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('卡片官网自动同步', () => {
  it('通过官网目录发现未内置的产品，写入实际年费、卡片权益及分档活动', async () => {
    expect(await syncOfficialCard(card.id, true)).toMatchObject({ status: 'ready', url: product, benefits: 1, activities: 2 });
    expect(db.card.update).toHaveBeenCalledWith({ where: { id: card.id }, data: expect.objectContaining({
      annualFeePolicy: { charge: 'free', amount: 0, currency: 'CNY' },
      officialProfile: expect.objectContaining({ annualFeeDetail: expect.stringContaining('700元') }),
    }) });
    expect(saveOffer).toHaveBeenCalledTimes(3);
    expect(saveOffer).toHaveBeenCalledWith(db, expect.objectContaining({
      kind: 'activity', cardIds: [7], merchants: expect.arrayContaining(['示例茶饮']), startsOn: '2026-12-01', endsOn: '2027-01-31',
    }), 'ready', undefined, expect.objectContaining({ sourceKey: expect.stringMatching(/^auto-card:7:/) }));
    expect(saveOffer).toHaveBeenCalledWith(db, expect.objectContaining({
      title: expect.stringContaining('指定机场贵宾厅'), endsOn: '2026-12-31',
    }), 'ready', undefined, expect.anything());
    expect(saveOffer).toHaveBeenCalledWith(db, expect.objectContaining({ kind: 'benefit', cardIds: [7] }),
      'ready', undefined, expect.anything());
  });

  it('同步已有卡时保留自行维护的年费规则', async () => {
    db.card.findUnique.mockResolvedValue({ ...card, annualFeePolicy: { charge: 'annual', amount: 99, notes: '银行另行确认' } });
    await syncOfficialCard(card.id, true);
    expect(db.card.update.mock.calls[0][0].data).not.toHaveProperty('annualFeePolicy');
    expect(saveOffer).toHaveBeenCalledTimes(3);
  });

  it('仅由账单匹配到尾号、尚未确认产品时不访问官网', async () => {
    const recognized = { ...card, rewardProfile: null, displayLast4: '1234' };
    db.card.findUnique.mockResolvedValue(recognized);
    expect(visibleOfficialProfile(recognized)).toMatchObject({ status: 'needs_product' });
    await syncOfficialCard(card.id);
    expect(fetch).not.toHaveBeenCalled();
    expect(db.card.update).not.toHaveBeenCalled();
  });

  it('同一产品路径以不同产品编号列出时，保留歧义直到用户选定官方链接', async () => {
    const identity = { bank: '华夏银行', product: '华夏同名示例信用卡' };
    expect(await discoverOfficialCard(identity)).toMatchObject({ status: 'ambiguous' });
  });

  it('未预置的卡也能以等价的卡名写法匹配官网目录', async () => {
    expect(await discoverOfficialCard({ bank: '华夏', product: '华夏 示例鲸鱼（白金卡）' }))
      .toMatchObject({ status: 'found', profile: { url: new URL(altWrittenProduct) } });
  });

  it('保留多条件年费原文以及已确认的首年优惠', () => {
    expect(extractOfficialAnnualFee(['首年免年费,每年交易累计满2万积分,即可免次年年费,否则可使用2万积分兑换年费。'], title))
      .toMatchObject({ policy: { charge: 'firstYearFree' }, needsReview: true });
    expect(extractOfficialAnnualFee(['首年满6笔免首年年费。'], title).policy).toBeUndefined();
  });
});
