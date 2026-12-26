import { createHash } from 'node:crypto';
import { transactionReward } from '../bills/transaction-rewards';

export const kinds = ['spend', 'refund', 'transfer', 'repayment', 'reward', 'income', 'advance', 'ignore'] as const;
export type Kind = typeof kinds[number];
export type Movement = {
  key: string; date: string; account: string; type: 'credit' | 'debit'; description: string; amount: number;
};
export type Advance = {
  id: number; date: string; amount: number; expected: number; source: string; description: string;
  received: number; settled?: string; closed?: string; billKey?: string;
};
export type Correction = { kind: Kind; planId?: number; category?: string };
export const digest = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const normal = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s/g, '');
const accountKey = (s: string) => normal(s.split(' · ')[0]);
const tail = (s: string) => accountKey(s).match(/(\d{4})\)?$/)?.[1];
const merchant = (s: string) => normal(s).replace(/^(财付通|支付宝|微信支付|银联支付)/, '')
  .replace(/退款|退货|冲正|撤销|消费|订单尾号\w+|第\d+笔|\d\d:\d\d(:\d\d)?|[\p{P}\p{S}]/gu, '');
// 入库日期已校验为上海日历日。只用日期的 UTC 序号比较间隔，不重复做时区格式化。
const difference = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

export function classify(row: Movement): Kind {
  const s = normal(row.description);
  if (/信用卡.*还款|还信用卡|自动还款|还款|还本|还贷/.test(s)) return 'repayment';
  if (/本人互转|本人转账|本人账户|同名转账|跨行转账|转出|转入|取现|取款|存款|理财|资金划转/.test(s)) return 'transfer';
  if (transactionReward(s, row.amount / 100) || (row.amount < 0 && /红包|补贴|奖励金|优惠金/.test(s))) return 'reward';
  if (row.amount < 0 && /退款|退货|冲正|撤销|退费|原路退/.test(s)) return 'refund';
  if (row.amount < 0) return row.type === 'credit' && !/存入|入账|利息|溢缴款|汇入/.test(s) ? 'refund' : 'income';
  return 'spend';
}
function category(title: string) {
  for (const [name, pattern] of [
    ['餐饮', /餐|美团|外卖|咖啡|饭店|火锅|奶茶/], ['交通', /地铁|公交|出行|加油|停车|铁路|高速|充电/],
    ['购物', /商场|超市|便利店|淘宝|京东|拼多多|商店|商城/], ['旅行', /酒店|机票|航空|携程|旅游/],
    ['生活缴费', /电费|水费|话费|燃气|物业|宽带/], ['医疗', /医院|药房|诊所/], ['金融费用', /年费|利息|手续费/],
  ] as const) if (pattern.test(title)) return name;
  return '其他';
}

type Row = Movement & Correction & {
  manual: boolean; pending: boolean; month: string; candidates: number[]; originalDate?: string;
};
function titleMatches(a: string, b: string) {
  const one = merchant(a), two = merchant(b);
  return one.length >= 2 && two.length >= 2 && (one.includes(two) || two.includes(one));
}

// 先锁定人工选择，再做双向唯一匹配。一个计划不能同时抵消两条消费。
export function reconcile(movements: Movement[], plans: Advance[], changes: Map<string, Correction>) {
  const byAmount = new Map<number, Advance[]>();
  for (const plan of plans) {
    const group = byAmount.get(plan.amount) ?? [];
    group.push(plan);
    byAmount.set(plan.amount, group);
  }
  const used = new Set<number>();
  const rows: Row[] = movements.map(m => {
    const override = changes.get(m.key);
    const kind = override?.kind ?? classify(m);
    const near = m.amount > 0 ? (byAmount.get(m.amount) ?? []).filter(p => difference(p.date, m.date) <= 3) : [];
    const link = near.find(p => p.id === override?.planId && !used.has(p.id));
    if (link) used.add(link.id);
    const stale = !!override?.planId && !link;
    return { ...m, month: m.date.slice(0, 7), kind: stale ? classify(m) : kind, manual: !!override && !stale,
      pending: stale, planId: link?.id, candidates: near.map(p => p.id), category: override?.category || category(m.description) };
  });
  const byId = new Map(plans.map(p => [p.id, p]));
  // 由账单生成的回款计划已有逐笔指纹，同日同商户同金额也按原序号关联。
  for (const row of rows) {
    if (row.manual || row.type !== 'credit') continue;
    const id = row.candidates.find(id => !used.has(id) && 'c' + byId.get(id)?.billKey === row.key);
    if (id) {
      Object.assign(row, { kind: 'advance', planId: id, pending: false });
      used.add(id);
    }
  }
  const proposals = new Map<number, Row[]>();
  for (const row of rows) {
    const unlinked = row.kind === 'advance' && !row.planId;
    if (!unlinked && (row.manual || !['spend','transfer'].includes(row.kind))) continue;
    const possible = row.candidates.map(id => byId.get(id)!).filter(p => !used.has(p.id) &&
      (!p.source || accountKey(p.source) === accountKey(row.account) || (tail(p.source) && tail(p.source) === tail(row.account))));
    if (!possible.length) {
      if (row.kind === 'spend' && /转账|汇款|转款/.test(row.description)) row.pending = true;
      continue;
    }
    row.pending = true;
    const strong = possible.filter(p => {
      const same = !!p.source && accountKey(p.source) === accountKey(row.account);
      const order = p.description.match(/订单尾号([A-Za-z0-9]{6})/)?.[1];
      const sameOrder = !!order && row.description.includes(order);
      return sameOrder || (same && titleMatches(p.description, row.description) && difference(p.date, row.date) <= 1);
    });
    if (strong.length !== 1) continue;
    const id = strong[0].id;
    const group = proposals.get(id) ?? [];
    group.push(row);
    proposals.set(id, group);
  }
  for (const [id, matches] of proposals) {
    if (matches.length !== 1) continue;
    Object.assign(matches[0], { kind: 'advance', planId: id, pending: false });
    used.add(id);
  }

  // 退款按原消费月回冲。多笔同名同额或找不到原单时保留待核对，避免把垫资退款抵扣日常开销。
  const remaining = new Map<string, number>();
  const expenses = new Map<string, Row[]>();
  for (const row of rows) {
    if (row.amount <= 0 || !['spend', 'advance'].includes(row.kind)) continue;
    const key = row.type + accountKey(row.account);
    const group = expenses.get(key) ?? [];
    group.push(row);
    expenses.set(key, group);
    remaining.set(row.key, row.amount);
  }
  for (const row of rows.filter(r => r.kind === 'refund').sort((a, b) => a.date.localeCompare(b.date))) {
    const possible = (expenses.get(row.type + accountKey(row.account)) ?? []).filter(other =>
      other.date <= row.date && difference(other.date, row.date) <= 90 && remaining.get(other.key)! >= -row.amount &&
      titleMatches(other.description, row.description));
    const exact = possible.filter(other => remaining.get(other.key) === -row.amount);
    const original = exact.length === 1 ? exact[0] : possible.length === 1 ? possible[0] : undefined;
    if (!original || original.kind === 'advance' || original.pending) {
      if (!row.manual) { row.pending = true; row.kind = 'ignore'; }
      continue;
    }
    row.month = original.month;
    row.originalDate = original.date;
    row.category = original.category;
    remaining.set(original.key, remaining.get(original.key)! + row.amount);
  }
  return { rows, used };
}

export function spendingReport(months: string[], movements: Movement[], plans: Advance[], changes: Map<string, Correction>) {
  const { rows, used } = reconcile(movements, plans, changes);
  function summary(month: string) {
    const group = rows.filter(r => r.month === month);
    const own = group.filter(r => r.kind === 'spend' || r.kind === 'refund');
    const advances = group.filter(r => r.kind === 'advance');
    const direct = plans.filter(p => !used.has(p.id) && p.date.startsWith(month));
    const uncertain = new Set(group.filter(r => r.pending && ['spend','advance'].includes(r.kind)).flatMap(r => r.candidates));
    const advance = advances.reduce((n, r) => n + r.amount, 0) +
      direct.reduce((n, p) => n + (uncertain.has(p.id) ? 0 : p.amount), 0);
    const losses = plans.filter(p => p.closed?.startsWith(month));
    const loss = losses.reduce((n, p) => n + Math.max(0, p.amount - p.received), 0);
    const realized = plans.reduce((n, p) => n + (p.settled?.startsWith(month) && !p.closed ? p.received - p.amount : 0), 0);
    const paid = advance + own.reduce((n, r) => n + Math.max(0, r.amount), 0);
    const refunds = -own.reduce((n, r) => n + Math.min(0, r.amount), 0);
    const credit = own.reduce((n, r) => n + (r.type === 'credit' ? r.amount : 0), 0);
    return { month, paid, advance, loss, realized, refunds, credit, debit: paid - advance - refunds - credit,
      total: paid - advance - refunds + loss, pending: group.filter(r => r.pending).length,
      creditRows: group.filter(r => r.type === 'credit').length, debitRows: group.filter(r => r.type === 'debit').length };
  }
  const month = months[months.length - 1];
  const selected = rows.filter(r => r.month === month);
  const ids = new Set(selected.flatMap(r => r.candidates));
  return { trend: months.map(summary), rows: selected, plans: plans.filter(p => ids.has(p.id) || p.date.startsWith(month) || p.closed?.startsWith(month))
    .map(({ billKey: _key, ...p }) => ({ ...p, linked: used.has(p.id) })),
    outstanding: plans.reduce((n, p) => n + (p.closed ? 0 : Math.max(0, p.expected - p.received)), 0) };
}
