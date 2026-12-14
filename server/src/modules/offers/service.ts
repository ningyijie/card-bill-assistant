import type { Prisma } from '../../generated/prisma/client';
import { prisma } from '../../lib/prisma';
import { ApiError } from '../../lib/errors';
import { today, ymd } from '../../lib/dates';
import { loadCardSpendProgress } from '../bills/card-spend-service';
import { appliesToCard, cardProductName, compareOffers, normalizedName, offerLookupKeys } from './compare';
import type { RewardCard, SearchOffer } from './compare';
import { readCardProfile, readOfferRecord, readOfferRule } from './rules';
import type { OfferQuery, RewardOfferInput } from './rules';

const offerSelect = {
  id: true, kind: true, title: true, rule: true, verifiedAt: true, updatedAt: true, review: true, sourceKey: true,
  records: { select: { cardId: true, state: true, updatedAt: true } },
} satisfies Prisma.RewardOfferSelect;

export async function rewardCards(): Promise<RewardCard[]> {
  const rows = await prisma.card.findMany({
    where: { hidden: false, status: 'active' }, orderBy: [{ bankName: 'asc' }, { id: 'asc' }],
    select: { id: true, bankName: true, nickname: true, displayLast4: true, rewardProfile: true },
  });
  return rows.map(({ rewardProfile, ...row }) => {
    const card = { ...row, profile: readCardProfile(rewardProfile) };
    return { ...card, profile: { ...card.profile, product: cardProductName(card) } };
  });
}

export async function saveOfferInTransaction(
  tx: Prisma.TransactionClient, rule: RewardOfferInput, review: string, id?: number,
  source?: { sourceKey: string; fingerprint: string },
) {
  if (rule.cardIds.length) {
    const count = await tx.card.count({ where: { id: { in: [...new Set(rule.cardIds)] }, hidden: false } });
    if (count !== new Set(rule.cardIds).size) throw new ApiError(400, '有适用卡片不存在或已隐藏');
  }
  const current = id ? await tx.rewardOffer.findUnique({ where: { id } }) : null;
  if (id && !current) throw new ApiError(404, '活动不存在');
  if (rule.stackWith.length) {
    const ids = [...new Set(rule.stackWith)];
    if (id && ids.includes(id)) throw new ApiError(400, '活动不能和自身叠加');
    const others = await tx.rewardOffer.findMany({ where: { id: { in: ids } }, select: { rule: true } });
    if (others.length !== ids.length || others.some((other) => readOfferRule(other.rule)?.discount.type !== 'fixed')) {
      throw new ApiError(400, '请选择已录入的固定立减作为叠加优惠');
    }
  }
  const previous = current && { rule: current.rule, review: current.review };
  if (current && JSON.stringify(previous) !== JSON.stringify({ rule, review })) {
    await tx.rewardOfferRevision.create({ data: { offerId: current.id, snapshot: previous! } });
  }
  const data = { title: rule.title, kind: rule.kind, rule, review, verifiedAt: review === 'ready' ? new Date() : null, ...source };
  const offer = current ? await tx.rewardOffer.update({ where: { id: current.id }, data }) : await tx.rewardOffer.create({ data });
  await tx.rewardOfferMerchant.deleteMany({ where: { offerId: offer.id } });
  const keys = [...new Set(rule.merchants.map(normalizedName).filter(Boolean))];
  if (keys.length) await tx.rewardOfferMerchant.createMany({ data: keys.map((key) => ({ key, offerId: offer.id })) });
  return offer;
}

export async function knownOfferMerchants() {
  const rows = await prisma.rewardOffer.findMany({ where: { review: 'ready' }, select: { rule: true },
    orderBy: { updatedAt: 'desc' }, take: 500 });
  return [...new Set(rows.flatMap((row) => readOfferRule(row.rule)?.merchants ?? []))];
}

export async function searchRewardOffers(input: OfferQuery, heldCards?: RewardCard[]) {
  const query = { ...input, date: input.date ?? ymd() };
  const cards = heldCards ?? await rewardCards();
  const rows = await prisma.rewardOffer.findMany({
    where: { review: 'ready', merchantKeys: { some: { key: { in: [...offerLookupKeys(query.merchant, cards)] } } } }, select: offerSelect,
  });
  const valid = rows.flatMap((row): SearchOffer[] => {
    const rule = readOfferRule(row.rule);
    return rule ? [{ id: row.id, rule, verifiedAt: row.verifiedAt?.toISOString() ?? null,
      records: new Map(row.records.map((record) => [record.cardId, readOfferRecord(record.state)])) }] : [];
  });
  let result = compareOffers(valid, cards, query);
  const linked = result.results.filter((row) => row.rule.spendRuleId);
  if (linked.length) {
    const ids = [...new Set(linked.map((row) => row.card.id))];
    const byId = new Map<number, Awaited<ReturnType<typeof loadCardSpendProgress>>>();
    for (let i = 0; i < ids.length; i += 4) {
      await Promise.allSettled(ids.slice(i, i + 4).map(async (id) => byId.set(id, await loadCardSpendProgress(id))));
    }
    const day = ymd(today());
    const findTrack = (cardId: number, ruleId?: string | null) =>
      byId.get(cardId)?.tracks.find((track) => track.rule.id === ruleId);
    // 仅排除关联奖励，重新计算门槛排名和组合，其他卡及同卡其他优惠不受影响。
    for (const row of linked) {
      const track = findTrack(row.card.id, row.rule.spendRuleId);
      if (!track?.rule.ceiling) continue;
      const period = track.periods.find((entry) => entry.startsOn <= day && day <= entry.endsOn);
      if (!period || query.date < period.startsOn || query.date > period.endsOn) continue;
      if (period.needsReview || period.remaining == null || period.remaining === 0) {
        const offer = valid.find((item) => item.id === row.offerId);
        if (offer) (offer.blockedCardIds ??= new Set()).add(row.card.id);
      }
    }
    if (valid.some((item) => item.blockedCardIds)) result = compareOffers(valid, cards, query);
    return { ...result, results: result.results.map((row) => {
      const track = findTrack(row.card.id, row.rule.spendRuleId);
      return { ...row, progress: track?.rule.ceiling ? null : track?.periods.at(-1) ?? null };
    }) };
  }
  return result;
}

export async function offerCatalog() {
  const [rows, cards] = await Promise.all([
    prisma.rewardOffer.findMany({ select: offerSelect, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }] }),
    rewardCards(),
  ]);
  return { cards, offers: rows.flatMap((row) => {
    const rule = readOfferRule(row.rule);
    return rule ? [{ ...row, rule, applicableCardIds: cards.filter((card) => appliesToCard(rule, card)).map((card) => card.id),
      records: row.records.map((item) => ({ ...item, state: readOfferRecord(item.state) })) }] : [];
  }) };
}
