import { prisma } from '../../lib/prisma';
import { ApiError } from '../../lib/errors';
import { addDays, dayOf, fromYmd, lastDayOfMonth, monthParts, periodOf, today, ymd } from '../../lib/dates';
import { loadMonthlySpendTracks } from '../bills/card-spend-service';
import { monthlySpendGoal, spendPeriodForMonth } from '../bills/monthly-spend';
import { estimatedCents } from '../bills/card-spend-tracking';
import { monthlyCashbackEstimate, monthlyReward, rewardProgram, type RewardTransaction } from './monthly-reward';
import { unbilledScreenshotFilter } from '../bills/screenshot-reconcile';
import { canLinkSaving, loadMonthlyBillRewards, loadNeighboringBillRewards } from '../bills/transaction-reward-summary';
import { appliesToCard } from './compare';
import { summarizeMonthlyBenefitSavings } from './monthly-benefit-savings';
import { offerCatalog, rewardCards } from './service';
import { readOfferRule } from './rules';

export { monthlyCashbackEstimate };

export async function loadMonthlyBenefits(month: string, now = today()) {
  const firstDay = `${month}-01`;
  const [year, number] = month.split('-').map(Number);
  const lastDate = fromYmd(`${month}-${lastDayOfMonth(year, number)}`);
  const lastDay = ymd(lastDate);
  const through = ymd(now) < lastDay ? ymd(now) : lastDay;
  const [catalog, savings, monthlyBillRewards] = await Promise.all([
    offerCatalog(),
    prisma.cardOfferSaving.findMany({ where: { month }, select: { offerId: true, cardId: true, amount: true, billRewardKeys: true,
      offer: { select: { title: true } }, card: { select: { id: true, bankName: true, nickname: true, displayLast4: true } } } }),
    loadMonthlyBillRewards(month),
  ]);
  const byId = new Map(catalog.cards.map((card) => [card.id, card]));
  const monthly = catalog.offers.filter(({ rule, review }) => review === 'ready' && rule.cycle === 'month'
    && (!rule.startsOn || rule.startsOn <= through) && (!rule.endsOn || rule.endsOn >= firstDay));
  const pairs = monthly.flatMap((offer) => {
    const { rule } = offer;
    if (!rule.cardIds.length && !rule.bankName && !rule.product && !rule.network) return [];
    return offer.applicableCardIds.flatMap((cardId) => {
      const card = byId.get(cardId);
      if (!card || (!rule.cardIds.includes(card.id) && rule.product && !card.profile.product)) return [];
      return [{ offer, card, program: rewardProgram(offer), state: offer.records.find((row) => row.cardId === cardId)?.state }];
    });
  });
  const estimateIds = [...new Set(pairs.filter(({ offer, program }) => program || offer.rule.estimateByChannel).map(({ card }) => card.id))];
  const [transactions, progress, neighboringBillRewards] = await Promise.all([
    estimateIds.length ? prisma.billTransaction.findMany({
      where: { cardId: { in: estimateIds }, transactionDate: { gte: fromYmd(firstDay), lt: addDays(fromYmd(through), 1) },
        OR: [{ billId: { not: null } }, { statementMailLog: { bills: { some: {} } } }, unbilledScreenshotFilter] },
      select: { cardId: true, description: true, amount: true, transactionDate: true, currency: true },
    }) : [],
    loadMonthlySpendTracks([...byId.keys()], now),
    loadNeighboringBillRewards(month, [...new Set([...byId.keys(), ...savings.map(({ cardId }) => cardId)])]),
  ]);
  const transactionsByCard = new Map<number, RewardTransaction[]>();
  for (const row of transactions) {
    if (row.cardId == null || !row.transactionDate) continue;
    const items = transactionsByCard.get(row.cardId) ?? [];
    items.push({ amount: Number(row.amount), description: row.description, day: ymd(row.transactionDate), currency: row.currency });
    transactionsByCard.set(row.cardId, items);
  }
  const progressByCard = new Map(progress.map((item) => [item.cardId, item]));
  const spendGoals = progress.flatMap(({ cardId, policy, tracks }) => {
    const card = byId.get(cardId);
    if (!card) return [];
    const { id, bankName, nickname, displayLast4 } = card;
    return tracks.flatMap((track) => {
      const goal = monthlySpendGoal(track, policy, month, now);
      return goal ? [{ ...goal, card: { id, bankName, nickname, displayLast4 } }] : [];
    });
  }).sort((a, b) => Number(b.stage === 'near' || b.stage === 'full') - Number(a.stage === 'near' || a.stage === 'full')
    || Number(b.priority) - Number(a.priority)
    || Number(!!a.annualStatus || a.remaining === 0) - Number(!!b.annualStatus || b.remaining === 0)
    || a.endsOn.localeCompare(b.endsOn) || a.card.id - b.card.id);
  const goalByRule = new Map(spendGoals.map((goal) => [`${goal.card.id}:${goal.ruleId}`, goal]));
  const rows = pairs.map(({ offer, card, state, program }) => {
    const { rule } = offer;
    const tracks = progressByCard.get(card.id)?.tracks ?? [];
    const compatible = program ? tracks.filter(({ rule: track }) => {
      const goal = goalByRule.get(`${card.id}:${track.id}`);
      if (!goal || goal.annual || track.basis !== 'calendar_month' || track.metric !== 'count' || track.count !== 10) return false;
      return !track.cashback || (program === 'tourism' && track.cashback.rate === 1 && track.cashback.cap === 100);
    }) : [];
    // 同卡还有其他十笔活动时，优先匹配配置了同一返现比例和上限的跟踪规则。
    const matched = compatible.filter(({ rule }) => rule.cashback);
    const linked = rule.spendRuleId ? tracks.find((track) => track.rule.id === rule.spendRuleId)
      : matched.length === 1 ? matched[0] : compatible.length === 1 ? compatible[0] : undefined;
    const period = linked && spendPeriodForMonth(linked, month, now);
    const target = linked && goalByRule.get(`${card.id}:${linked.rule.id}`);
    const goal = linked?.rule.metric === 'count' ? linked.rule.count : linked?.rule.amount;
    const entries = transactionsByCard.get(card.id) ?? [];
    const cashback = monthlyCashbackEstimate(rule, entries);
    // 已有规则沿用银行确认的笔数。没有规则时仅派生视图，不写入年费配置或开启新的推送。
    const automatic = !!program && !rule.spendRuleId && !linked;
    const progress = automatic ? {
      goal: 10, byCount: true, basis: 'calendar_month' as const, currency: 'CNY', startsOn: firstDay, endsOn: lastDay,
      bank: null, estimate: entries.length ? entries.filter((item) => estimatedCents(item) > 0).length : null,
    } : goal === undefined ? null : { goal, byCount: linked?.rule.metric === 'count',
      basis: linked?.rule.basis, currency: linked?.rule.currency, startsOn: period?.startsOn, endsOn: period?.endsOn,
      bank: period?.bankCount ?? period?.bankAmount ?? null, estimate: period?.estimatedCount ?? period?.estimatedAmount ?? null };
    const reward = program && progress?.byCount && progress.goal === 10 && progress.basis === 'calendar_month'
      ? monthlyReward(program, card, entries, cashback, lastDate) : null;
    const current = progress?.bank ?? progress?.estimate;
    const ready = target?.ceiling ? target.stage === 'open' : !progress || (current != null ? current >= progress.goal : state?.eligible === true);
    const available = (!linked || !!period) && state?.eligible !== false && state?.status !== 'used' && state?.remaining !== 0
      && (!state?.voucherEndsOn || state.voucherEndsOn >= through) && (!rule.endsOn || rule.endsOn >= through)
      && (!progress?.endsOn || progress.endsOn >= through);
    const spendPriority = available && (automatic ? month === periodOf(now) && current != null && !ready : !!target?.priority);
    return { offerId: offer.id, title: offer.rule.title, card, rule, cashback, reward, progress, automatic,
      linkedGoalId: automatic ? `reward-${offer.id}` : target?.ruleId, spendPriority, hasMonthlyGoal: !!target,
      recommend: month === periodOf(now) && available && ready && cashback !== null && cashback.headroom !== 0,
      reminder: !target?.ceiling && available && (cashback !== null || (state?.favorite && state.reminder === 'month_end')) };
  }).sort((a, b) => Number(b.recommend) - Number(a.recommend) || monthlyUseValue(b.cashback) - monthlyUseValue(a.cashback));

  const hasCredits = ({ cashback, cardCredit }: { cashback: number; cardCredit: number }) => cashback !== 0 || cardCredit !== 0;
  const billCredits = { currencies: monthlyBillRewards.currencies.filter(hasCredits), cards: monthlyBillRewards.cards.filter(hasCredits) };
  const billRewardEntries = [...monthlyBillRewards.rewardEntries, ...neighboringBillRewards]
    .sort((first, second) => second.date.localeCompare(first.date));
  const savingsSummary = summarizeMonthlyBenefitSavings(month, catalog.cards, monthlyBillRewards.cards, savings, billRewardEntries);
  const automaticGoals = rows.flatMap(({ automatic, progress, card, linkedGoalId, reward, spendPriority }) =>
    !automatic || !progress || !reward || !linkedGoalId ? [] : [{
      ...progress, card, ruleId: linkedGoalId, automatic, annual: false, annualStatus: null,
      name: reward.kind === 'up' ? 'UP 成长金兑换' : '文旅卡微信与支付宝返现',
      remaining: progress.estimate === null ? null : Math.max(0, progress.goal - progress.estimate),
      priority: spendPriority, reminder: false,
    }]);
  return { month, through, rows, spendGoals: [...spendGoals, ...automaticGoals], billCredits, billRewardEntries, ...savingsSummary };
}

function monthlyUseValue(cashback: ReturnType<typeof monthlyCashbackEstimate>) {
  return cashback ? Math.min(cashback.rate, cashback.headroom ?? cashback.rate) : 0;
}

export async function saveMonthlyBenefitSaving(offerId: number, cardId: number, month: string, amount: number | null,
  billRewardKeys?: string[] | null) {
  const key = { offerId, cardId, month };
  const where = { offerId_cardId_month: key };
  if (amount === null) {
    await prisma.cardOfferSaving.deleteMany({ where: key });
    return;
  }
  const existing = await prisma.cardOfferSaving.findUnique({ where, select: { offerId: true } });
  if (!existing) {
    const [offer, cards] = await Promise.all([prisma.rewardOffer.findUnique({ where: { id: offerId }, select: { rule: true, review: true } }), rewardCards()]);
    const card = cards.find(({ id }) => id === cardId);
    const rule = readOfferRule(offer?.rule);
    if (offer?.review !== 'ready' || !rule || !card || !appliesToCard(rule, card)) throw new ApiError(400, '请选择这项优惠的适用卡片');
  }
  if (billRewardKeys?.length) {
    const [monthly, neighboring] = await Promise.all([
      loadMonthlyBillRewards(month),
      loadNeighboringBillRewards(month, [cardId]),
    ]);
    const available = new Set([...monthly.rewardEntries, ...neighboring]
      .filter((entry) => canLinkSaving(entry) && entry.cardId === cardId).map(({ key: rewardKey }) => rewardKey));
    if (billRewardKeys.some((rewardKey) => !available.has(rewardKey))) throw new ApiError(400, '账单入账记录已变化，请刷新后重新选择');
  }
  const storedKeys = billRewardKeys == null ? null : JSON.stringify([...new Set(billRewardKeys)]);
  await prisma.$executeRaw`
    INSERT INTO \`CardOfferSaving\` (\`offerId\`, \`cardId\`, \`month\`, \`amount\`, \`billRewardKeys\`)
    VALUES (${offerId}, ${cardId}, ${month}, ${amount}, ${storedKeys})
    ON DUPLICATE KEY UPDATE \`amount\` = ${amount},
      \`billRewardKeys\` = IF(${billRewardKeys !== undefined}, ${storedKeys}, \`billRewardKeys\`)
  `;
}

const yuan = (amount: number) => `¥${amount.toFixed(2)}`;

export async function collectMonthlyBenefitReminder(now = today()) {
  const { year, month } = monthParts(now);
  const lastDay = lastDayOfMonth(year, month);
  if (lastDay - dayOf(now) > 3) return [];
  const summary = await loadMonthlyBenefits(periodOf(now), now);
  const items = summary.rows.filter((row) => row.reminder);
  if (!items.length && !summary.billCredits.currencies.length) return [];
  const recommendations = items.slice(0, 6).map(({ card, title, progress, cashback, recommend, hasMonthlyGoal }) => {
    const current = progress?.bank ?? progress?.estimate ?? null;
    // 月度跟踪的差额由独立的到期提醒发送，权益汇总不再重复催达标。
    const qualification = !hasMonthlyGoal && progress && (current === null ? '达标进度暂无明细'
      : current >= progress.goal ? progress.bank === null ? '账单估算达标' : '银行确认达标'
        : `距离门槛还差 ${progress.byCount ? `${progress.goal - current} 笔` : yuan(progress.goal - current)}`);
    return [card.nickname || `${card.bankName} ${card.displayLast4}`, title, qualification,
      cashback && `估算已累计 ${yuan(cashback.earned)}`,
      recommend && `如有同渠道计划内消费，可优先核对此卡的 ${cashback?.rate}% 权益`,
    ].filter(Boolean).join(' · ');
  });
  const billCredits = summary.billCredits.currencies.map(({ currency, cashback, cardCredit }) =>
    `${currency} 返现 ${cashback.toFixed(2)} · 刷卡金 ${cardCredit.toFixed(2)}`);
  return [{ type: 'monthly_benefits', refId: 1, title: `${month}月信用卡权益进度`,
    body: [...recommendations, ...billCredits, `本月已记录实省 ${yuan(summary.total)}`].join('\n'),
    fireDate: fromYmd(`${summary.month}-${lastDay}`), channelType: 'bark' }];
}
