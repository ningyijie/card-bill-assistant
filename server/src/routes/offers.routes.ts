import express, { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ApiError, asyncHandler } from '../lib/errors';
import { isValidYm, periodOf, today } from '../lib/dates';
import { spendAmountSchema } from '../modules/bills/card-spend-tracking';
import { screenshotDiscount } from '../modules/offers/screenshot-discount';
import { recognizeOfferScreenshot } from '../modules/bills/screenshot-upload';
import { extractOfferIntent, ollamaEnabled, resolveMerchantWithOllama } from '../modules/offers/intent';
import { cardProfileSchema, idSchema, offerQuerySchema, offerRecordSchema, offerWriteSchema, readCardProfile, readOfferRule } from '../modules/offers/rules';
import { appliesToCard } from '../modules/offers/compare';
import { loadBenefitCoverage, refreshHeldCardBenefits } from '../modules/offers/benefit-coverage';
import { loadSpendHighlights } from '../modules/bills/card-spend-service';
import { loadMonthlyBenefits, mutedClaimCards, saveMonthlyBenefitSaving, setClaimReminder } from '../modules/offers/monthly-benefits';
import { installedModels, chooseModel } from '../modules/offers/ollama';
import { dayPlan } from '../modules/offers/day-plan';
import { earnings } from '../modules/offers/earnings';
import { loadPointRules, loadChannelPoints, pointChannels, pointRuleInput, savePointRule } from '../modules/offers/channel-points';
import { knownOfferMerchants, offerCatalog, rewardCards, saveOfferInTransaction, searchRewardOffers } from '../modules/offers/service';
import { initialOfferSources, offerSourceStatus, offerSources, refreshCardProductSources, refreshOfferSource } from '../modules/offers/sources';
import { configureWechatFeed, importWechatArticle, refreshWechatFeed, wechatFeedSettings, wechatFeedStatus, wechatImportSchema } from '../modules/offers/wechat-source';
import { configureWereadCollection, pollWereadScan, refreshWereadCollection, revokeWereadScan,
  startWereadScan, unsubscribeWereadCollection, wereadCollectionStatus, wereadOtp, wereadSettings } from '../modules/offers/wechat-weread-collection';
import { listWechatSyncRuns, wechatSyncRunQuery } from '../modules/offers/wechat-sync-runs';
import { syncOfficialCard } from '../modules/offers/official-card-sync';
import { communitySearchSettings, communitySearchStatus, searchCommunityOffers, setCommunitySearchToken } from '../modules/offers/community-offers';
import { communityDailyStatus, configureCommunityDaily, refreshCommunityDaily } from '../modules/offers/community-daily';
import { apifySchedule, apifySettings, apifyStatus, refreshApifyXiaohongshu, saveApifySchedule, setApifyToken } from '../modules/offers/apify-xiaohongshu';
import { withTransactionRetry } from '../parsers/pipeline';
import { requireAuth, type AuthedRequest } from './middleware';
import { benefitOrder, benefitOrderSchema, saveBenefitOrder } from '../modules/offers/benefit-order';

import { portfolio } from '../modules/offers/portfolio';
import { updateBook } from '../modules/offers/portfolio-store';
import { rewardStatement } from '../modules/offers/reward-statement';
const router = Router();
router.use(requireAuth);
const benefitMonth = z.string().refine((value) => isValidYm(value) && value <= periodOf(today()), '请选择有效的月份');

router.get('/portfolio', asyncHandler(async (req, res) => {
  const { month, plan, channel, selected } = z.object({
    month: benefitMonth.optional(), plan: z.coerce.number().positive().max(10000000).optional(),
    channel: z.enum(pointChannels).optional(), selected: z.coerce.number().int().positive().optional(),
  }).parse(req.query);
  res.json({ ...await portfolio(month ?? periodOf(today()), plan, channel, today(), selected, req.query.activity==='1'), channels: pointChannels });
}));
router.get('/portfolio/:cardId/statement-hints', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await rewardStatement(z.coerce.number().int().positive().parse(req.params.cardId)));
}));
router.put('/portfolio/:cardId', asyncHandler(async (req, res) => {
  await updateBook(z.coerce.number().int().positive().parse(req.params.cardId), req.body);
  res.json({ ok: true });
}));

router.get('/spend-highlights', asyncHandler(async (_req, res) => {
  res.json(await loadSpendHighlights());
}));

router.get('/models', asyncHandler(async (_req, res) => {
  res.json(await installedModels());
}));

router.put('/models', asyncHandler(async (req, res) => {
  const { model } = z.object({ model: z.string().trim().min(1).max(200).nullable() }).strict().parse(req.body);
  await chooseModel(model);
  res.json({ ok: true });
}));

router.get('/day-plan', asyncHandler(async (_req, res) => {
  res.json(await dayPlan());
}));

router.get('/earnings', asyncHandler(async (req, res) => {
  const year = z.string().regex(/^\d{4}$/).refine(y => y >= '1970' && y <= periodOf(today()).slice(0, 4)).parse(req.query.year);
  res.json(await earnings(year));
}));

router.get('/monthly-benefits', asyncHandler(async (req, res) => {
  const { month } = z.object({ month: benefitMonth }).parse(req.query);
  const [summary, progressOrder, groups, muted] = await Promise.all([
    loadMonthlyBenefits(month), benefitOrder((req as AuthedRequest).adminId!),
    loadChannelPoints(month), mutedClaimCards(),
  ]);
  res.json({ ...summary, progressOrder, pointChannels, pointGroups: groups.map(({ bank, cards, channels }) => ({ bank, cards, channels })),
    mutedClaimCards: muted });
}));

router.get('/channel-points', asyncHandler(async (_req, res) => {
  const groups = await loadPointRules();
  res.json({ channels: pointChannels, groups: groups.map(({ bank, cards, rules }) => ({ bank, cards, channels: rules })) });
}));

router.put('/channel-points', asyncHandler(async (req, res) => {
  await savePointRule(pointRuleInput.parse(req.body));
  res.json({ ok: true });
}));

router.put('/reward-claims/:cardId', asyncHandler(async (req, res) => {
  const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
  await setClaimReminder(idSchema.parse(req.params.cardId), enabled);
  res.json({ ok: true });
}));

router.put('/monthly-benefits/order', asyncHandler(async (req, res) => {
  const { order } = benefitOrderSchema.parse(req.body);
  await saveBenefitOrder((req as AuthedRequest).adminId!, order);
  res.json({ ok: true });
}));

router.put('/monthly-benefits/:offerId/:cardId', asyncHandler(async (req, res) => {
  const { offerId, cardId } = z.object({ offerId: idSchema, cardId: idSchema }).parse(req.params);
  const { month, amount, billRewardKeys } = z.object({ month: benefitMonth, amount: spendAmountSchema.nullable(),
    billRewardKeys: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(200).nullable().optional() }).parse(req.body);
  await saveMonthlyBenefitSaving(offerId, cardId, month, amount, billRewardKeys);
  res.json({ ok: true });
}));
const sourceKeySchema = z.enum(offerSources.map((source) => source.key));

router.get('/catalog', asyncHandler(async (_req, res) => {
  res.json({ ...await offerCatalog(), ollamaEnabled: ollamaEnabled() });
}));

router.get('/benefit-coverage', asyncHandler(async (_req, res) => { res.json(await loadBenefitCoverage()); }));
router.post('/benefits/refresh', asyncHandler(async (_req, res) => { res.json(await refreshHeldCardBenefits()); }));

async function lookup(query: z.infer<typeof offerQuerySchema>) {
  const cards = (await rewardCards()).filter((card) => !query.cardId || card.id === query.cardId);
  const sources = initialOfferSources(query.merchant, cards);
  const attempts = await Promise.allSettled(sources.map(({ key }) => refreshOfferSource(key, 'initial')));
  const syncIssues = sources.filter((_, index) => attempts[index].status === 'rejected').map(({ name }) => name);
  return { ...await searchRewardOffers(query, cards), syncIssues };
}

router.get('/search', asyncHandler(async (req, res) => {
  const query = offerQuerySchema.parse({ ...req.query,
    budget: typeof req.query.budget === 'string' && req.query.budget.trim() ? Number(req.query.budget) : undefined });
  res.json(await lookup(query));
}));

const askSchema = offerQuerySchema.partial().extend({ question: z.string().trim().min(1).max(240) });
router.post('/ask', asyncHandler(async (req, res) => {
  const { question, ...explicit } = askSchema.parse(req.body);
  const merchants = await knownOfferMerchants();
  const local = extractOfferIntent(question, merchants);
  const modelMerchant = explicit.merchant || local ? null : await resolveMerchantWithOllama(question, merchants);
  const merchant = explicit.merchant ?? local?.merchant ?? modelMerchant;
  if (!merchant) throw new ApiError(400, '请说出想去的商户，例如「今晚吃海底捞」');
  const filters = Object.fromEntries(Object.entries(explicit).filter(([, value]) => value !== undefined));
  const result = await lookup(offerQuerySchema.parse({ ...local, ...filters, merchant }));
  res.json({ ...result, interpretation: modelMerchant ? 'ollama' : 'local' });
}));

router.get('/community', asyncHandler(async (req, res) => {
  const merchant = offerQuerySchema.shape.merchant.parse(req.query.merchant);
  res.json(await searchCommunityOffers(merchant));
}));
router.get('/community/settings', asyncHandler(async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await communitySearchStatus());
}));
router.put('/community/settings', asyncHandler(async (req, res) => {
  await setCommunitySearchToken(communitySearchSettings.parse(req.body));
  res.json({ ok: true });
}));
router.get('/community/daily', asyncHandler(async (_req, res) => {
  res.json(await communityDailyStatus());
}));
router.put('/community/daily', asyncHandler(async (req, res) => {
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  await configureCommunityDaily(enabled);
  res.json({ ok: true });
}));
router.post('/community/daily/refresh', asyncHandler(async (_req, res) => {
  res.json(await refreshCommunityDaily(true));
}));
router.get('/community/apify', asyncHandler(async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await apifyStatus());
}));
router.put('/community/apify', asyncHandler(async (req, res) => {
  await setApifyToken(apifySettings.parse(req.body));
  res.json({ ok: true });
}));
router.put('/community/apify/schedule', asyncHandler(async (req, res) => {
  await saveApifySchedule(apifySchedule.parse(req.body));
  res.json({ ok: true });
}));
router.post('/community/apify/refresh', asyncHandler(async (_req, res) => {
  res.json(await refreshApifyXiaohongshu(true));
}));

router.get('/sources', asyncHandler(async (_req, res) => { res.json(await offerSourceStatus()); }));
router.put('/sources/:key', asyncHandler(async (req, res) => {
  const key = sourceKeySchema.parse(req.params.key);
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  await prisma.rewardSource.upsert({ where: { key }, create: { key, enabled }, update: { enabled } });
  res.json({ ok: true });
}));
router.post('/sources/:key/refresh', asyncHandler(async (req, res) => {
  res.json(await refreshOfferSource(sourceKeySchema.parse(req.params.key), 'manual'));
}));
router.post('/cards/:cardId/refresh-sources', asyncHandler(async (req, res) => {
  const cardId = idSchema.parse(req.params.cardId);
  const [curated, official] = await Promise.all([refreshCardProductSources(cardId), syncOfficialCard(cardId, true)]);
  res.json({ ...curated, official: official && { status: official.status, message: official.message } });
}));
router.get('/werss', asyncHandler(async (_req, res) => { res.json(await wechatFeedStatus()); }));
router.put('/werss', asyncHandler(async (req, res) => {
  await configureWechatFeed(wechatFeedSettings.parse(req.body));
  res.json({ ok: true });
}));
router.post('/werss/refresh', asyncHandler(async (_req, res) => { res.json(await refreshWechatFeed(true)); }));
router.post('/wechat-article', asyncHandler(async (req, res) => {
  res.json(await importWechatArticle(wechatImportSchema.parse(req.body)));
}));
router.get('/wechat-sync-runs', asyncHandler(async (req, res) => {
  res.json(await listWechatSyncRuns(wechatSyncRunQuery.parse(req.query)));
}));
router.get('/weread-collection', asyncHandler(async (_req, res) => { res.json(await wereadCollectionStatus()); }));
router.put('/weread-collection', asyncHandler(async (req, res) => {
  await configureWereadCollection(wereadSettings.parse(req.body));
  res.json({ ok: true });
}));
router.post('/weread-collection/scan', asyncHandler(async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await startWereadScan());
}));
router.post('/weread-collection/scan/:id', asyncHandler(async (req, res) => {
  const { otp } = z.object({ otp: wereadOtp.optional() }).parse(req.body ?? {});
  res.set('Cache-Control', 'no-store').json(await pollWereadScan(z.uuid().parse(req.params.id), otp));
}));
router.delete('/weread-collection/authorization', asyncHandler(async (_req, res) => {
  await revokeWereadScan();
  res.json({ ok: true });
}));
router.post('/weread-collection/refresh', asyncHandler(async (req, res) => {
  const { accountId } = z.object({ accountId: wereadSettings.shape.bookId.optional() }).parse(req.body ?? {});
  res.json(await refreshWereadCollection(true, undefined, accountId));
}));
router.delete('/weread-collection/subscriptions/:id', asyncHandler(async (req, res) => {
  await unsubscribeWereadCollection(wereadSettings.shape.bookId.parse(req.params.id));
  res.json({ ok: true });
}));

router.post('/screenshot-draft', express.raw({ type: ['image/png', 'image/jpeg'], limit: '8mb' }), asyncHandler(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ApiError(400, '请选择 PNG 或 JPEG 活动截图');
  const sourceText = (await recognizeOfferScreenshot(req.body)).trim().slice(0, 8000);
  if (!sourceText) throw new ApiError(422, '没有识别到活动文字');
  res.json({ sourceText, ...screenshotDiscount(sourceText) });
}));

router.put('/cards/:cardId/profile', asyncHandler(async (req, res) => {
  const id = idSchema.parse(req.params.cardId);
  const rewardProfile = cardProfileSchema.parse(req.body);
  const changed = await prisma.card.updateMany({ where: { id, hidden: false }, data: { rewardProfile } });
  if (!changed.count) throw new ApiError(404, '未找到卡片');
  res.json({ ok: true });
}));

router.post('/', asyncHandler(async (req, res) => {
  const { rule, review } = offerWriteSchema.parse(req.body);
  res.status(201).json(await withTransactionRetry(() =>
    prisma.$transaction((tx) => saveOfferInTransaction(tx, rule, review), { isolationLevel: 'Serializable' })));
}));

router.put('/:id', asyncHandler(async (req, res) => {
  const id = idSchema.parse(req.params.id);
  const { rule, review } = offerWriteSchema.parse(req.body);
  res.json(await withTransactionRetry(() =>
    prisma.$transaction((tx) => saveOfferInTransaction(tx, rule, review, id), { isolationLevel: 'Serializable' })));
}));

router.post('/:id/archive', asyncHandler(async (req, res) => {
  const id = idSchema.parse(req.params.id);
  await withTransactionRetry(() => prisma.$transaction(async (tx) => {
    const offer = await tx.rewardOffer.findUnique({ where: { id }, select: { rule: true, review: true } });
    if (!offer) throw new ApiError(404, '活动不存在');
    if (offer.review === 'archived') return;
    await tx.rewardOfferRevision.create({ data: { offerId: id, snapshot: offer } });
    await tx.rewardOffer.update({ where: { id }, data: { review: 'archived' } });
  }, { isolationLevel: 'Serializable' }));
  res.json({ ok: true });
}));

router.get('/:id/revisions', asyncHandler(async (req, res) => {
  const offerId = idSchema.parse(req.params.id);
  const rows = await prisma.rewardOfferRevision.findMany({
    where: { offerId }, orderBy: [{ changedAt: 'desc' }, { id: 'desc' }], take: 20,
    select: { id: true, changedAt: true, snapshot: true },
  });
  res.json(rows);
}));

router.put('/:id/cards/:cardId', asyncHandler(async (req, res) => {
  const offerId = idSchema.parse(req.params.id);
  const cardId = idSchema.parse(req.params.cardId);
  const state = offerRecordSchema.parse(req.body);
  const [offer, card] = await Promise.all([
    prisma.rewardOffer.findUnique({ where: { id: offerId }, select: { id: true, rule: true, review: true } }),
    prisma.card.findFirst({ where: { id: cardId, hidden: false }, select: {
      id: true, bankName: true, nickname: true, displayLast4: true, rewardProfile: true,
    } }),
  ]);
  if (!offer || !card) throw new ApiError(404, '未找到活动或卡片');
  const rule = readOfferRule(offer.rule);
  if (state.favorite && (offer.review !== 'ready' || !rule || !appliesToCard(rule, { ...card, profile: readCardProfile(card.rewardProfile) }))) {
    throw new ApiError(400, '请为这条活动选择适用的卡片');
  }
  const record = await prisma.cardOfferRecord.upsert({
    where: { offerId_cardId: { offerId, cardId } },
    create: { offerId, cardId, state }, update: { state },
  });
  res.json({ id: record.id, cardId, state });
}));

export default router;
