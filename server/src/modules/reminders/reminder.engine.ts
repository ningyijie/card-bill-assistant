import { Prisma } from '../../generated/prisma/client';
import { prisma } from '../../lib/prisma';
import {
  addDays,
  dayOfMonthClamped,
  dayOf,
  daysBetween,
  formatCn,
  fromYmd,
  lastDayOfMonth,
  monthParts,
  periodOf,
  sameDay,
  shanghaiMidnight,
  today,
  ymd,
} from '../../lib/dates';
import { computeRuleCycle, openMissingCycle } from '../bills/ledger';
import { loadAnnualFeeTracking, needsAnnualFeeAction } from '../bills/annual-fee-tracking';
import { loadSpendTracks, spendStatementDates } from '../bills/card-spend-service';
import { monthlyRuleSettings, monthlySpendGoal } from '../bills/monthly-spend';
import { buildAnnualFeeSpendEligibility, currentStatementPeriod, readSpendRules } from '../bills/card-spend-tracking';
import { occurrenceToView, type CustomOccurrenceLike } from './custom-occurrences';

/** 卡档案的最小结构（便于纯函数测试与复用） */
export interface CardLike {
  id: number;
  bankName: string;
  cardLast4: string;
  statementDay: number;
  dueRule: string; // 'fixed' | 'offset'
  dueDay: number | null;
  dueOffsetDays: number | null;
  remindDaysBefore: number[];
  status: string;
  businessPrimaryId?: number | null;
  /** 年费收取日（每年该月日收取，null=未设置） */
  annualFeeDate?: Date | null;
  annualFeePolicy?: unknown;
}

export interface BillLike {
  id?: number;
  /** 账单归属卡（合并账单的主卡） */
  cardId: number;
  period: string;
  dueDate: Date;
  /** null = 金额未取得 */
  amount?: number | string | { toString(): string } | null;
  minAmount?: number | string | { toString(): string } | null;
  currency: string;
  paidStatus: string;
  /** 已还金额（partial 时有意义；full 时等于应还金额） */
  paidAmount?: number | string | { toString(): string } | null;
  /** 本期年费（正数非退还合计），null=无 */
  annualFeeAmount?: number | string | { toString(): string } | null;
  /** 合并账单共享该账单的其他卡（不含归属卡） */
  linkedCardIds?: number[];
}

/** 某个账期（出账月）的关键日期：有真实账单用账单还款日，否则按规则推算 */
export function computeCycle(card: CardLike, year: number, month: number, bill?: BillLike | null) {
  const ruleCycle = computeRuleCycle(card, year, month);
  const statementDate = ruleCycle.statementDate;
  const dueDate = bill ? shanghaiMidnight(bill.dueDate) : ruleCycle.dueDate;
  return { period: periodOf(statementDate), statementDate, dueDate, hasBill: !!bill, bill: bill ?? null };
}

/** 卡在 today 应触发的提醒事件（含结构化字段，供前端快速标记还款） */
export interface CardEvent {
  type: 'card_due' | 'card_statement' | 'card_fee';
  /** 通知去重与业务定位：真实账单用 Bill.id，未取得账单与年费事件用负卡片 ID。 */
  refId: number;
  cardId: number;
  bankName: string;
  cardLast4: string;
  /** 相关账期（card_fee 为年费计入的账期） */
  period: string | null;
  title: string;
  body: string;
  barkBody?: string;
  /** 触发日（today） */
  fireDate: Date;
  /** 该期还款日（card_fee 为前一期账单还款日） */
  dueDate: Date | null;
  billId: number | null;
  hasBill: boolean;
  amount: number | null;
  minAmount: number | null;
  currency: string | null;
  paidStatus: string | null;
  /** 已还金额（partial 时有意义；full 时等于应还金额） */
  paidAmount: number | null;
  /** 合并账单共享卡数（含主卡，1=普通账单） */
  linkedCount: number;
}

/** 提醒文案统一携带币种代码，避免 ¥ 在人民币与日元之间产生歧义。 */
function money(currency: string, amount: number): string {
  const code = currency.toUpperCase();
  const symbol = code === 'CNY' ? '¥' : code === 'USD' ? '$' : code === 'EUR' ? '€' : code === 'GBP' ? '£' : '';
  const fractionDigits = code === 'JPY' || code === 'KRW' ? 0 : 2;
  const value = new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(amount);
  return symbol ? `${code} ${symbol}${value}` : `${code} ${value}`;
}

/**
 * 年费收取时间表：下一次年费日、计入账期、前一期账期与其还款日。
 * 预提醒只保留到年费日前一天；当天即顺延至下一年，不因账单尚未收到而继续提醒。
 * 该期账单已出也顺延至下一年，实际收取的年费由账单提醒独立处理。
 * 提醒锚点仍为前一期账单还款日；只有锚点早于年费日时才可能触发当次推送。
 */
export function annualFeeSchedule(
  card: CardLike,
  bills: BillLike[],
  today: Date,
): { feeDate: Date; feePeriod: string; feeStatement: Date; prevPeriod: string; prevDue: Date } | null {
  const policy = card.annualFeePolicy;
  if (!card.annualFeeDate || (policy && typeof policy === 'object' && 'charge' in policy && policy.charge === 'free')) return null;
  const anchor = ymd(shanghaiMidnight(card.annualFeeDate));
  const feeMonth = Number(anchor.slice(5, 7));
  const feeDay = Number(anchor.slice(8, 10));
  const currentDay = shanghaiMidnight(today);
  const { year: ty } = monthParts(currentDay);
  const candidates = [ty, ty + 1].map(year => dayOfMonthClamped(year, feeMonth, feeDay));

  for (const feeDate of candidates) {
    if (feeDate <= currentDay) continue;
    // 年费落入的账期：年费日之后（含当天）最近的出账日所在月
    const feeOnOrBeforeStatement = dayOf(feeDate) <= card.statementDay;
    const feePeriodParts = feeOnOrBeforeStatement ? monthParts(feeDate) : monthParts(feeDate, 1);
    const feePeriod = `${feePeriodParts.year}-${String(feePeriodParts.month).padStart(2, '0')}`;
    // 年费账单已出则该次不再提示，顺延候选
    if (bills.some((b) => b.period === feePeriod)) continue;
    const feeStatement = computeCycle(card, feePeriodParts.year, feePeriodParts.month, null).statementDate;

    // 前一期账单及其还款日（提醒锚点）
    const prev = monthParts(feeDate, feeOnOrBeforeStatement ? -1 : 0);
    const prevPeriod = `${prev.year}-${String(prev.month).padStart(2, '0')}`;
    const prevBill = bills.find((b) => b.period === prevPeriod) ?? null;
    const prevDue = prevBill ? shanghaiMidnight(prevBill.dueDate) : computeCycle(card, prev.year, prev.month, null).dueDate;
    return { feeDate, feePeriod, feeStatement, prevPeriod, prevDue };
  }
  return null;
}

export function collectCardEvents(
  card: CardLike,
  bills: BillLike[],
  today: Date,
  /** 全体活跃卡 id（合并账单归属卡不活跃时由关联卡兜底提醒；缺省视为归属卡活跃） */
  activeCardIds?: Set<number>,
): CardEvent[] {
  const events: CardEvent[] = [];
  if (card.status !== 'active') return events;

  /** 合并账单归属其他卡且该卡活跃时跳过（避免同一账单重复提醒），返回 true 表示跳过 */
  const ownedByOtherActive = (bill: BillLike): boolean =>
    bill.cardId !== card.id && (activeCardIds == null || activeCardIds.has(bill.cardId));
  const openMissing = openMissingCycle(card, today);

  if (card.businessPrimaryId == null) for (const offset of [-1, 0, 1]) {
    const { year, month } = monthParts(today, offset);
    const period = `${year}-${String(month).padStart(2, '0')}`;
    const periodBills = bills.filter((bill) => bill.period === period);
    const candidates: Array<BillLike | null> = periodBills.length > 0 ? periodBills : [null];
    for (const bill of candidates) {
    if (bill && ownedByOtherActive(bill)) continue; // 主卡已提醒该账单
    const cycle = computeCycle(card, year, month, bill);
    // 无真实账单时，还款催缴只走台账允许的上一期未取得占位；出账日当天提醒仍保留
    const allowMissingDue = openMissing != null && openMissing.period === period;
    // 年费附加提示：本期账单检测到正数非退还年费时追加
    const annualFee = bill?.annualFeeAmount != null ? Number(bill.annualFeeAmount) : null;
    const annualFeeText = annualFee != null && annualFee > 0 && bill
      ? `，含年费 ${money(bill.currency, annualFee)}`
      : '';
    const linkedCount = bill ? 1 + (bill.linkedCardIds?.length ?? 0) : 1;
    const amountText =
      bill == null
        ? '未取得账单'
        : bill.amount != null && Number(bill.amount) === 0
          ? '本期无需还款'
          : bill.amount != null
            ? `应还 ${money(bill.currency, Number(bill.amount))}`
            : '账单金额未取得';
    // 部分已还时补充已还/剩余金额（账单未结清，提醒继续）
    const paidAmt = bill?.paidAmount != null ? Number(bill.paidAmount) : null;
    const partialText =
      bill != null && bill.paidStatus === 'partial' && bill.amount != null
        ? `（已还 ${money(bill.currency, paidAmt ?? 0)}，剩 ${money(bill.currency, Math.max(0, Number(bill.amount) - (paidAmt ?? 0))) }）`
        : '';
    const minText =
      bill?.minAmount != null && bill.amount != null ? `（最低 ${money(bill.currency, Number(bill.minAmount))}）` : '';

    const barkAmounts = [amountText + annualFeeText, partialText, minText].filter(Boolean).join('\n');
    // 出账提醒：出账日当天（有账单给摘要，没账单给警示）
    if (sameDay(today, cycle.statementDate)) {
      events.push({
        type: 'card_statement',
        refId: bill?.id ?? -card.id,
        cardId: card.id,
        bankName: card.bankName,
        cardLast4: card.cardLast4,
        period,
        title: '账单出账提醒',
        barkBody: bill ? barkAmounts + '\n' + period + ' 账单 · ' + formatCn(cycle.dueDate) + ' 还款' : '今日出账，暂未取得账单。',
        body: bill
          ? `${card.bankName}（${card.cardLast4}）${period}账单已出：${amountText}${partialText}${minText}${annualFeeText}，还款日 ${formatCn(cycle.dueDate)}`
          : `${card.bankName}（${card.cardLast4}）今日出账`,
        fireDate: today,
        dueDate: cycle.dueDate,
        billId: bill?.id ?? null,
        hasBill: !!bill,
        amount: bill?.amount != null ? Number(bill.amount) : null,
        minAmount: bill?.minAmount != null ? Number(bill.minAmount) : null,
        currency: bill?.currency ?? null,
        paidStatus: bill?.paidStatus ?? null,
        paidAmount: bill?.paidAmount != null ? Number(bill.paidAmount) : null,
        linkedCount,
      });
    }

    // 还款提醒：今天 ∈ {还款日 - N}
    const daysToDue = daysBetween(today, cycle.dueDate);
    if (card.remindDaysBefore.includes(daysToDue)) {
      // 该期账单已标记还清则不再催还；无账单则仅催台账允许的未取得期
      if (bill && bill.paidStatus === 'paid') continue;
      if (!bill && !allowMissingDue) continue;
      events.push({
        type: 'card_due',
        refId: bill?.id ?? -card.id,
        cardId: card.id,
        bankName: card.bankName,
        cardLast4: card.cardLast4,
        period,
        title: '还款提醒',
        barkBody: barkAmounts + '\n' + period + ' 账单 · ' + (daysToDue === 0 ? '今日到期' : '还有 ' + daysToDue + ' 天到期'),
        body:
          daysToDue === 0
            ? `${card.bankName}（${card.cardLast4}）今天还款日！${amountText}${partialText}${minText}${annualFeeText}`
            : `${card.bankName}（${card.cardLast4}）还款日 ${formatCn(cycle.dueDate)}，还有 ${daysToDue} 天，${amountText}${partialText}${minText}${annualFeeText}`,
        fireDate: today,
        dueDate: cycle.dueDate,
        billId: bill?.id ?? null,
        hasBill: !!bill,
        amount: bill?.amount != null ? Number(bill.amount) : null,
        minAmount: bill?.minAmount != null ? Number(bill.minAmount) : null,
        currency: bill?.currency ?? null,
        paidStatus: bill?.paidStatus ?? null,
        paidAmount: bill?.paidAmount != null ? Number(bill.paidAmount) : null,
        linkedCount,
      });
    }
    }
  }

  // 年费提醒：前一期账单还款日提示"年费即将出账"
  const fee = annualFeeSchedule(card, bills, today);
  if (fee && daysBetween(today, fee.prevDue) === 0) {
    events.push({
      type: 'card_fee',
      refId: -card.id,
      cardId: card.id,
      bankName: card.bankName,
      cardLast4: card.cardLast4,
      period: fee.feePeriod,
      title: '年费提醒',
      barkBody: ymd(fee.feeDate) + ' 收取年费\n计入 ' + fee.feePeriod + ' 账单',
      body: `${card.bankName}（${card.cardLast4}）年费即将出账：${ymd(fee.feeDate)} 收取，将计入 ${fee.feePeriod} 账单`,
      fireDate: today,
      dueDate: fee.prevDue,
      billId: null,
      hasBill: false,
      amount: null,
      minAmount: null,
      currency: null,
      paidStatus: null,
      paidAmount: null,
      linkedCount: 1,
    });
  }
  return events;
}

export interface CustomEvent {
  type: 'custom';
  refId: number;
  occurrenceId: number;
  businessType: string;
  title: string;
  body: string;
  fireDate: Date;
  targetDate: Date;
  amount: number | null;
}

export function collectCustomEvents(occurrence: CustomOccurrenceLike, now: Date, reminderEnabled = true): CustomEvent[] {
  if (!reminderEnabled || occurrence.status !== 'open' || occurrence.suspended) return [];
  const diff = daysBetween(now, occurrence.targetDate);
  if (!occurrence.daysBefore.includes(diff)) return [];
  const dateText = diff === 0 ? '今天' : `${formatCn(occurrence.targetDate)}，还有 ${diff} 天`;
  const amountText =
    occurrence.businessType === 'fixed_bill' && occurrence.amount != null
      ? `，金额 ${money('CNY', occurrence.amount)}`
      : '';
  return [{
    type: 'custom',
    refId: occurrence.id,
    occurrenceId: occurrence.id,
    businessType: occurrence.businessType,
    title: occurrence.name,
    body: `${dateText}${amountText}${occurrence.note ? `，${occurrence.note}` : ''}`,
    fireDate: now,
    targetDate: occurrence.targetDate,
    amount: occurrence.amount,
  }];
}

// ============ 即将到期视图（仪表盘/提醒页共用） ============

export interface UpcomingItem {
  /** 前端列表稳定唯一键：卡事项按卡/账期/类型，自定义事项按提醒/日期 */
  sourceKey: string;
  date: string; // YYYY-MM-DD
  type: 'due' | 'statement' | 'custom' | 'fee';
  title: string;
  detail: string;
  amount: number | null;
  minAmount: number | null;
  /** 本期年费（正数非退还合计，来自账单事实），null=无 */
  annualFeeAmount: number | null;
  currency: string | null;
  /** 是否已结清（null=无账单） */
  paid: boolean | null;
  /** 三态还款状态：'unpaid' | 'partial' | 'paid'（null=无账单） */
  paidStatus: string | null;
  /** 已还金额（partial 时有意义；full 时等于应还金额） */
  paidAmount: number | null;
  daysLeft: number;
  hasBill: boolean;
  cardId?: number;
  billId?: number | null;
  period?: string | null;
  customOccurrenceId?: number | null;
  customBusinessType?: string | null;
  customAction?: 'complete' | 'pay' | null;
  actionable?: boolean;
  /** 合并账单共享卡数（含主卡，1=普通账单） */
  linkedCount?: number;
}

export function collectUpcoming(
  cards: CardLike[],
  billsByCard: Map<number, BillLike[]>,
  customOccurrences: CustomOccurrenceLike[],
  today: Date,
  days = 30,
  businessDay: Date = today,
): UpcomingItem[] {
  const items: UpcomingItem[] = [];
  const horizon = addDays(today, days);
  const statusOf = new Map(cards.map((c) => [c.id, c.status] as const));

  for (const card of cards) {
    if (card.status !== 'active') continue;
    const bills = billsByCard.get(card.id) ?? [];
    if (card.businessPrimaryId == null) for (let offset = -1; offset <= 2; offset++) {
      const { year, month } = monthParts(today, offset);
      const period = `${year}-${String(month).padStart(2, '0')}`;
      const periodBills = bills.filter((bill) => bill.period === period);
      const candidateBills: Array<BillLike | null> = periodBills.length > 0 ? periodBills : [null];
      for (const bill of candidateBills) {
      // 合并账单归属其他卡且该卡活跃时跳过（主卡视图已含该账单）
      if (bill && bill.cardId !== card.id && statusOf.get(bill.cardId) === 'active') continue;
      const cycle = computeCycle(card, year, month, bill);
      const linkedCount = bill ? 1 + (bill.linkedCardIds?.length ?? 0) : 1;
      const openMissing = openMissingCycle(card, today);

      if (cycle.statementDate >= today && cycle.statementDate <= horizon) {
        items.push({
          sourceKey: bill ? `bill:${bill.id}:statement` : `card:${card.id}:${period}:statement`,
          date: ymd(cycle.statementDate),
          type: 'statement',
          title: `${card.bankName}（${card.cardLast4}）出账日`,
          detail: bill ? '账单已出' : '',
          amount: bill?.amount != null ? Number(bill.amount) : null,
          minAmount: bill?.minAmount != null ? Number(bill.minAmount) : null,
          annualFeeAmount: bill?.annualFeeAmount != null ? Number(bill.annualFeeAmount) : null,
          currency: bill?.currency ?? null,
          paid: null,
          paidStatus: null,
          paidAmount: null,
          daysLeft: daysBetween(today, cycle.statementDate),
          hasBill: !!bill,
          cardId: card.id,
          billId: bill?.id ?? null,
          period,
          linkedCount,
        });
      }
      const allowMissingDue = bill != null || (openMissing != null && openMissing.period === period);
      if (allowMissingDue && cycle.dueDate >= today && cycle.dueDate <= horizon && !(bill && bill.paidStatus === 'paid')) {
        items.push({
          sourceKey: bill ? `bill:${bill.id}:due` : `card:${card.id}:${period}:due`,
          date: ymd(cycle.dueDate),
          type: 'due',
          title: `${card.bankName}（${card.cardLast4}）还款日`,
          detail: bill ? '' : '未取得账单',
          amount: bill?.amount != null ? Number(bill.amount) : null,
          minAmount: bill?.minAmount != null ? Number(bill.minAmount) : null,
          annualFeeAmount: bill?.annualFeeAmount != null ? Number(bill.annualFeeAmount) : null,
          currency: bill?.currency ?? null,
          paid: bill ? bill.paidStatus === 'paid' : null,
          paidStatus: bill?.paidStatus ?? null,
          paidAmount: bill?.paidAmount != null ? Number(bill.paidAmount) : null,
          daysLeft: daysBetween(today, cycle.dueDate),
          hasBill: !!bill,
          cardId: card.id,
          billId: bill?.id ?? null,
          period,
          linkedCount,
        });
      }
      }
    }

    // 年费预提醒仅保留到年费日前一天：锚点未到挂锚点日，锚点已过挂预计出账日。
    // 到了年费日，annualFeeSchedule 会顺延至下一年，不再保留本次预提醒。
    const fee = annualFeeSchedule(card, bills, today);
    if (fee) {
      const feePending = fee.prevDue < today;
      if (feePending || fee.prevDue <= horizon) {
        const feeDate = feePending ? fee.feeStatement : fee.prevDue;
        items.push({
          sourceKey: `card:${card.id}:${fee.feePeriod}:fee`,
          date: ymd(feeDate),
          type: 'fee',
          title: `${card.bankName}（${card.cardLast4}）年费即将出账`,
          detail: `${ymd(fee.feeDate)} 收取，计入 ${fee.feePeriod} 账单`,
          amount: null,
          minAmount: null,
          annualFeeAmount: null,
          currency: null,
          paid: null,
          paidStatus: null,
          paidAmount: null,
          daysLeft: daysBetween(today, feeDate),
          hasBill: false,
          cardId: card.id,
          billId: null,
          period: fee.feePeriod,
          linkedCount: 1,
        });
      }
    }
  }

  for (const row of customOccurrences) {
    if (row.reminderId == null || row.status !== 'open' || row.suspended || row.targetDate < today || row.targetDate > horizon) continue;
    const actionable = row.availableDate <= businessDay;
    const isBill = row.businessType !== 'general';
    items.push({
      sourceKey: `custom:${row.reminderId}:${ymd(row.targetDate)}`,
      date: ymd(row.targetDate), type: 'custom', title: row.name, detail: row.note || '',
      amount: row.amount, minAmount: null, annualFeeAmount: null, currency: isBill ? 'CNY' : null,
      paid: isBill ? false : null, paidStatus: isBill && actionable ? 'unpaid' : null,
      paidAmount: null, daysLeft: daysBetween(today, row.targetDate),
      hasBill: isBill && actionable, customOccurrenceId: actionable ? row.id : null,
      customBusinessType: row.businessType, customAction: isBill ? 'pay' : 'complete', actionable,
    });
  }

  return items.sort((a, b) => (a.date === b.date ? orderOf(a.type) - orderOf(b.type) : a.date < b.date ? -1 : 1));
}

function orderOf(type: UpcomingItem['type']): number {
  return type === 'due' ? 0 : type === 'fee' ? 1 : type === 'statement' ? 2 : 3;
}

// ============ 账单行 → 每卡可见账单（含合并账单关联） ============

/** 含 BillCard 关联的账单行（prisma include cards 后的形状） */
export interface BillRowWithLinks {
  id: number;
  cardId: number;
  period: string;
  dueDate: Date;
  amount: unknown;
  minAmount: unknown;
  currency: string;
  paidStatus: string;
  paidAmount: unknown;
  annualFeeAmount: unknown;
  cards?: Array<{ cardId: number }>;
}

/**
 * 账单行按卡分桶：归属卡 + 合并账单关联卡均可见该账单。
 * 关联卡视角下 bill.cardId 为归属卡 id，由引擎决定是否让归属卡唯一提醒。
 */
export function buildBillsByCard(billRows: BillRowWithLinks[]): Map<number, BillLike[]> {
  const map = new Map<number, BillLike[]>();
  const push = (cardId: number, like: BillLike) => {
    const list = map.get(cardId) ?? [];
    list.push(like);
    map.set(cardId, list);
  };
  for (const b of billRows) {
    const linkedCardIds = (b.cards ?? []).map((bc) => bc.cardId).filter((id) => id !== b.cardId);
    const like: BillLike = {
      id: b.id,
      cardId: b.cardId,
      period: b.period,
      dueDate: b.dueDate,
      amount: b.amount == null ? null : Number(b.amount),
      minAmount: b.minAmount == null ? null : Number(b.minAmount),
      currency: b.currency,
      paidStatus: b.paidStatus,
      paidAmount: b.paidAmount == null ? null : Number(b.paidAmount),
      annualFeeAmount: b.annualFeeAmount == null ? null : Number(b.annualFeeAmount),
      linkedCardIds,
    };
    push(b.cardId, like);
    for (const cid of linkedCardIds) push(cid, like);
  }
  return map;
}

// ============ 每日提醒事件汇总（由通用通知渠道调度器发送并防重） ============

export async function collectTodayEvents() {
  const now = today();
  const cards = await prisma.card.findMany({ where: { status: 'active', hidden: false } });
  const periods = [-1, 0, 1].map((o) => {
    const { year, month } = monthParts(now, o);
    return `${year}-${String(month).padStart(2, '0')}`;
  });
  const billRows = await prisma.bill.findMany({
    // 隐藏卡的历史账单仍可在账单页展示，但不再作为未来提醒或推送的归属来源。
    where: { period: { in: periods }, card: { hidden: false } },
    include: { cards: { select: { cardId: true } } },
  });
  const billsByCard = buildBillsByCard(billRows);

  const activeCardIds = new Set(cards.filter((c) => c.status === 'active').map((c) => c.id));
  const cardEvents = cards.flatMap((c) =>
    collectCardEvents(
      { ...c, remindDaysBefore: (c.remindDaysBefore as number[]) ?? [3, 1, 0] },
      billsByCard.get(c.id) ?? [],
      now,
      activeCardIds,
    ),
  );

  const occurrences = await prisma.customReminderOccurrence.findMany({
    where: { status: 'open', suspended: false, availableDate: { lte: now }, reminder: { enabled: true } },
    include: { reminder: { select: { enabled: true, endDate: true } } },
  });
  const customEvents = occurrences
    .filter((occurrence) => !occurrence.reminder?.endDate || occurrence.targetDate <= occurrence.reminder.endDate)
    .flatMap((occurrence) => collectCustomEvents(occurrenceToView(occurrence), now, occurrence.reminder?.enabled ?? false));

  return { now, cardEvents, customEvents };
}

export async function collectAnnualFeeReminderEvents(now: Date = today()) {
  const annualFeeTracking = await loadAnnualFeeTracking();
  const annualFeeActionsByBill = new Map<number, { period: string; actions: string[] }>();
  for (const row of annualFeeTracking.filter(needsAnnualFeeAction)) {
    const age = daysBetween(fromYmd(row.date), now);
    // 历史补录仍可在页面处理，推送只覆盖近期扣费。
    if (age < 0 || age > 62) continue;
    const group = annualFeeActionsByBill.get(row.billId) ?? { period: row.period, actions: [] };
    const fee = row.refundAmount > 0
      ? `已抵扣或退回年费 ${money(row.currency, row.refundAmount)}，剩余 ${money(row.currency, row.remainingAmount)}`
      : `已扣年费 ${money(row.currency, row.amount)}`;
    group.actions.push(`${row.bankName}（${row.cardLast4}）${fee}，${row.status === 'apply' ? '请申请减免' : '请核对能否申请减免'}`);
    annualFeeActionsByBill.set(row.billId, group);
  }
  return [...annualFeeActionsByBill].map(([refId, { period, actions }]) => ({
    type: 'annual_fee_apply',
    refId,
    // 此类通知按账单去重，发送失败可跨日重试。
    fireDate: fromYmd(`${period}-01`),
    title: '年费减免待处理',
    body: actions.join('\n'),
  }));
}

type AnnualFeeEligibility = NonNullable<ReturnType<typeof buildAnnualFeeSpendEligibility>>;

function annualFeePointsAdvice(points: AnnualFeeEligibility['points']): string | null {
  if (!points) return null;
  if (points.expired) return '积分兑换已截止。';
  if (points.met) return '积分已足够抵扣，请在银行 App 核对并按规定办理。';
  if (points.remaining !== null) return `积分抵扣还差 ${points.remaining.toLocaleString('zh-CN')} 积分。`;
  return '可在银行 App 核对积分余额和抵扣条件。';
}

export async function collectCardSpendReminderEvents(now: Date = today(), ceilingsOnly = false) {
  const { year, month } = monthParts(now);
  const nearMonthEnd = lastDayOfMonth(year, month) - dayOf(now) <= 3;
  const through = ymd(addDays(now, 3));
  const monthKey = periodOf(now);
  const cards = await prisma.card.findMany({
    where: { hidden: false, status: 'active', annualFeePolicy: { not: Prisma.AnyNull } },
    select: { id: true, bankName: true, nickname: true, cardLast4: true, annualFeePolicy: true, statementDay: true,
      businessPrimaryId: true, businessPrimary: { select: { statementDay: true } } },
    orderBy: { id: 'asc' },
  });
  const events: { type: string; refId: number; title: string; body: string; fireDate: Date }[] = [];
  for (const card of cards) {
    const policy = card.annualFeePolicy;
    const rules = readSpendRules(policy).filter((rule) => rule.basis !== 'date_range'
      && monthlyRuleSettings(rule, policy).reminder && (rule.ceiling || (!ceilingsOnly && (nearMonthEnd || rule.basis === 'statement_month'))));
    if (!rules.length) continue;
    try {
      // 账单日可能跨月或临时调整。只在进入提醒窗口后读取交易明细。
      const dates = rules.some((rule) => rule.basis === 'statement_month')
        ? await spendStatementDates(card.id, card.businessPrimaryId) : new Map<string, Date>();
      const statement = currentStatementPeriod(now, card.businessPrimary?.statementDay ?? card.statementDay, dates);
      const due = rules.filter((rule) => {
        const billing = rule.basis === 'statement_month';
        const label = billing ? statement.label : monthKey;
        return (rule.ceiling || !billing || statement.endsOn <= through) && rule.start <= label && (!rule.end || rule.end >= label);
      });
      const tracks = await loadSpendTracks(card, due, now, dates);
      for (const track of tracks) {
        const goal = monthlySpendGoal(track, policy, monthKey, now);
        if (!goal) continue;
        if (goal.ceiling) {
          const { stage, balance, ceiling, label, ruleId, currency } = goal;
          if (balance === null || !stage || stage === 'open' || (stage === 'full' && !ceiling.notifyFull)) continue;
          const full = stage === 'full';
          const info = !ceiling.showAmounts ? '' : balance < 0 ? '，已超出 ' + money(currency, -balance)
            : '，剩余 ' + money(currency, balance);
          events.push({
            type: 'cap_' + (goal.basis === 'statement_month' ? 's_' : 'm_') + ruleId + '_' + stage,
            refId: card.id, fireDate: fromYmd(label + '-01'),
            title: (card.nickname || card.bankName) + (full ? ' · 奖励已到参考上限' : ' · 奖励接近上限'),
            body: [ceiling.showAmounts ? '尾号 ' + card.cardLast4 + ' · ' : '', goal.name, ' · ',
              goal.bank == null ? '账单估算' : '银行确认', full ? '已到上限' : '已达 ' + ceiling.warnAt + '%',
              info, '。仅限本项奖励，', full ? '后续消费可比较其他卡。' : '下笔消费前请核对剩余空间。'].join(''),
          });
          continue;
        }
        if (goal.endsOn > through || (!goal.annual && goal.remaining === 0)) continue;
        const { bank, estimate, remaining, currency, annual, label, endsOn } = goal;
        const format = (value: number) => goal.byCount ? `${value} 笔` : money(currency, value);
        const target = format(goal.goal);
        const known = bank ?? estimate;
        const billing = goal.basis === 'statement_month';
        const period = billing ? '本账单月' : '本月';
        const progress = known === null || remaining === null
          ? `${period}进度待核对，目标 ${target}。`
          : `${period}${bank === null ? '账单估算' : '银行确认'} ${format(known)}，目标 ${target}，${remaining === 0 ? '已达标' : `还差 ${format(remaining)}`}。`;
        const eligibility = annual ? buildAnnualFeeSpendEligibility(policy, tracks, now) : null;
        const spend = eligibility?.spend;
        const streak = spend && `账单估算最长连续 ${spend.estimated}/${spend.required} 个月${spend.estimated >= spend.required ? '，估算已达标' : ''}。`
          + `银行确认最长连续 ${spend.confirmed}/${spend.required} 个月。`;
        let advice = `请在银行 App 核对${period}有效消费。`;
        if (spend?.met) advice = '连续消费条件已满足，可核对年费减免是否需要办理。';
        else if (goal.priority) advice = '如有计划内消费，可优先用这张卡，请先核对银行有效消费。';
        else if (eligibility?.points?.met) advice = '';
        else if (goal.annualStatus) advice = '请在银行 App 核对连续消费及年费减免进度。';
        else if (remaining === 0 && bank !== null) advice = `${period}已计入连续达标，请按规则跟踪后续月份。`;
        const name = [card.bankName, card.nickname, `尾号 ${card.cardLast4}`].filter(Boolean).join(' · ');
        events.push({
          type: annual ? 'annual_fee_spend' : `monthly_spend_${goal.ruleId}`,
          refId: card.id, fireDate: fromYmd(`${label}-01`),
          title: annual ? `${Number(label.slice(5))}月年费减免消费进度` : `${goal.name} · ${goal.priority ? '优先用卡' : '进度待核对'}`,
          body: [name, `${billing ? '账单月' : '自然月'} ${goal.startsOn} 至 ${endsOn}`, progress, streak, advice,
            annualFeePointsAdvice(eligibility?.points ?? null)].filter(Boolean).join('\n'),
        });
      }
    } catch {
      console.error(`[job] 卡片 ${card.id} 的消费进度读取失败`);
    }
  }
  return events;
}
