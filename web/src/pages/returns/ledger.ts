import dayjs from 'dayjs';
import { formatMoney } from '../../lib/money';

export type Kind = 'plans' | 'receipts';
interface Entry {
  id: number; date: string; amount: number; description: string; destination: string;
}
export interface Plan extends Entry {
  source: string; expected: number; due: string; notify: boolean;
  fromBill?: boolean;
}
export interface Receipt extends Entry {
  allocations: { planId: number; amount: number }[];
}
export const defaultDays = 10;
export const defaultWindow = 7;
export function dayOffset(date: string, due: string) {
  return (Date.parse(date + 'T00:00:00Z') - Date.parse(due + 'T00:00:00Z')) / 86400000;
}
export const reviewIncome = (s: string) => /工资|薪酬|结息|利息|理财|赎回|退款|退货|冲正|撤销|红包|返现|贷款发放|代发/.test(normal(s));
export interface ReturnRule { id: number; keyword: string; days: number; destination: string; billFrom: string | null }
export interface Ledger { today: string; plans: Plan[]; receipts: Receipt[]; rules?: ReturnRule[] }
export type Draft = Omit<Entry, 'id'> & {
  source: string; expected?: number; due?: string; notify: boolean; planIds?: number[]; destinationEdited?: boolean; screenshot?: number;
  unitPrice?: number;
};
export type Editor = { kind: Kind; id?: number; draft: Draft };
export const money = (value: number) => formatMoney(value / 100);
export const normal = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase();
export function matchTitle(description: string, rules: ReturnRule[] = []) {
  const title = normal(description);
  let best: ReturnRule | undefined;
  for (const rule of rules) {
    const key = normal(rule.keyword);
    if (key && title.includes(key) && (!best || key.length > normal(best.keyword).length)) best = rule;
  }
  return best;
}
export const dueOn = (row: Draft, days: number) => row.due ?? (row.date ? dayjs(row.date).add(days, 'day').format('YYYY-MM-DD') : '');
export const blank = (date: string, destination = ''): Draft => ({ date, description: '', amount: 0, destination, source: '', notify: true });

export function balances(data: Ledger, omitReceipt?: number) {
  const paid = new Map<number, number>();
  for (const receipt of data.receipts) {
    if (receipt.id === omitReceipt) continue;
    for (const { planId, amount } of receipt.allocations) paid.set(planId, (paid.get(planId) ?? 0) + amount);
  }
  return data.plans.map(plan => {
    const received = paid.get(plan.id) ?? 0;
    const left = plan.expected - received;
    const overdue = left > 0 && plan.due < data.today;
    const due = left > 0 && plan.due === data.today;
    return { ...plan, received, left, overdue, dueToday: due,
      status: !left ? '已收齐' : overdue ? '逾期 ' + dayjs(data.today).diff(plan.due, 'day') + ' 天' : due ? '今日到期' : received ? '部分到账' : '待回款' };
  });
}

export function totals(rows: ReturnType<typeof balances>) {
  return rows.reduce((sum, p) => ({
    spent: sum.spent + p.amount, expected: sum.expected + p.expected,
    received: sum.received + p.received, left: sum.left + p.left,
    overdue: sum.overdue + (p.overdue ? p.left : 0), due: sum.due + (p.dueToday ? p.left : 0),
  }), { spent: 0, expected: 0, received: 0, left: 0, overdue: 0, due: 0 });
}

export function identity(row: Omit<Entry, 'id'>, kind: Kind) {
  return JSON.stringify([row.date, row.amount, normal(row.destination), normal(row.description),
    kind === 'plans' && 'source' in row ? normal(String(row.source)) : '']);
}

// 在核对界面按顺序预占余额，批量导入时后续流水不能重复核销。
export function preview(data: Ledger, editor: Editor, rows: Draft[], days: number) {
  const { kind, id } = editor;
  const receipts = kind === 'receipts';
  const seen = new Set(data[kind].filter(row => row.id !== id).map(row => identity(row, kind)));
  const plans = balances(data, receipts ? id : undefined);
  return rows.map(row => {
    const rule = !receipts ? matchTitle(row.description, data.rules) : undefined;
    const destination = id || row.destinationEdited ? row.destination : row.destination || rule?.destination || '';
    const account = normal(destination);
    const key = identity({ ...row, destination }, kind);
    const duplicate = seen.has(key);
    seen.add(key);
    const candidates = receipts ? plans.filter(p => p.left > 0 && p.date <= row.date &&
      (!account || !p.destination || normal(p.destination) === account))
      .map(p => ({ ...p })) : [];
    const exact = candidates.filter(p => p.left === row.amount);
    const auto = !duplicate && row.planIds === undefined && exact.length === 1 &&
      !!account && normal(exact[0].destination) === account && !reviewIncome(row.description) &&
      Math.abs(dayOffset(row.date, exact[0].due)) <= defaultWindow &&
      !rows.some(other => other !== row && other.planIds === undefined && other.date >= exact[0].date &&
        normal(other.destination) === normal(row.destination) && other.amount === row.amount && identity(other, kind) !== key);
    const planIds = row.planIds ?? (auto ? [exact[0].id] : []);
    const selected = candidates.filter(p => planIds.includes(p.id));
    const sum = selected.reduce((n, p) => n + p.left, 0);
    const due = dueOn(row, rule?.days ?? days);
    const expected = row.expected ?? row.amount;
    const error = !row.date || row.date > data.today ? '请核对交易日期'
      : !row.description.trim() ? '请填写交易摘要'
      : !row.amount ? '请填写交易金额'
      : !receipts && (!expected || !due || due < row.date) ? '请核对应回金额和日期'
      : selected.length !== planIds.length ? '所选消费已不可用，请重新匹配'
      : selected.length > 1 && new Set(selected.map(p => normal(p.destination)).filter(Boolean)).size > 1 ? '收款卡不同，不能合并匹配'
      : selected.length > 1 && sum !== row.amount ? '合并回款需等于所选待收合计 ' + money(sum)
      : selected.length === 1 && sum < row.amount ? '回款超过所选待收，请核对金额或选择多笔' : '';
    if (!duplicate && !error) for (const p of plans) {
      if (planIds.includes(p.id)) p.left -= selected.length === 1 ? row.amount : p.left;
    }
    return { duplicate, error, auto, candidates, exact, selected, rule, value: { ...row, destination, expected, due, planIds } };
  });
}

export interface Capture {
  status: 'processing' | 'ready';
  pages: {
    index: number; error?: string; warning?: string; duplicateOf?: number;
    fields: { tail?: string; bankName?: string };
    transactions: { date: string; description: string; amount: number; tail?: string; unitPrice?: number }[];
  }[];
}

export function readDrafts(capture: Capture, kind: Kind, accounts: string[], destination: string) {
  const warnings: string[] = [];
  const drafts = capture.pages.flatMap(page => {
    if (page.duplicateOf) warnings.push('第 ' + page.index + ' 张与第 ' + page.duplicateOf + ' 张相同，已跳过');
    else if (!page.transactions.length) warnings.push('第 ' + page.index + ' 张 · ' + (page.error || page.warning || '未识别到对应人民币流水，请手填或裁剪后重试'));
    else if (page.warning) warnings.push('第 ' + page.index + ' 张 · ' + page.warning);
    return page.transactions.map(row => {
      const tail = row.tail || page.fields.tail;
      const matches = tail ? accounts.filter(name => name.includes(tail) && (!page.fields.bankName || name.includes(page.fields.bankName))) : [];
      const label = matches.length === 1 ? matches[0] : tail ? (page.fields.bankName || '尾号') + tail : '';
      const date = /^\d{4}-\d\d-\d\d$/.test(row.date) ? row.date : '';
      return { ...blank(date, kind === 'receipts' ? label || destination : destination),
        ...(kind === 'plans' && row.unitPrice && !row.amount ? { unitPrice: Math.round(row.unitPrice * 100) } : {}),
        source: kind === 'plans' ? label : '', screenshot: page.index, amount: Math.round(row.amount * 100), description: row.description };
    });
  });
  return { drafts, warnings };
}
