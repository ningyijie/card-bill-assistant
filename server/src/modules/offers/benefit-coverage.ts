import { prisma } from '../../lib/prisma';
import { findCardProductSources } from './card-product-sources';
import { cardOfficialIdentity } from './official-card-discovery';
import { syncOfficialCard, visibleOfficialProfile } from './official-card-sync';
import { readCardProfile } from './rules';
import { refreshOfferSource } from './sources';

export async function loadBenefitCoverage() {
  const [cards, states] = await Promise.all([
    prisma.card.findMany({ where: { hidden: false, status: 'active' }, orderBy: [{ bankName: 'asc' }, { id: 'asc' }],
      select: { id: true, bankName: true, nickname: true, rewardProfile: true, officialProfile: true } }),
    prisma.rewardSource.findMany({ select: { key: true, enabled: true, lastSuccess: true, error: true } }),
  ]);
  const byKey = new Map(states.map((state) => [state.key, state]));
  return cards.map((card) => {
    const { bank, product } = cardOfficialIdentity({ ...card, profile: readCardProfile(card.rewardProfile) });
    const official = visibleOfficialProfile(card);
    return { cardId: card.id, product, official: { status: official.status, message: 'message' in official ? official.message : undefined },
      sources: findCardProductSources(bank, product).map(({ key, name, url }) => {
        const state = byKey.get(key);
        return { key, name, url, enabled: state?.enabled ?? true, lastSuccess: state?.lastSuccess ?? null, error: state?.error ?? null };
      }) };
  });
}

export async function refreshHeldCardBenefits() {
  const cards = await loadBenefitCoverage();
  const sources = new Map(cards.flatMap(({ sources }) => sources.map(({ key, name }) => [key, name] as const)));
  const jobs = [...sources].map(([key, label]) => ({ label, run: () => refreshOfferSource(key, 'manual') }));
  for (const card of cards) {
    if (!card.product || card.sources.length) continue;
    jobs.push({ label: card.product, run: async () => {
      const result = await syncOfficialCard(card.cardId, true);
      if (result?.status === 'unavailable') throw new Error(result.message);
      return { updated: 0 };
    } });
  }
  const failed: string[] = [];
  for (let offset = 0; offset < jobs.length; offset += 3) {
    const batch = jobs.slice(offset, offset + 3);
    const results = await Promise.allSettled(batch.map(({ run }) => run()));
    for (const [index, result] of results.entries()) if (result.status === 'rejected') failed.push(batch[index].label);
  }
  return { checked: jobs.length, failed };
}
