import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const recordRows = vi.hoisted(() => vi.fn());
const spendProgress = vi.hoisted(() => vi.fn());
const offerRows = vi.hoisted(() => vi.fn());
const sourceDb = vi.hoisted(() => ({ findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() }));
const sourceTransaction = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/prisma', () => ({ prisma: {
  cardOfferRecord: { findMany: recordRows }, rewardOffer: { findMany: offerRows }, rewardSource: sourceDb, $transaction: sourceTransaction,
} }));
vi.mock('../src/modules/bills/card-spend-service', () => ({ loadCardSpendProgress: spendProgress }));

import { fromYmd } from '../src/lib/dates';
import { compareOffers } from '../src/modules/offers/compare';
import type { RewardCard, SearchOffer } from '../src/modules/offers/compare';
import { findCardProduct } from '../src/modules/offers/card-product-sources';
import { cardOfficialIdentity } from '../src/modules/offers/official-card-discovery';
import { extractOfferIntent } from '../src/modules/offers/intent';
import { collectOfferReminderEvents } from '../src/modules/offers/reminders';
import { offerRecordSchema, offerSchema } from '../src/modules/offers/rules';
import type { OfferRecordState, RewardOfferInput } from '../src/modules/offers/rules';
import { initialOfferSources, offerSources, parseOfficialOfferPage, refreshOfferSource } from '../src/modules/offers/sources';
import { searchRewardOffers } from '../src/modules/offers/service';

const date = '2026-11-22';
const cards: RewardCard[] = [
  { id: 1, bankName: '华夏银行', nickname: 'UP 卡', displayLast4: '0001', profile: { upGold: 5_000, valuePer1000UpGold: 3 } },
  { id: 2, bankName: '中信银行', nickname: '悦卡', displayLast4: '0002', profile: {} },
  { id: 3, bankName: '广发银行', nickname: '臻尚白', displayLast4: '0003', profile: {} },
];

function offer(id: number, fields: Partial<RewardOfferInput> = {}, state?: Partial<OfferRecordState>): SearchOffer {
  const rule = offerSchema.parse({ title: `活动 ${id}`, kind: 'activity', merchants: ['海底捞'],
    cardIds: [1], discount: { type: 'fixed', amount: 10 }, ...fields });
  return { id, rule, verifiedAt: null, records: new Map(state ? [[rule.cardIds[0], offerRecordSchema.parse(state)]] : []) };
}

describe('权益与活动', () => {
  it('只问商户也可查，上海时区正确理解周天、下周一与可选筛选', () => {
    const now = fromYmd(date);
    expect(extractOfferIntent('今晚吃海底捞，有什么优惠？', [], now)).toMatchObject({ merchant: '海底捞' });
    expect(extractOfferIntent('我要喝奈雪油什么优惠', [], now)).toMatchObject({ merchant: '奈雪' });
    expect(extractOfferIntent('下周一在北京吃海底捞，微信支付，预算 240 元', [], now))
      .toMatchObject({ merchant: '海底捞', city: '北京', channel: 'wechat', date: '2026-11-23', budget: 240 });
    expect(extractOfferIntent('周天喝喜茶', [], now)).toMatchObject({ date });
  });

  it('单卡奖励封顶后只排除对应奖励，重新计算门槛并保留其他卡及同卡的其他活动', () => {
    const capped = offer(1, { cardIds: [1, 2], threshold: 50, discount: { type: 'fixed', amount: 30 } });
    capped.blockedCardIds = new Set([1]);
    const answer = compareOffers([capped, offer(2, { threshold: 100 })], cards, { merchant: '海底捞', date });
    expect(answer.results.map((item) => [item.offerId, item.card.id])).toEqual(expect.arrayContaining([[1, 2], [2, 1]]));
    expect(answer.results).toHaveLength(2);
    expect(answer.tiers).not.toContainEqual(expect.objectContaining({ cardId: 1, offerId: 1 }));
  });

  it('没填预算时按门槛比较同商户已持有卡，跳过尚未生效或不可用券', () => {
    const rows = [offer(1, { threshold: 100, cities: ['北京市'] }), offer(2, { cardIds: [2], threshold: 200, discount: { type: 'fixed', amount: 50 } }),
      offer(3, { cardIds: [4] }), offer(4, { endsOn: '2026-11-21' }), offer(5, { startsOn: '2026-11-23' }),
      offer(6, {}, { remaining: 0 }), offer(7, { weekdays: [1] })];
    const answer = compareOffers(rows, cards, { merchant: '海底捞火锅', city: '北京', date });
    expect(answer.results.map(({ offerId }) => offerId)).toEqual([1, 2]);
    expect(answer.tiers).toEqual([{ amount: 100, offerId: 1, cardId: 1 }, { amount: 200, offerId: 2, cardId: 2 }]);
  });

  it('积分估值、已领券、资格待确认和随机上限不会混成同一口径', () => {
    const points: RewardOfferInput['discount'] = { type: 'points', unit: 'UP金', amount: 30, cost: 2_000, purchasePrice: 1 };
    const rows = [offer(1, { discount: points, requiresClaim: true }), offer(2, { cardIds: [2], requiresClaim: true,
      discount: { type: 'points', unit: '积分', amount: 28, cost: 10_000 } }, { status: 'claimed', voucherEndsOn: '2026-11-23' }),
    offer(3, { cardIds: [3], discount: { type: 'random', max: 88 }, limited: true }),
    offer(4, { cardIds: [2], discount: { type: 'cashback', rate: 5, cap: 8 } }),
    offer(5, { discount: points, requiresClaim: true }, { status: 'claimed', voucherEndsOn: '2026-11-21' })];
    const { results } = compareOffers(rows, cards, { merchant: '海底捞', date, budget: 200 });
    expect(results.map(({ offerId, status }) => [offerId, status])).toEqual([[2, 'ready'], [4, 'ready'], [1, 'action'], [5, 'action'], [3, 'check']]);
    expect(results[0].quote).toMatchObject({ pay: 172, pointCost: null });
    expect(results[1].quote).toMatchObject({ pay: 200, cashback: 8, comparableCost: 192 });
    expect(results[2].quote).toMatchObject({ pay: 171, comparableCost: 177, pointCost: { cost: 2_000, balance: 5_000 } });
    expect(results[3].neededActions).toContain('先领券');
    expect(results[4].quote).toMatchObject({ pay: null, saving: 0, randomMax: 88, comparableCost: 200 });
  });

  it('只计算确认能同单叠加且支付方式兼容的同卡固定立减', () => {
    const rows = [
      offer(1, { stackWith: [2, 3, 4, 5], channels: ['wechat'], threshold: 100 }),
      offer(2, { stackWith: [1], channels: ['wechat', 'alipay'], threshold: 200, discount: { type: 'fixed', amount: 30 } }),
      offer(3, { channels: ['alipay'] }), offer(4, { cardIds: [2], channels: ['wechat'] }),
      offer(5, { requiresClaim: true }),
    ];
    const response = compareOffers(rows, cards, { merchant: '海底捞', date, budget: 200 });
    expect(response.prefersCombination).toBe(true);
    expect(response.combinations).toEqual([expect.objectContaining({ offerIds: [1, 2], saving: 40, pay: 160, channels: ['wechat'] })]);
    expect(compareOffers(rows, cards, { merchant: '海底捞', date, budget: 199 }).combinations).toEqual([]);
  });

  it('能指出空结果是未收录、日期、筛选条件还是没有适用卡', () => {
    const rows = [offer(1, { startsOn: '2026-11-01', endsOn: '2026-11-30', threshold: 200 })];
    const query = { merchant: '海底捞', date };
    expect(compareOffers(rows, cards, { ...query, merchant: '奈雪' }).emptyReason).toBe('merchant');
    expect(compareOffers(rows, cards, { ...query, date: '2026-12-01' }).emptyReason).toBe('date');
    expect(compareOffers(rows, cards, { ...query, budget: 199 }).emptyReason).toBe('filters');
    expect(compareOffers(rows, cards.slice(1), query).emptyReason).toBe('card');
  });
});

describe('银行活动来源', () => {
  afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });
  const paymentPage = `<p>活动时间：2026年6月1日至2026年11月30日</p>
    <section><div class="tit_j">微信满立减</div>
      <div class="nr_j"><p class="tit1_j">满<strong>200元</strong>随机立减最高<strong>88元</strong></p>
        <div class="li_j"><p>华润万家</p></div><div class="li_j"><p>海底捞火锅</p></div>
        <!--<div class="li_j"><p>下线商户</p></div>--></div></section>
    <section><div class="tit_j">支付宝满立减</div>
      <div class="nr_j"><p class="tit1_j">满200元随机立减最高88元</p>
        <div class="li_j"><p>中国石化</p></div></div></section>
    <div class="rule_detail">
      <p>2026年11月1日至11月30日期间每日10点起，每自然月可参与2次优惠。</p>
      <p>1、满200随机减最高88元（微信支付）</p><p>2、满200随机减最高88元（支付宝）</p>
      <p>3、满100随机减最高15元（微信支付）</p>
      <p>(1)海底捞火锅：在门店使用微信支付。</p></div>`;

  it('导入支付页中每个商户对应的渠道和档位，并使用细则的有效期', () => {
    const parsed = parseOfficialOfferPage(offerSources[0], paymentPage);
    expect(parsed.map(({ rule }) => rule.merchants[0])).toEqual(['华润万家', '海底捞火锅', '中国石化']);
    expect(parsed.find(({ key }) => key === 'citic-365:haidilao:wechat')).toMatchObject({
      review: 'ready', rule: { startsOn: '2026-11-01', endsOn: '2026-11-30', startsAt: '10:00', threshold: 200,
        discount: { type: 'random', max: 88 }, channels: ['wechat'], limited: true, totalUses: 2,
        entry: expect.stringContaining('在门店使用微信支付'),
      },
    });
    expect(parsed[2].rule.channels).toEqual(['alipay']);
    expect(() => parseOfficialOfferPage(offerSources[0], paymentPage.replace('支付宝满立减', '缺少支付宝'))).toThrow('支付宝商户列表');
    expect(() => parseOfficialOfferPage(offerSources[0], '<p>无法显示此页</p>')).toThrow('缺少日期或档位细则');
  });

  it('中信来源重新读取已缓存的官网页，并停止推荐官网已移除的商户', async () => {
    sourceDb.findUnique.mockResolvedValue({ etag: 'previous', lastModified: 'previous' });
    sourceDb.upsert.mockResolvedValue({});
    sourceDb.update.mockResolvedValue({});
    const fetchPage = vi.fn(async (_url: string, _init: RequestInit) => new Response(paymentPage));
    vi.stubGlobal('fetch', fetchPage);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    sourceTransaction.mockImplementation(async (run) => run({
      rewardOffer: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 1 }), updateMany },
      rewardOfferMerchant: { deleteMany: vi.fn(), createMany: vi.fn() },
    }));
    expect(await refreshOfferSource('citic-365', 'manual')).toEqual({ updated: 4 });
    expect(fetchPage.mock.calls[0][1].headers).not.toHaveProperty('If-None-Match');
    expect(updateMany).toHaveBeenCalledWith({
      where: { review: 'ready', sourceKey: { startsWith: 'citic-365:', notIn: expect.arrayContaining(['citic-365:haidilao:wechat']) } },
      data: { review: 'draft', verifiedAt: null, fingerprint: null },
    });
  });

  it('官网目录只收本站活动链接并存为待核对草稿', () => {
    const to = '/promotion/national/20261101.html';
    const html = `<a href="${to}">信用卡周末消费立减优惠活动</a>
      <a href="${to}#again">信用卡周末消费立减优惠活动</a>
      <a href="https://example.org${to}">信用卡周末消费立减优惠活动</a>`;
    const parsed = parseOfficialOfferPage(offerSources.find(({ key }) => key === 'cib')!, html);
    expect(parsed).toEqual([expect.objectContaining({ review: 'draft', rule: expect.objectContaining({
      merchants: [], sourceUrl: 'https://creditcard.cib.com.cn/promotion/national/20261101.html',
    }) })]);
  });

  it('只导入明示品牌与本期时间，月累计消费不成为单笔门槛', () => {
    const html = `<p>概况曾是2026年6月1日至2026年12月31日</p><table>
      <tr><td>活动时间</td><td>2026年10月1日至2026年12月31日</td></tr>
      <tr><td>活动对象</td><td>持卡超12个月的主卡持卡人</td></tr>
      <tr><td>活动规则</td><td>每月消费满1999元/3999元/9999元，每日10:00开启兑换</td></tr>
      <tr><td>咖啡奶茶场景</td><td>喜茶、奈雪饮品券</td><td>达标后凭权益+9积分兑换</td></tr>
      <tr><td>线上购物场景</td><td>京东、名创优品等代金券</td></tr>
      </table>`;
    const source = offerSources.find(({ key }) => key === 'citic-9-points')!;
    const [entry] = parseOfficialOfferPage(source, html);
    expect(entry.rule).toMatchObject({ startsOn: '2026-10-01', endsOn: '2026-12-31',
      merchants: ['奈雪', '喜茶', '京东', '名创优品'], discount: { type: 'service' }, needsEligibility: true, claimAt: '10:00' });
    expect(entry.rule.threshold).toBeUndefined();
    expect(entry.rule.entry).toContain('和 9 积分');
    expect(initialOfferSources('奈雪の茶').map(({ key }) => key)).toEqual(['citic-365-redeem', 'citic-9-points']);
    expect(initialOfferSources('未收录商户')).toEqual([]);
  });

  it('9元享看按官网商品逐条收录，兑换价与适用档位留在规则说明', () => {
    const html = `<table>
      <tr><td>活动时间</td><td>2026年9月1日至2026年12月31日</td></tr>
      <tr><td>活动对象</td><td>中信银行信用卡主卡持卡客户</td></tr>
      <tr><td>活动规则</td><td>每月消费满1999元/3999元/9999元，每日10:00开启兑换</td></tr>
      </table><table><tr><td>好礼内容</td><td>兑换价格</td><td>说明</td></tr>
      <tr><td>优酷SVIP月卡</td><td>0.9元/月</td><td>视频平台会员</td></tr>
      <tr><td>腾讯视频季卡</td><td>19元/季</td><td>视频平台会员</td></tr></table>`;
    const source = offerSources.find(({ key }) => key === 'citic-9-video')!;
    const rows = parseOfficialOfferPage(source, html);
    expect(rows.map(({ rule }) => rule.merchants)).toEqual([['优酷'], ['腾讯视频']]);
    expect(rows[0].rule).toMatchObject({ discount: { type: 'service' }, needsEligibility: true,
      claimAt: '10:00', entry: expect.stringContaining('0.9元/月') });
    expect(rows[0].rule.threshold).toBeUndefined();
  });

  it('按银行和卡种别名识别同名卡，官网权益进入该卡的查找结果', () => {
    const held: RewardCard[] = [
      { ...cards[0], nickname: 'Safari' }, { ...cards[1], nickname: 'Safari' }, cards[0],
      { ...cards[0], id: 4, nickname: null },
      { ...cards[0], id: 5, profile: { product: '华夏Safari白金卡' } },
    ].map((card, index) => ({ ...card, id: index + 1 }));
    const sources = initialOfferSources('华夏Safari', held);
    expect(sources.map(({ key }) => key)).toEqual(['card-hxb-safari']);
    expect(initialOfferSources('华夏Safari', [held[1], held[2], held[3]])).toEqual([]);
    expect(extractOfferIntent('华夏Safari有哪些权益？', [])?.merchant).toBe('华夏Safari');

    const html = '<h1>华夏银行美国运通Safari信用卡</h1><p>酒店礼遇</p><a>我要预约</a>';
    const entries = parseOfficialOfferPage(sources[0], html);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ rule: { kind: 'benefit', product: '华夏银行美国运通Safari信用卡', needsEligibility: true } });
    const matches = compareOffers([{ ...entries[0], id: 20, verifiedAt: null, records: new Map() }], held, { merchant: '酒店', date });
    expect(matches.results.map(({ card, status }) => [card.id, status])).toEqual([[1, 'check'], [5, 'check']]);
    expect(() => parseOfficialOfferPage(sources[0], '<h1>银行首页</h1><p>酒店礼遇</p>')).toThrow('未显示指定卡产品');
  });

  it('建行家庭挚爱用已核对的官网资料入库，并保留银联版和期限限制', () => {
    const source = offerSources.find(({ key }) => key === 'card-ccb-family')!;
    const entries = parseOfficialOfferPage(source, '');
    expect(entries.filter(({ rule }) => rule.kind === 'benefit').map(({ rule }) => [rule.totalUses, rule.network, rule.endsOn]))
      .toEqual([[4, '银联', '2026-12-31'], [2, '银联', '2026-12-31'], [6, '银联', '2026-12-31']]);
    expect(entries.every(({ rule }) => rule.sourceUrl === source.url && rule.needsEligibility)).toBe(true);
  });

  it.each(['中信银行悦卡白金卡', '中信银行悦卡白金信用卡'])('官网全名 %s 可匹配已有悦卡官网权益', (product) => {
    const held: RewardCard = { ...cards[1], nickname: '悦卡白金卡', profile: { product, network: '银联' } };
    expect(cardOfficialIdentity(held).product).toBe('中信银行悦卡信用卡');
    const sources = initialOfferSources(product, [held]);
    expect(sources.map(({ key }) => key)).toEqual(['card-citic-yue']);
    expect(initialOfferSources(product, [{ ...held, bankName: '华夏银行' }])).toEqual([]);

    const [entry] = parseOfficialOfferPage(sources[0], '<h1>中信银行悦卡信用卡</h1><p>每自然月，按月日均资产补入奖励积分，交易所得一倍积分当月入账。</p>');
    expect(entry.rule).toMatchObject({ kind: 'benefit', merchants: expect.arrayContaining([product]), title: expect.stringContaining('悦卡分档消费积分') });
    const { results } = compareOffers([{ ...entry, id: 21, verifiedAt: null, records: new Map() }], [held], { merchant: product, date });
    expect(results.map(({ card }) => card.id)).toEqual([held.id]);
  });

  it.each([
    ['中信银行', '中信银行 悦卡（白金）', 'citic-yue'],
    ['华夏银行', '华夏银行・运通 Ｓａｆａｒｉ 卡', 'hxb-safari'],
    ['中信', '美国运通 Safari 白金信用卡', 'citic-safari'],
    ['农行', '中国农业银行 尊然白金信用卡（精粹版）', 'abc-zunran'],
    ['建设银行', '建行 龙卡家庭挚爱（银联版）', 'ccb-family'],
  ])('同一银行的常用写法 %s %s 能匹配卡种', (bank, product, expected) => {
    expect(findCardProduct(bank, product)?.id).toBe(expected);
  });

  it('近似卡名不合并其他银行、卡种和未识别的版本', () => {
    expect(findCardProduct('中信银行', '华夏银行 Safari')).toBeUndefined();
    expect(findCardProduct('中信银行', '中信银行 API 悦享白金卡')).toBeUndefined();
    expect(findCardProduct('华夏银行', '华夏银行 优享金卡')).toBeUndefined();
    expect(findCardProduct('建设银行', '建行 龙卡家庭挚爱（臻享版）')).toBeUndefined();
  });

  it('搜优惠时可用同一张已持有卡的不同写法找到原有官网权益', async () => {
    const held = { ...cards[1], profile: { product: '中信银行悦卡白金卡' } };
    const rule = offerSchema.parse({ title: '悦卡分档消费积分', kind: 'benefit', merchants: ['中信银行悦卡信用卡'],
      bankName: '中信银行', product: '中信银行悦卡信用卡', discount: { type: 'service' } });
    offerRows.mockResolvedValue([{ id: 42, rule, verifiedAt: null, records: [] }]);
    const merchant = '中信·悦卡（白金）';
    const result = await searchRewardOffers({ merchant, date }, [held]);
    expect(offerRows).toHaveBeenCalledWith(expect.objectContaining({ where: { review: 'ready',
      merchantKeys: { some: { key: { in: ['中信悦卡白金', '中信银行悦卡信用卡'] } } } } }));
    expect(result.query.merchant).toBe(merchant);
    expect(result.results.map(({ offerId }) => offerId)).toEqual([42]);
  });

  it('手动同步卡片官网重新读取全文，让更新后的解析规则生效', async () => {
    sourceDb.findUnique.mockResolvedValue({ etag: 'old', lastModified: 'old' });
    const fetchPage = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 304 }));
    vi.stubGlobal('fetch', fetchPage);
    await refreshOfferSource('card-hxb-safari', 'manual');
    expect(fetchPage.mock.calls[0][1].headers).not.toHaveProperty('If-None-Match');
    expect(fetchPage.mock.calls[0][1].headers).not.toHaveProperty('If-Modified-Since');
  });

  it('首次相关查询共享进行中的同步，后续查询和关闭自动同步的来源不重复下载', async () => {
    let lastAttempt: Date | null = null;
    sourceDb.findUnique.mockImplementation(async ({ where }) => where.key === 'citic-9-points'
      ? { enabled: false } : lastAttempt ? { enabled: true, lastAttempt } : null);
    sourceDb.upsert.mockImplementation(async ({ create }) => { lastAttempt = create.lastAttempt; });
    sourceDb.update.mockResolvedValue({});
    const fetchPage = vi.fn(async () => new Response(null, { status: 304 }));
    vi.stubGlobal('fetch', fetchPage);
    await Promise.all([
      refreshOfferSource('citic-365-redeem', 'initial'), refreshOfferSource('citic-365-redeem', 'initial'),
    ]);
    await refreshOfferSource('citic-365-redeem', 'initial');
    await refreshOfferSource('citic-9-points', 'initial');
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(sourceDb.upsert).toHaveBeenCalledTimes(1);
  });
});

describe('收藏活动的 Bark 提醒', () => {
  beforeEach(() => vi.clearAllMocks());

  it('到期、领券与月底进度生成独立事件，已使用券跳过', async () => {
    const deadline = '2026-11-30';
    const spendRuleId = 'a'.repeat(24);
    const row = (id: number, fields: Partial<RewardOfferInput>, state: Partial<OfferRecordState>) => ({
      id, cardId: 1, state: { favorite: true, ...state }, card: cards[0], offer: { rule: offer(id, fields).rule },
    });
    recordRows.mockResolvedValue([
      row(1, { endsOn: deadline }, { reminder: 'expiry', status: 'claimed' }),
      row(2, { claimOn: '2026-11-28', claimAt: '12:00' }, { reminder: 'claim' }),
      row(3, { spendRuleId }, { reminder: 'month_end' }),
      row(4, { endsOn: deadline }, { reminder: 'expiry', status: 'used' }),
    ]);
    spendProgress.mockResolvedValue({ tracks: [{ rule: { id: spendRuleId }, periods: [{ startsOn: '2026-11-01', endsOn: deadline, bankCount: 6, remaining: 4 }] }] });
    const events = await collectOfferReminderEvents(fromYmd('2026-11-28'));
    expect(events.map(({ refId, type, channelType }) => [refId, type, channelType]))
      .toEqual([[1, 'offer_expiry', 'bark'], [2, 'offer_claim', 'bark'], [3, 'offer_month_end', 'bark']]);
    expect(events[0].fireDate).toEqual(fromYmd(deadline));
    expect(events[1].body).toContain('12:00');
  });
});
