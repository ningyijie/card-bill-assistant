import { balances, dayOffset, identity, normal, reviewIncome, requiresReview, type Draft, type Ledger, type Plan } from './ledger';

export function distanceText(offset: number) {
  return offset === 0 ? '到期当天' : (offset < 0 ? '提前 ' : '晚到 ') + Math.abs(offset) + ' 天';
}
type Candidate = { plan: Plan; offset: number };
export type Suggestion = {
  index: number; row: Draft; candidates: Candidate[]; suggested?: number; reason: string;
};

// 双向核对最近日期，避免凭导入顺序把一笔消费分给第一条同额流水。
export function matchStatement(data: Ledger, input: Draft[], destination: string, windowDays: number) {
  const byAmount = new Map<number, Plan[]>();
  for (const plan of balances(data)) {
    if (plan.left <= 0) continue;
    const group = byAmount.get(plan.left) ?? [];
    group.push(plan);
    byAmount.set(plan.left, group);
  }
  const seen = new Set(data.receipts.map(r => identity(r, 'receipts')));
  const priorAmounts = new Set(data.receipts.map(r => r.date + '/' + r.amount));
  const best = new Map<number, { distance: number; index: number }>();
  const matches: Suggestion[] = [];
  let duplicates = 0, invalid = 0, unrelated = 0;
  const assigned = destination.trim();
  for (const [index, draft] of input.entries()) {
    const tail = draft.destination.match(/^尾号(\d{4})$/)?.[1];
    const sameTail = tail && normal(assigned).endsWith(tail);
    const row = { ...draft, destination: sameTail ? assigned : draft.destination || assigned };
    const account = normal(row.destination);
    const key = identity(row, 'receipts');
    const stamp = Date.parse(row.date);
    if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== row.date || row.date > data.today ||
        !Number.isSafeInteger(row.amount) || row.amount <= 0 || !row.description.trim()) {
      invalid++;
      continue;
    }
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    const candidates: Candidate[] = [];
    for (const plan of byAmount.get(row.amount) ?? []) {
      if (row.date < plan.date || (account && plan.destination && normal(plan.destination) !== account)) continue;
      const offset = dayOffset(row.date, plan.due);
      const distance = Math.abs(offset);
      if (!Number.isFinite(distance) || distance > windowDays) continue;
      candidates.push({ plan, offset });
      const previous = best.get(plan.id);
      if (!previous || distance < previous.distance) best.set(plan.id, { distance, index });
      else if (distance === previous.distance) previous.index = -1;
    }
    if (!candidates.length) { unrelated++; continue; }
    candidates.sort((a, b) => Math.abs(a.offset) - Math.abs(b.offset) || a.plan.id - b.plan.id);
    const first = candidates[0];
    let reason = '';
    if (requiresReview(row)) reason = row.review!;
    else if (priorAmounts.has(row.date + '/' + row.amount)) reason = '已有同日同额到账，请核对是否重复';
    else if (reviewIncome(row.description)) reason = '摘要可能与回款无关';
    else if (assigned && account !== normal(assigned)) reason = '截图收款卡与所选卡不符';
    else if (!account || !first.plan.destination) reason = '收款卡未明确';
    else if (candidates[1] && Math.abs(first.offset) === Math.abs(candidates[1].offset)) reason = '多笔消费同额且日期同样接近';
    matches.push({ index, row, candidates, reason });
  }
  for (const match of matches) {
    const id = match.candidates[0].plan.id;
    if (!match.reason && best.get(id)?.index !== match.index) match.reason = '另有同额流水，需核对';
    if (!match.reason) match.suggested = id;
  }
  matches.sort((a, b) => Number(!!b.suggested) - Number(!!a.suggested) || b.row.date.localeCompare(a.row.date));
  return { matches, duplicates, invalid, unrelated };
}
