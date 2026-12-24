import { normal, type balances } from './ledger';

type Rows = ReturnType<typeof balances>;
export type ReceiptBatch = { label: string; rows: Rows };

// 与服务端 receiptInput 一致。每张收款卡单独生成流水，超出单条关联或金额上限再拆分。
const limit = 100;
const maxAmount = 2147483647;

function receipts(rows: Rows, date: string, destination: string, label: string) {
  const chunks: { amount: number; planIds: number[]; planBalances: number[] }[] = [];
  for (const row of rows) {
    let chunk = chunks.at(-1);
    if (!chunk || chunk.planIds.length >= limit || chunk.amount + row.left > maxAmount) {
      chunk = { amount: 0, planIds: [], planBalances: [] };
      chunks.push(chunk);
    }
    chunk.amount += row.left;
    chunk.planIds.push(row.id);
    chunk.planBalances.push(row.left);
  }
  return chunks.map(chunk => {
    // 流水去重依据包含摘要，不包含关联关系。保留首笔编号以区分同日同卡等额的不同批次。
    const suffix = ' · ' + chunk.planIds.length + ' 笔回款 #' + chunk.planIds[0];
    const description = label.slice(0, 120 - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix;
    return { ...chunk, date, destination, description };
  });
}

export function receiptPreview(batch: ReceiptBatch, excluded: Set<number>, date: string, today: string) {
  const pending = batch.rows.filter(row => row.left > 0);
  const groups = new Map<string, Rows>();
  for (const row of pending) {
    const key = normal(row.destination);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const cards = [...groups].map(([key, rows]) => {
    const destination = rows[0].destination.trim();
    const selected = rows.filter(row => !excluded.has(row.id));
    const sum = selected.reduce((n, row) => n + row.left, 0);
    return { key, destination, rows, count: selected.length, sum, entries: receipts(selected, date, destination, batch.label) };
  });
  const entries = cards.flatMap(card => card.entries);
  const amount = cards.reduce((n, card) => n + card.sum, 0);
  const count = cards.reduce((n, card) => n + card.count, 0);
  const min = pending.reduce((latest, row) => !excluded.has(row.id) && row.date > latest ? row.date : latest, '');
  const error = !count ? '请勾选已到账的消费'
    : !date || date > today ? '请选择今天或更早的到账日'
    : date < min ? '到账日不能早于所选消费日 ' + min
    : entries.length > limit ? '单次最多登记 100 条流水，请减少勾选后分批登记' : '';
  return { pending, cards, entries, amount, count, min, error };
}
