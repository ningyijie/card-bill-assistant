import { prisma } from '../../lib/prisma';
import { ApiError } from '../../lib/errors';
import { monthlySpendGoal } from './monthly-spend';
import { today, periodOf, ymd } from '../../lib/dates';
import { buildAnnualFeeSpendEligibility, buildSpendProgress, readAnnualFeeSpendConfig, readSpendRules } from './card-spend-tracking';
import type { SpendRule } from './card-spend-tracking';
import { unbilledScreenshotFilter } from './screenshot-reconcile';

// 记录核对时已导入的金额；流水有变时不再按过期的确认额推荐或推送。
export const capSnapshotKey = (id: number, rule: string, period: string) => 'cap.' + id + '.' + rule + '.' + period;

export async function spendCard(id: number) {
  const card = await prisma.card.findUnique({
    where: { id },
    select: { id: true, hidden: true, annualFeePolicy: true, statementDay: true, businessPrimaryId: true,
      businessPrimary: { select: { statementDay: true } } },
  });
  if (!card || card.hidden) throw new ApiError(404, '卡档案不存在');
  return card;
}

export async function spendStatementDates(cardId: number, primaryId: number | null) {
  const ids = primaryId == null ? [cardId] : [cardId, primaryId];
  const bills = await prisma.bill.findMany({
    where: { source: 'email', OR: [{ cardId: { in: ids } }, { cards: { some: { cardId: { in: ids } } } }] },
    select: { period: true, statementDate: true, cardId: true,
      cards: { where: { cardId }, select: { cardId: true } } },
    orderBy: { statementDate: 'asc' },
  });
  const byPeriod = new Map(bills.map((bill) => [bill.period, bill.statementDate]));
  for (const bill of bills) {
    if (bill.cardId === cardId || bill.cards.length > 0) byPeriod.set(bill.period, bill.statementDate);
  }
  return byPeriod;
}

export async function loadCardSpendProgress(id: number) {
  const card = await spendCard(id);
  const now = today();
  const tracks = await loadSpendTracks(card, readSpendRules(card.annualFeePolicy), now);
  return { tracks, annualFee: buildAnnualFeeSpendEligibility(card.annualFeePolicy, tracks, now) };
}

export async function loadMonthlySpendTracks(ids: number[] | undefined, now: Date) {
  if (ids && !ids.length) return [];
  const cards = await prisma.card.findMany({
    where: { ...(ids ? { id: { in: ids } } : {}), hidden: false, status: 'active' },
    select: { id: true, bankName: true, nickname: true, displayLast4: true, annualFeePolicy: true, statementDay: true, businessPrimaryId: true,
      businessPrimary: { select: { statementDay: true } } },
  });
  const tracked = cards.flatMap((card) => {
    const rules = readSpendRules(card.annualFeePolicy);
    return rules.length ? [{ card, rules }] : [];
  });
  async function load({ card, rules }: typeof tracked[number]) {
    const { id, bankName, nickname, displayLast4 } = card;
    return { cardId: id, card: { id, bankName, nickname, displayLast4 }, policy: card.annualFeePolicy, tracks: await loadSpendTracks(card, rules, now) };
  }
  const result: Awaited<ReturnType<typeof load>>[] = [];
  for (let offset = 0; offset < tracked.length; offset += 4) {
    result.push(...await Promise.all(tracked.slice(offset, offset + 4).map(load)));
  }
  return result;
}

// 首页只读取消费规则，不扫描活动库和历史实省。
export async function loadSpendHighlights(now = today()) {
  const month = periodOf(now);
  const groups = await loadMonthlySpendTracks(undefined, now);
  return groups.flatMap(({ card, policy, tracks }) => tracks.flatMap((track) => {
    const goal = monthlySpendGoal(track, policy, month, now);
    if (!goal || goal.annualStatus) return [];
    const rank = goal.stage === 'full' ? 0 : goal.stage === 'near' ? 1 : goal.priority ? 2
      : goal.needsReview || (goal.bank == null && goal.estimate == null) ? 3 : null;
    return rank == null ? [] : [{ card, ...goal, rank }];
  })).sort((a, b) => a.rank - b.rank || a.endsOn.localeCompare(b.endsOn) || a.card.id - b.card.id).slice(0, 2);
}

export async function loadAnnualFeeOverview() {
  const now = today();
  const cards = await prisma.card.findMany({
    where: { hidden: false, status: { in: ['active', 'frozen'] } },
    select: { id: true, annualFeePolicy: true, statementDay: true, businessPrimaryId: true,
      businessPrimary: { select: { statementDay: true } } },
  });
  const tracked = cards.flatMap((card) => {
    const config = readAnnualFeeSpendConfig(card.annualFeePolicy);
    if (!config?.annualFeeSpendRuleId || config.charge === 'free') return [];
    const rule = readSpendRules(card.annualFeePolicy).find(({ id }) => id === config.annualFeeSpendRuleId);
    return rule ? [{ card, rule }] : [];
  });
  async function summarize({ card, rule }: typeof tracked[number]) {
    const tracks = await loadSpendTracks(card, [rule], now);
    const { periods, bankStreak, estimatedStreak, billEstimateStreak } = tracks[0];
    return { cardId: card.id, rule, latest: periods.at(-1) ?? null, bankStreak, estimatedStreak, billEstimateStreak };
  }
  const spending: Awaited<ReturnType<typeof summarize>>[] = [];
  // 总览只读用于年费的规则，并控制同一时间的账单查询数量。
  for (let offset = 0; offset < tracked.length; offset += 4) {
    spending.push(...await Promise.all(tracked.slice(offset, offset + 4).map(summarize)));
  }
  return { asOf: ymd(now), spending };
}

export async function loadSpendTracks(
  card: Pick<Awaited<ReturnType<typeof spendCard>>, 'id' | 'statementDay' | 'businessPrimaryId' | 'businessPrimary'>,
  rules: SpendRule[],
  now: Date,
  knownStatementDates?: ReadonlyMap<string, Date>,
) {
  if (rules.length === 0) return [];
  const currencyFilter = rules.some((rule) => rule.metric === 'count')
    ? {} : { currency: { in: [...new Set(rules.map((rule) => rule.currency))] } };
  const [transactions, confirmations, statementDates] = await Promise.all([
    prisma.billTransaction.findMany({
      where: { cardId: card.id, ...currencyFilter,
        OR: [{ billId: { not: null } }, { statementMailLog: { bills: { some: {} } } },
          unbilledScreenshotFilter] },
      select: { amount: true, currency: true, description: true, transactionDate: true, screenshot: true,
        bill: { select: { period: true } },
        statementMailLog: { select: { bills: { select: { period: true, currency: true } } } } },
    }),
    prisma.cardSpendConfirmation.findMany({ where: { cardId: card.id, ruleId: { in: rules.map((rule) => rule.id) } } }),
    knownStatementDates ?? (rules.some((rule) => rule.basis === 'statement_month')
      ? spendStatementDates(card.id, card.businessPrimaryId) : new Map<string, Date>()),
  ]);
  const tracks = buildSpendProgress(
    rules,
    transactions.map((row) => {
      const sharedPeriods = new Set(row.statementMailLog?.bills.filter((bill) => bill.currency === row.currency).map((bill) => bill.period));
      const sharedPeriod = sharedPeriods.size === 1 ? [...sharedPeriods][0] : null;
      return { ...row, amount: Number(row.amount), statementPeriod: row.bill?.period ?? sharedPeriod,
        unbilledScreenshot: row.screenshot && !row.bill && !row.statementMailLog };
    }),
    confirmations.map((row) => ({ ...row, amount: Number(row.amount) })),
    now, card.businessPrimary?.statementDay ?? card.statementDay, statementDates,
  );
  const snapshots = new Map(tracks.flatMap(({ rule, periods }) => rule.ceiling
    ? periods.filter((p) => p.bankAmount != null).map((p) => [capSnapshotKey(card.id, rule.id, p.key), p] as const) : []));
  if (snapshots.size) {
    const stored = await prisma.appSetting.findMany({ where: { key: { in: [...snapshots.keys()] } } });
    const byKey = new Map(stored.map((s) => [s.key, s.value]));
    for (const [key, period] of snapshots) {
      const [date, previous, amount] = byKey.get(key)?.split('|') ?? [];
      period.confirmedOn = date || null;
      period.needsReview = date ? previous !== String(period.estimatedAmount) || amount !== String(period.bankAmount)
        : period.estimatedAmount != null && period.estimatedAmount !== period.bankAmount;
    }
  }
  return tracks;
}
