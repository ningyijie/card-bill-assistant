import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client';
import { ymd } from '../../lib/dates';
import { prisma } from '../../lib/prisma';
import { withTransactionRetry } from '../../parsers/pipeline';
import { cardOfficialIdentity, discoverOfficialCard, officialCardKey } from './official-card-discovery';
import { findCardProductSources } from './card-product-sources';
import { refreshOfferSource } from './sources';
import { analyzeOfficialCard, automaticFeeSchema } from './official-card-terms';
import type { AutomaticFeePolicy } from './official-card-terms';
import { readCardProfile } from './rules';
import { saveOfferInTransaction } from './service';

const statusSchema = z.object({
  identity: z.string(), checkedAt: z.iso.datetime(),
  status: z.enum(['ready', 'needs_review', 'needs_product', 'not_found', 'ambiguous', 'unavailable']),
  title: z.string().optional(), url: z.url().optional(), message: z.string().optional(), annualFeeDetail: z.string().optional(),
  rewardClauses: z.array(z.string()).optional(),
  automaticFee: automaticFeeSchema.optional(), feeManual: z.boolean().optional(),
  benefits: z.number().int().optional(), activities: z.number().int().optional(), pendingActivities: z.number().int().optional(),
});
type OfficialProfileStatus = z.infer<typeof statusSchema>;
type CardInput = { bankName: string; nickname: string | null; rewardProfile: unknown; officialProfile?: unknown };

const taskCard = {
  id: true, bankName: true, nickname: true, rewardProfile: true, annualFeePolicy: true, officialProfile: true, hidden: true,
  status: true, businessRole: true,
} as const;

function statusFrom(value: unknown) { return statusSchema.safeParse(value).data; }
function identityOf(card: CardInput) { return cardOfficialIdentity({ ...card, profile: readCardProfile(card.rewardProfile) }); }

export function visibleOfficialProfile(card: CardInput) {
  const identity = identityOf(card);
  const stored = statusFrom(card.officialProfile);
  if (stored?.identity === officialCardKey(identity)) return stored;
  return identity.product ? { status: 'pending' as const } : { status: 'needs_product' as const,
    message: '填写卡产品名称后会自动同步。账单尾号无法确认具体卡种。' };
}

export function sameOfficialFee(left: unknown, right: unknown) {
  const ordered = (value: unknown): unknown => Array.isArray(value) ? value.map(ordered)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).sort(([first], [second]) => first.localeCompare(second)).map(([key, term]) => [key, ordered(term)])) : value;
  return JSON.stringify(ordered(left)) === JSON.stringify(ordered(right));
}

export function manualOfficialFeeProfile(profile: unknown) {
  return { ...statusFrom(profile), feeManual: true };
}

const running = new Map<number, Promise<OfficialProfileStatus | undefined>>();

export function syncOfficialCard(cardId: number, force = false) {
  const active = running.get(cardId);
  if (active) return active;
  const job = updateOfficialProfile(cardId, force).finally(() => running.delete(cardId));
  running.set(cardId, job);
  return job;
}

async function updateOfficialProfile(cardId: number, force: boolean) {
  const card = await prisma.card.findUnique({ where: { id: cardId }, select: taskCard });
  if (!card || card.hidden || card.status !== 'active') return;
  const identity = identityOf(card);
  const key = officialCardKey(identity);
  const previous = statusFrom(card.officialProfile);
  const sameCard = previous?.identity === key;
  if (!force && sameCard && ymd(new Date(previous.checkedAt)) === ymd()) return previous;
  if (!force && !identity.product && !previous?.title) return;

  const found = await discoverOfficialCard(identity);
  const analysis = found.status === 'found' ? analyzeOfficialCard(found, cardId, card.bankName) : undefined;
  const checkedAt = new Date().toISOString();
  return withTransactionRetry(() => prisma.$transaction(async (tx) => {
    const current = await tx.card.findUnique({ where: { id: cardId }, select: taskCard });
    if (!current || current.hidden || current.status !== 'active' || officialCardKey(identityOf(current)) !== key) return;
    const currentProfile = statusFrom(current.officialProfile);
    const feeManual = (current.officialProfile as { feeManual?: boolean } | null)?.feeManual === true;
    const ownsFee = Boolean(currentProfile?.automaticFee && sameOfficialFee(current.annualFeePolicy, currentProfile.automaticFee));
    const canSetFee = !feeManual && !['secondary', 'supplementary'].includes(current.businessRole)
      && (current.annualFeePolicy == null || ownsFee);
    let automaticFee: AutomaticFeePolicy | undefined = canSetFee && ownsFee ? currentProfile?.automaticFee : undefined;
    let feeChange: AutomaticFeePolicy | typeof Prisma.DbNull | undefined;
    if (canSetFee && analysis?.policy) {
      automaticFee = analysis.policy;
      if (!sameOfficialFee(current.annualFeePolicy, analysis.policy)) feeChange = analysis.policy;
    } else if (canSetFee && ownsFee && (analysis || currentProfile?.identity !== key)) {
      automaticFee = undefined;
      feeChange = Prisma.DbNull;
    }

    const offers = analysis?.records ?? [];
    for (const record of offers) {
      const fingerprint = createHash('sha256').update(JSON.stringify(record.rule)).digest('hex');
      const old = await tx.rewardOffer.findUnique({ where: { sourceKey: record.key } });
      if (old?.review === 'archived' && old.fingerprint != null) continue;
      if (old?.fingerprint === fingerprint) continue;
      await saveOfferInTransaction(tx, record.rule, record.review, old?.id, { sourceKey: record.key, fingerprint });
    }
    if ((found.status === 'found' && !found.partial) || currentProfile?.identity !== key) {
      await tx.rewardOffer.updateMany({
        where: { review: { not: 'archived' }, sourceKey: { startsWith: `auto-card:${cardId}:`, notIn: offers.map((offer) => offer.key) } },
        data: { review: 'archived', verifiedAt: null, fingerprint: null },
      });
    }

    const result: OfficialProfileStatus = found.status === 'found' && analysis ? {
      identity: key, checkedAt, status: analysis.needsReview || found.partial ? 'needs_review' : 'ready', title: found.name,
      rewardClauses: analysis.rewardClauses,
      url: found.profile.url.href, annualFeeDetail: analysis.detail || undefined,
      benefits: offers.filter(({ rule }) => rule.kind === 'benefit').length,
      activities: offers.filter(({ rule, review }) => rule.kind === 'activity' && review === 'ready').length,
      pendingActivities: offers.filter(({ review }) => review === 'draft').length,
      message: [
        analysis.needsReview && '年费金额或减免条件需对照原文确认。',
        found.partial && '部分活动细则暂时无法读取。',
      ].filter(Boolean).join(' ') || undefined,
    } : {
      ...(currentProfile?.identity === key ? currentProfile : {}), identity: key, checkedAt,
      status: found.status === 'found' ? 'needs_review' : found.status,
      message: found.status === 'found' ? '已找到产品页，仍需核对具体细则。' : found.message,
    };
    await tx.card.update({ where: { id: cardId }, data: {
      ...(feeChange !== undefined ? { annualFeePolicy: feeChange } : {}),
      officialProfile: { ...result, feeManual, automaticFee },
    } });
    return result;
  }, { isolationLevel: 'Serializable' }));
}

export async function refreshOfficialCards() {
  const cards = await prisma.card.findMany({ where: { hidden: false, status: 'active' }, select: { id: true } });
  for (const { id } of cards) {
    try { await syncOfficialCard(id); }
    catch { console.error(`[job] 卡片 ${id} 官网资料同步失败`); }
  }
}

export function startOfficialCardSync(cardId: number, card: CardInput) {
  const identity = identityOf(card);
  if (!identity.product && !statusFrom(card.officialProfile)?.title) return;
  for (const { key } of findCardProductSources(identity.bank, identity.product)) {
    void refreshOfferSource(key, 'initial').catch(() => console.error(`[job] 卡片 ${cardId} 首次权益同步失败`));
  }
  const active = running.get(cardId);
  void (active ? active.then(() => syncOfficialCard(cardId), () => syncOfficialCard(cardId)) : syncOfficialCard(cardId))
    .catch(() => console.error(`[job] 卡片 ${cardId} 官网资料同步失败`));
}
