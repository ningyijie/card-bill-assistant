import dayjs from 'dayjs';
import { formatMoney } from '../../lib/money';

export type Kind = 'plans' | 'receipts';
interface Entry {
  id: number; date: string; amount: number; description: string; destination: string;
}
export type Basis = 'gross' | 'paid' | 'custom';
export type ReturnDefault = { basis?: Basis; customExpected?: number };
export const basisLabels = { gross: '按订单原价', paid: '按实际支付', custom: '自定义金额' };
interface Payment {
  gross?: number; discountLabel?: string; basis?: Basis; saving?: 'auto' | 'include' | 'exclude';
}
export interface Plan extends Entry, Payment {
  source: string; expected: number; due: string; notify: boolean;
  fromBill?: boolean; orderKey?: string; closed?: string;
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
export interface ReturnRule extends ReturnDefault { id: number; keyword: string; days: number; destination: string; billFrom: string | null }
export interface Ledger { today: string; plans: Plan[]; receipts: Receipt[]; rules?: ReturnRule[]; destinations?: string[] }
export type SharedReturn = { due?: string; destination?: string };
export type BatchReturn = { days: number; due?: string; destination: string };
type CaptureRow = Payment & {
  dayHint?: string;
  position?: number; region?: { top: number; bottom: number };
  review?: string; unitPrice?: number; orderKey?: string;
};
export type Draft = Omit<Entry, 'id'> & CaptureRow & {
  source: string; expected?: number; due?: string; notify: boolean; planIds?: number[]; destinationEdited?: boolean; screenshot?: number;
  confirmed?: boolean; original?: File;
  shared?: SharedReturn;
  captureRef?: { id: string; page: number; row: number };
};
export const requiresReview = (row: Draft) => !!row.review && !row.confirmed;
export type Editor = { kind: Kind; id?: number; draft: Draft };
export const money = (value: number) => formatMoney(value / 100);
export const normal = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase();
export function uniqueAccounts(names: string[]) {
  const seen = new Map<string, string>();
  for (const name of names) {
    const key = normal(name);
    if (key && !seen.has(key)) seen.set(key, name.trim());
  }
  return [...seen.values()];
}

// 追加上传时页码从 1 重新开始。界面按整次录入编号，日志仍使用原 captureRef。
export function groupPurchases(drafts: Draft[], offset: number, seed?: Draft) {
  const counts = new Map<number, number>();
  for (const row of drafts) if (row.screenshot) counts.set(row.screenshot, (counts.get(row.screenshot) ?? 0) + 1);
  return drafts.map(row => {
    if (!row.screenshot) return row;
    const screenshot = offset + row.screenshot;
    const defaults = { due: seed?.due, destination: seed?.destinationEdited ? seed.destination : undefined };
    if (counts.get(row.screenshot)! > 1) return { ...row, screenshot, shared: defaults };
    return { ...row, screenshot, due: defaults.due, destination: defaults.destination ?? row.destination, destinationEdited: seed?.destinationEdited };
  });
}
export function matchTitle(description: string, rules: ReturnRule[] = []) {
  const title = normal(description);
  let best: ReturnRule | undefined;
  for (const rule of rules) {
    const key = normal(rule.keyword);
    if (key && title.includes(key) && (!best || key.length > normal(best.keyword).length)) best = rule;
  }
  return best;
}
export const dueOn = (row: Draft, days: number, batchDue?: string) =>
  row.due ?? row.shared?.due ?? batchDue ?? (row.date ? dayjs(row.date).add(days, 'day').format('YYYY-MM-DD') : '');
export const blank = (date: string, destination = ''): Draft => ({ date, description: '', amount: 0, destination, source: '', notify: true });

export function balances(data: Ledger, omitReceipt?: number) {
  const paid = new Map<number, number>();
  for (const receipt of data.receipts) {
    if (receipt.id === omitReceipt) continue;
    for (const { planId, amount } of receipt.allocations) paid.set(planId, (paid.get(planId) ?? 0) + amount);
  }
  return data.plans.map(plan => {
    const received = paid.get(plan.id) ?? 0;
    const left = plan.closed ? 0 : plan.expected - received;
    const overdue = left > 0 && plan.due < data.today;
    const due = left > 0 && plan.due === data.today;
    return { ...plan, received, left, overdue, dueToday: due,
      status: plan.closed ? '已结损' : !left ? '已收齐' : overdue ? '逾期 ' + dayjs(data.today).diff(plan.due, 'day') + ' 天' : due ? '今日到期' : received ? '部分到账' : '待回款' };
  });
}

export function totals(rows: ReturnType<typeof balances>) {
  return rows.reduce((sum, p) => ({
    spent: sum.spent + p.amount, expected: sum.expected + p.expected,
    received: sum.received + p.received, left: sum.left + p.left,
    overdue: sum.overdue + (p.overdue ? p.left : 0), due: sum.due + (p.dueToday ? p.left : 0),
  }), { spent: 0, expected: 0, received: 0, left: 0, overdue: 0, due: 0 });
}

export function paymentStats(rows: ReturnType<typeof balances>) {
  const blankGain = () => ({ estimated: 0, realized: 0, discount: 0 });
  const total = blankGain();
  const months = new Map<string, typeof total>();
  const cards = new Map<string, number>();
  for (const row of rows) {
    const month = row.date.slice(0, 7);
    const bucket = months.get(month) ?? blankGain();
    months.set(month, bucket);
    const discount = (row.gross ?? row.amount) - row.amount;
    const source = row.source || '未指定消费卡';
    if (discount > 0) cards.set(source, (cards.get(source) ?? 0) + discount);
    for (const gain of [total, bucket]) {
      gain.discount += discount;
      gain.estimated += (row.closed ? row.received : row.expected) - row.amount;
      if (!row.left) gain.realized += row.received - row.amount;
    }
  }
  return { ...total, months: [...months].sort(([a], [b]) => b.localeCompare(a)), cards: [...cards].sort((a, b) => b[1] - a[1]) };
}

export function identity(row: Omit<Entry, 'id'>, kind: Kind) {
  return JSON.stringify([row.date, row.amount, normal(row.destination), normal(row.description),
    kind === 'plans' && 'source' in row ? normal(String(row.source)) : '']);
}

// 在核对界面按顺序预占余额，批量导入时后续流水不能重复核销。
export function preview(data: Ledger, editor: Editor, rows: Draft[], days: number, schedule?: BatchReturn, mode?: ReturnDefault) {
  const { kind, id } = editor;
  const receipts = kind === 'receipts';
  // 整批设置只用于新消费。预览时逐字段合并，追加截图也能跟随，单笔和单图的例外优先。
  const batch = !receipts && !id ? schedule : undefined;
  const existing = data[kind].filter(row => row.id !== id);
  const seen = new Set(existing.map(row => identity(row, kind)));
  // 旧记录没有订单指纹，仍用原有明细判重。同一订单金额不同，两笔都留在界面核对。
  const legacy = new Set(existing.filter(row => !('orderKey' in row && row.orderKey)).map(row => identity(row, kind)));
  const orders = new Set<string>();
  const amounts = new Map<string, number>();
  const conflicts = new Set<string>();
  if (!receipts) {
    const stored = data.plans.filter(p => p.id !== id);
    for (const row of stored) if (row.orderKey) orders.add(row.orderKey);
    for (const row of [...stored, ...rows]) {
      if (!row.orderKey) continue;
      if (amounts.has(row.orderKey) && amounts.get(row.orderKey) !== row.amount) conflicts.add(row.orderKey);
      amounts.set(row.orderKey, row.amount);
    }
  }
  const plans = balances(data, receipts ? id : undefined);
  return rows.map(row => {
    const rule = !receipts ? matchTitle(row.description, data.rules) : undefined;
    const destination = id || row.destinationEdited ? row.destination :
      row.shared?.destination ?? batch?.destination ?? (row.destination || rule?.destination || '');
    const account = normal(destination);
    const key = identity({ ...row, destination }, kind);
    const order = !receipts && row.orderKey;
    const conflict = !!order && conflicts.has(order);
    const duplicate = !conflict && !!row.amount && (order ? orders.has(order) || legacy.has(key) : seen.has(key));
    if (order) orders.add(order);
    else legacy.add(key);
    seen.add(key);
    const candidates = receipts ? plans.filter(p => p.left > 0 && p.date <= row.date &&
      (!account || !p.destination || normal(p.destination) === account))
      .map(p => ({ ...p })) : [];
    const exact = candidates.filter(p => p.left === row.amount);
    const auto = !requiresReview(row) && !duplicate && row.planIds === undefined && exact.length === 1 &&
      !!account && normal(exact[0].destination) === account && !reviewIncome(row.description) &&
      Math.abs(dayOffset(row.date, exact[0].due)) <= defaultWindow &&
      !rows.some(other => other !== row && other.planIds === undefined && other.date >= exact[0].date &&
        normal(other.destination) === normal(row.destination) && other.amount === row.amount && identity(other, kind) !== key);
    const planIds = row.planIds ?? (auto ? [exact[0].id] : []);
    const selected = candidates.filter(p => planIds.includes(p.id));
    const sum = selected.reduce((n, p) => n + p.left, 0);
    const due = dueOn(row, batch?.days ?? rule?.days ?? days, batch?.due);
    const preset = !id && mode?.basis ? mode : rule;
    const basis: Basis = row.basis ?? (row.expected !== undefined ? (row.expected === row.amount ? 'paid' : 'custom')
      : preset?.basis ?? (row.gross && row.gross > row.amount ? 'gross' : 'paid'));
    const expected = basis === 'gross' ? row.gross ?? row.amount : basis === 'paid' ? row.amount
      : row.expected ?? preset?.customExpected ?? 0;
    const error = conflict ? '同一订单出现不同金额，请核对原图及已有记录，移除有误的草稿'
      : !validDate(row.date) || row.date > data.today ? '请核对交易日期'
      : !row.description.trim() ? '请填写交易摘要'
      : !row.amount ? '请填写交易金额'
      : !receipts && row.gross !== undefined && row.gross < row.amount ? '订单原价不能低于实际支付'
      : !receipts && (!expected || !due || due < row.date) ? '请核对应回金额和日期'
      : selected.length !== planIds.length ? '所选消费已不可用，请重新匹配'
      : selected.length > 1 && new Set(selected.map(p => normal(p.destination)).filter(Boolean)).size > 1 ? '收款卡不同，不能合并匹配'
      : selected.length > 1 && sum !== row.amount ? '合并回款需等于所选待收合计 ' + money(sum)
      : selected.length === 1 && sum < row.amount ? '回款超过所选待收，请核对金额或选择多笔' : '';
    if (!duplicate && !error && !requiresReview(row)) for (const p of plans) {
      if (planIds.includes(p.id)) p.left -= selected.length === 1 ? row.amount : p.left;
    }
    return { duplicate, conflict, error, auto, candidates, exact, selected, rule, value: { ...row, basis, destination, expected, due, planIds } };
  });
}

function validDate(date: string) {
  const stamp = Date.parse(date);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === date;
}

// 仅作补录快捷选项，不从预计回款日反推实际到账日。
export function receiptDateChoices(today: string, day: string) {
  const month = dayjs(today).startOf('month');
  return [month, month.subtract(1, 'month')]
    .map(m => m.format('YYYY-MM') + '-' + day)
    .filter(date => date <= today && validDate(date));
}

// 图片和核对信息只在本次编辑中使用，提交时显式选择字段。
export function entryInput(kind: Kind, row: ReturnType<typeof preview>[number]['value']) {
  const { date, amount, description, destination, planIds, source, due, expected, notify, orderKey, captureRef } = row;
  const base = { date, amount, description, destination, ...(captureRef ? { captureRef } : {}) };
  const payment = row.gross ? { basis: row.basis, gross: row.gross, discountLabel: row.discountLabel, saving: row.saving }
    : row.basis !== 'paid' ? { basis: row.basis } : {};
  return kind === 'receipts' ? { ...base, planIds } : { ...base, source, due, expected, notify, ...payment, ...(orderKey ? { orderKey } : {}) };
}

export interface Capture {
  total?: number;
  status: 'processing' | 'ready';
  pages: {
    index: number; error?: string; warning?: string; duplicateOf?: number;
    fields: { tail?: string; bankName?: string };
    transactions: (CaptureRow & { date: string; description: string; amount: number; tail?: string })[];
  }[];
}

export function readDrafts(capture: Capture, kind: Kind, accounts: string[], destination: string, files: File[] = [], id?: string) {
  const warnings: string[] = [];
  const drafts = capture.pages.flatMap(page => {
    if (page.duplicateOf) warnings.push('第 ' + page.index + ' 张与第 ' + page.duplicateOf + ' 张相同，已跳过');
    else if (!page.transactions.length) warnings.push('第 ' + page.index + ' 张 · ' + (page.error || page.warning || '未识别到对应人民币流水，请手填或裁剪后重试'));
    else if (page.warning) warnings.push('第 ' + page.index + ' 张 · ' + page.warning);
    return page.transactions.map((row, index): Draft => {
      const tail = row.tail || page.fields.tail;
      const matches = tail ? accounts.filter(name => {
        const account = normal(name.split(' · ')[0]);
        return (account.endsWith('(' + tail + ')') || account.endsWith(tail)) &&
          (!page.fields.bankName || account.includes(normal(page.fields.bankName)));
      }) : [];
      const label = matches.length === 1 ? matches[0] : tail ? (page.fields.bankName || '尾号') + tail : '';
      const date = validDate(row.date) ? row.date : '';
      const captureRef = id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
        ? { id, page: page.index, row: index + 1 } : undefined;
      return { ...blank(date, kind === 'receipts' ? label || destination : destination),
        ...(kind === 'plans' && row.gross ? { gross: Math.round(row.gross * 100), discountLabel: row.discountLabel } : {}),
        ...(kind === 'plans' && row.unitPrice && !row.amount ? { unitPrice: Math.round(row.unitPrice * 100) } : {}),
        captureRef, original: files[page.index - 1], position: row.position ?? index + 1, region: row.region,
        dayHint: row.dayHint, review: row.review || (kind === 'receipts' && !date ? '日期未读清，请对照原图补填' : undefined),
        orderKey: kind === 'plans' ? row.orderKey : undefined,
        source: kind === 'plans' ? label : '', screenshot: page.index, amount: Math.round(row.amount * 100), description: row.description };
    });
  });
  return { drafts, warnings };
}
