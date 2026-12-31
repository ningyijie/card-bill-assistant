import { balances, dayOffset, identity, money, normal, reviewIncome, requiresReview, type Draft, type Ledger } from './ledger';
import { spendingTitle } from './dailySpending';

export function distanceText(offset: number) {
  return offset === 0 ? '到期当天' : (offset < 0 ? '提前 ' : '晚到 ') + Math.abs(offset) + ' 天';
}
type Pending = ReturnType<typeof balances>[number];
export type MatchKey = number | string;
type Bundle = { id: MatchKey; plans: Pending[]; label: string };
export type Candidate = Bundle & { offset: number };
export type Suggestion = {
  index: number; row: Draft; candidates: Candidate[]; suggested?: MatchKey; reason: string;
};

// 只使用用户在回款页能核对的整组，不从大量消费里任意拼凑金额。
function indexPending(data: Ledger) {
  const byAmount = new Map<number, Bundle[]>();
  const groups = new Map<string, Pending[]>();
  const byTitle = new Map<string, Pending[]>();
  const seen = new Set<MatchKey>();
  function add(plans: Pending[], label: string) {
    const id = plans.length === 1 ? plans[0].id : plans.map(p => p.id).sort((a,b) => a-b).join('/');
    if (seen.has(id)) return;
    seen.add(id);
    const amount = plans.reduce((sum,p) => sum + p.left, 0);
    const group = byAmount.get(amount) ?? [];
    group.push({ id, plans, label });
    byAmount.set(amount, group);
  }
  for (const p of balances(data)) {
    if (p.left <= 0) continue;
    add([p], p.description);
    // 旧消费可能没填收款卡。按页面可见的同日同标题整组核对，不任意挑选其中几笔。
    const titleKey = JSON.stringify([p.date, normal(spendingTitle(p))]);
    const titleRows = byTitle.get(titleKey) ?? [];
    titleRows.push(p);
    byTitle.set(titleKey, titleRows);
    const card = normal(p.destination);
    if (!card) continue;
    for (const parts of [['title', p.date, normal(spendingTitle(p))], ['date', p.date], ['due', p.due]]) {
      const key = JSON.stringify([card, ...parts]);
      const group = groups.get(key) ?? [];
      group.push(p);
      groups.set(key, group);
    }
  }
  for (const plans of groups.values()) {
    if (plans.length < 2 || plans.length > 100) continue;
    const first = plans[0];
    const sameDay = plans.every(p => p.date === first.date);
    const title = spendingTitle(first);
    const sameTitle = plans.every(p => normal(spendingTitle(p)) === normal(title));
    add(plans, plans.length + ' 笔合并 · ' + (sameDay ? first.date + ' ' + (sameTitle ? title : '整日消费') : first.due + ' 同日应回'));
  }
  for (const plans of byTitle.values()) {
    if (plans.length < 2 || plans.length > 100 || !plans.some(p => !normal(p.destination))) continue;
    const first = plans[0];
    if (plans.some(p => p.due !== first.due || p.received > 0)) continue;
    if (new Set(plans.map(p => normal(p.destination)).filter(Boolean)).size > 1) continue;
    add(plans, plans.length + ' 笔合并 · ' + first.date + ' ' + spendingTitle(first));
  }
  return byAmount;
}

export function matchStatement(data: Ledger, input: Draft[], destination: string, windowDays: number) {
  const byAmount = indexPending(data);
  const seen = new Set(data.receipts.map(r => identity(r, 'receipts')));
  const priorAmounts = new Set(data.receipts.map(r => r.date + '/' + r.amount));
  const best = new Map<number, { distance: number; index: number }>();
  const owners = new Map<number, MatchKey>();
  const conflicts = new Set<number>();
  const competing = new Set<number>();
  const matches: Suggestion[] = [];
  const hints = new Map<number, Bundle[]>();
  const unmatched = new Map<number, string>();
  let duplicates = 0, invalid = 0;
  const assigned = destination.trim();
  for (const [index, draft] of input.entries()) {
    const tail = draft.destination.match(/^尾号(\d{4})$/)?.[1];
    const sameTail = tail && normal(assigned).replace(/\)$/, '').endsWith(tail);
    const row = { ...draft, destination: sameTail ? assigned : draft.destination || assigned };
    const account = normal(row.destination);
    const key = identity(row, 'receipts');
    const stamp = Date.parse(row.date);
    const equalAmount = byAmount.get(row.amount) ?? [];
    const possible = equalAmount.filter(({ plans }) => {
      const card = normal(plans[0].destination);
      if (plans.length === 1) return !account || !card || card === account;
      return !!account && plans.every(p => !normal(p.destination) || normal(p.destination) === account);
    });
    if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== row.date || row.date > data.today ||
        !Number.isSafeInteger(row.amount) || row.amount <= 0 || !row.description.trim()) {
      if (!row.date && account) {
        const sameCard = possible.filter(c => c.plans.every(p => normal(p.destination) === account));
        if (sameCard.length) hints.set(index, sameCard);
      }
      invalid++;
      continue;
    }
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    const candidates: Candidate[] = [];
    for (const bundle of possible) {
      if (bundle.plans.some(p => row.date < p.date)) continue;
      const offsets = bundle.plans.map(p => dayOffset(row.date, p.due));
      if (offsets.some(n => !Number.isFinite(n) || Math.abs(n) > windowDays)) continue;
      const offset = offsets.reduce((a,b) => Math.abs(a) >= Math.abs(b) ? a : b);
      const distance = Math.abs(offset);
      candidates.push({ ...bundle, offset });
      for (const plan of bundle.plans) {
        if (owners.has(plan.id) && owners.get(plan.id) !== bundle.id) conflicts.add(plan.id);
        owners.set(plan.id, bundle.id);
        const previous = best.get(plan.id);
        if (previous && previous.index !== index) competing.add(plan.id);
        if (!previous || distance < previous.distance) best.set(plan.id, { distance, index });
        else if (distance === previous.distance) previous.index = -1;
      }
    }
    if (!candidates.length) {
      const reason = !equalAmount.length ? '没有同额待收或符合条件的合计'
        : !possible.length ? (account ? '有同额待收，收款卡不一致' : '请选择收款卡以核对合并到账')
        : possible.every(c => c.plans.some(p => row.date < p.date)) ? '到账日早于消费日'
        : '超出预计回款日前后 ' + windowDays + ' 天';
      // 小额差异只解释，不改变精确匹配或自动选择。
      const near = !equalAmount.length && account && !requiresReview(row) && !reviewIncome(row.description)
        ? [...byAmount].flatMap(([amount, bundles]) => {
          const gap = amount - row.amount;
          if (gap <= 0 || gap > Math.min(5000, amount * 0.01)) return [];
          return bundles.filter(b=>b.plans.every(p=>normal(p.destination)===account && p.date<=row.date &&
            Math.abs(dayOffset(row.date,p.due))<=windowDays)).map(b=>({label:b.label, gap}));
        }) : [];
      unmatched.set(index, near.length===1 ? reason+'。同卡附近有 '+near[0].label+'，少到账 '+money(near[0].gap)+
        '，请核对手续费或分批到账，可单独编辑。' : reason);
      continue;
    }
    candidates.sort((a,b) => Math.abs(a.offset) - Math.abs(b.offset) || a.plans.length - b.plans.length || a.plans[0].id - b.plans[0].id);
    const first = candidates[0];
    let reason = '';
    if (requiresReview(row)) reason = row.review!;
    else if (priorAmounts.has(row.date + '/' + row.amount)) reason = '已有同日同额到账，请核对是否重复';
    else if (reviewIncome(row.description)) reason = '摘要可能与回款无关';
    else if (assigned && account !== normal(assigned)) reason = '截图收款卡与所选卡不符';
    else if (!account || (first.plans.length === 1 && !normal(first.plans[0].destination))) reason = '收款卡未明确';
    else if (candidates.length > 1 && candidates.some(c => c.plans.length > 1)) reason = '同一金额可对应多组消费，请选择';
    else if (first.plans.some(p => !normal(p.destination)) &&
      (/^尾号\d{4}$/.test(account) || spendingTitle(first.plans[0]) === '预售订单')) reason = '原消费未指定收款卡，请核对合并明细';
    else if (candidates[1] && Math.abs(first.offset) === Math.abs(candidates[1].offset)) reason = '多笔消费同额且日期同样接近';
    else if (first.plans.some(p => p.date !== first.plans[0].date || p.due !== first.plans[0].due ||
      normal(spendingTitle(p)) !== normal(spendingTitle(first.plans[0])))) reason = '跨日期或不同标题，请核对合并明细';
    matches.push({ index, row, candidates, reason });
  }
  for (const match of matches) {
    const { id, plans } = match.candidates[0];
    if (!match.reason && plans.some(p => conflicts.has(p.id))) match.reason = '单笔与合并流水包含同一消费，请核对';
    if (!match.reason && plans.some(p => !normal(p.destination) && competing.has(p.id))) match.reason = '有多笔流水可匹配未指定收款卡的消费，请核对';
    if (!match.reason && plans.some(p => best.get(p.id)?.index !== match.index)) match.reason = '另有同额流水，需核对';
    if (!match.reason) match.suggested = id;
  }
  matches.sort((a, b) => Number(!!b.suggested) - Number(!!a.suggested) || b.row.date.localeCompare(a.row.date));
  return { matches, duplicates, invalid, unrelated: unmatched.size, unmatched, hints };
}
