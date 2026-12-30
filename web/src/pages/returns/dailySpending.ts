import { normal, totals, type balances, type Plan } from './ledger';

type Rows = ReturnType<typeof balances>;
type Sum = ReturnType<typeof totals>;
export type SpendingDay = {
  date: string;
  count: number;
  sum: Sum;
  titles: { key: string; title: string; rows: Rows; sum: Sum }[];
};

// 只在汇总中去掉导入时追加的序号。旧截图没有 orderKey，仍保留六位订单尾号格式。
export function spendingTitle(row: Plan) {
  const text = row.description.normalize('NFKC').trim();
  if (row.fromBill) return text.replace(/\s*·\s*第(?:[2-9]|\d{2,})笔$/, '') || text;
  if (/^预售订单\s*·\s*原图第[1-9]\d*笔$/.test(text)) return '预售订单';
  return text.replace(/\s*·\s*订单尾号[A-Z0-9-]{6}$/i, '') || text;
}

// 两种口径都在分页前汇总，同一笔消费跨月、分次到账也只占一行。
export function groupSpending(rows: Rows, byDue = false): SpendingDay[] {
  const days = new Map<string, Rows>();
  for (const row of rows) {
    const date = byDue ? row.due : row.date;
    const day = days.get(date);
    if (day) day.push(row);
    else days.set(date, [row]);
  }
  return [...days].map(([date, items]) => {
    const groups = new Map<string, { title: string; rows: Rows }>();
    for (const row of items) {
      const title = byDue ? row.destination.trim() : spendingTitle(row);
      const key = normal(title);
      const group = groups.get(key);
      if (group) group.rows.push(row);
      else groups.set(key, { title: title || '未指定收款卡', rows: [row] });
    }
    const titles = [...groups].map(([key, group]) => ({ key, ...group, sum: totals(group.rows) }))
      .sort((a, b) => byDue ? b.sum.left - a.sum.left || b.sum.expected - a.sum.expected : b.sum.spent - a.sum.spent);
    return { date, count: items.length, sum: totals(items), titles };
  }).sort((a, b) => {
    if (!byDue) return b.date.localeCompare(a.date);
    // 待收从最早到期日开始，已收齐的日期放在后面，最近收齐的账期在前。
    return Number(!a.sum.left) - Number(!b.sum.left) ||
      (a.sum.left ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date));
  });
}
