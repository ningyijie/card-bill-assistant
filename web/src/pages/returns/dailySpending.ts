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
function spendingTitle(row: Plan) {
  const text = row.description.normalize('NFKC').trim();
  if (row.fromBill) return text.replace(/\s*·\s*第(?:[2-9]|\d{2,})笔$/, '') || text;
  if (/^预售订单\s*·\s*原图第[1-9]\d*笔$/.test(text)) return '预售订单';
  return text.replace(/\s*·\s*订单尾号[A-Z0-9-]{6}$/i, '') || text;
}

// 使用筛选后、分页前的消费和已匹配金额，跨月到账仍归入原消费日。
export function groupSpending(rows: Rows): SpendingDay[] {
  const days = new Map<string, Rows>();
  for (const row of rows) {
    const day = days.get(row.date);
    if (day) day.push(row);
    else days.set(row.date, [row]);
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([date, items]) => {
    const groups = new Map<string, { title: string; rows: Rows }>();
    for (const row of items) {
      const title = spendingTitle(row);
      const key = normal(title);
      const group = groups.get(key);
      if (group) group.rows.push(row);
      else groups.set(key, { title, rows: [row] });
    }
    const titles = [...groups].map(([key, group]) => ({ key, ...group, sum: totals(group.rows) }))
      .sort((a, b) => b.sum.spent - a.sum.spent);
    return { date, count: items.length, sum: totals(items), titles };
  });
}
