import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { ApiError } from '../../lib/errors';
import { isValidYmd, ymd, periodOf, today } from '../../lib/dates';
import { withTransactionRetry } from '../../parsers/pipeline';
import { readCardProfile } from './rules';
import { findCardProduct } from './card-product-sources';
import { holderKey } from './reward-conditions';
import { extra, personal, quota, quotaPeriod, safari, type Personal, type Extra, type Quota } from './portfolio-engine';

const prefix = 'nas.wallet.v1.';
const id = z.union([z.uuid(), z.enum(['lounge', 'hotel', 'transfer', 'fast', 'drive', 'health'])]);
const date = z.string().refine(isValidYmd);
const count = z.number().int().positive().max(10000);
const event = z.object({
  label: z.string(),
  date,
  units: z.number().int().positive().max(100000),
  reserved: z.boolean(),
  people: count,
});
const asset = z
  .object({
    name: z.string().trim().min(1).max(32),
    balance: z.number().nonnegative().max(1e9),
    expires: date.optional(),
  })
  .strict();
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('personal'), value: personal }),
  z.object({ action: z.literal('quota'), key: z.uuid(), value: quota }),
  z.object({ action: z.literal('extra'), key: z.uuid(), value: extra }),
  z.object({ action: z.literal('asset'), key: z.uuid(), value: asset }),
  z.object({ action: z.literal('remove'), key: z.uuid(), kind: z.enum(['extra', 'quota', 'asset']) }),
  z.object({
    action: z.literal('use'),
    key: id,
    token: z.uuid(),
    choice: z.number().int().nonnegative(),
    people: count,
    date,
    reserved: z.boolean(),
  }),
  z.object({ action: z.literal('undo'), key: id, token: z.uuid() }),
  z.object({ action: z.literal('confirm'), key: id, token: z.uuid() }),
]);
type Event = z.infer<typeof event>;
export type Book = {
  personal: Record<string, Personal>;
  checked: Record<string, { at: number; holder: string }>;
  extra: Record<string, Extra>;
  quota: Record<string, Quota>;
  asset: Record<string, z.infer<typeof asset>>;
  events: Record<string, Record<string, Event>>;
};
export function readBooks(rows: { key: string; value: string }[]) {
  const books = new Map<number, Book>();
  const parts = new Map<string, string[]>();
  for (const row of rows) {
    const [name, i] = row.key.slice(prefix.length).split(':');
    const values = parts.get(name) ?? [];
    values[Number(i)] = row.value;
    parts.set(name, values);
  }
  for (const [name, chunks] of parts) {
    const [card, kind, key, token] = name.split('.');
    const book = books.get(+card) ?? emptyBook();
    const raw = JSON.parse(chunks.join(''));
    if (kind === 'events') (book.events[key] ??= {})[token] = event.parse(raw);
    if (kind === 'personal') book.personal[key] = personal.parse(raw);
    if (kind === 'checked') book.checked[key] = raw;
    if (kind === 'extra') book.extra[key] = extra.parse(raw);
    if (kind === 'quota') book.quota[key] = quota.parse(raw);
    if (kind === 'asset') book.asset[key] = asset.parse(raw);
    books.set(+card, book);
  }
  return books;
}
export function emptyBook(): Book {
  return { personal: {}, checked: {}, extra: {}, quota: {}, asset: {}, events: {} };
}
export async function loadBooks() {
  return readBooks(await prisma.appSetting.findMany({ where: { key: { startsWith: prefix } } }));
}
export function services(book: Book, product: string | undefined, date: string) {
  return Object.entries({ ...(product === 'hxb-safari' ? safari() : {}), ...book.quota }).map(([key, q]) => {
    const { start, end } = quotaPeriod(q, date);
    const history = Object.entries(book.events[key] ?? {})
      .map(([token, e]) => ({ ...e, token }))
      .sort((a, b) => b.date.localeCompare(a.date));
    const used = history.filter((e) => e.date >= start && e.date <= end).reduce((s, e) => s + e.units, 0);
    return {
      ...q,
      key,
      start,
      end,
      history,
      remaining: q.limit - used,
      active: start <= date && date <= end,
      manual: !!book.quota[key],
    };
  });
}
export function lastPersonalMonth(book: Book, month: string) {
  return Object.keys(book.personal)
    .filter((m) => m <= month)
    .sort()
    .at(-1);
}
export function parameters(book: Book, month: string, last = lastPersonalMonth(book, month)) {
  return {
    ...(last ? book.personal[last] : personal.parse({})),
    installment: last === month && book.personal[last]?.installment,
  };
}
export async function updateBook(cardId: number, body: unknown) {
  const op = schema.parse(body);
  const base = prefix + cardId + '.';
  await withTransactionRetry(() =>
    prisma.$transaction(
      async (tx) => {
        const c = await tx.card.findFirst({
          where: { id: cardId, hidden: false, status: 'active' },
          select: { bankName: true, nickname: true, rewardProfile: true, holderName: true },
        });
        if (!c) throw new ApiError(404, '找不到在用卡片');
        const product = findCardProduct(c.bankName, readCardProfile(c.rewardProfile).product || c.nickname)?.id;
        const book =
          readBooks(await tx.appSetting.findMany({ where: { key: { startsWith: base } } })).get(cardId) ?? emptyBook();
        // 单个 AppSetting 最长 191 字符，按 Unicode 码点分段，整项在同一事务内替换。
        async function put(name: string, value?: unknown) {
          const head = base + name + ':';
          await tx.appSetting.deleteMany({ where: { key: { startsWith: head } } });
          if (value === undefined) return;
          const parts = JSON.stringify(value).match(/[\s\S]{1,170}/gu)!;
          await tx.appSetting.createMany({ data: parts.map((value, i) => ({ key: head + i, value })) });
        }
        if (op.action === 'personal') {
          const month = periodOf(today());
          await put('personal.' + month, op.value);
          return put('checked.' + month, { at: Date.now(), holder: holderKey(c.holderName) });
        }
        if (op.action === 'remove') {
          if (op.kind === 'quota' && Object.keys(book.events[op.key] ?? {}).length)
            throw new ApiError(409, '请先核对使用记录，保留历史的权益不能移除');
          return put(op.kind + '.' + op.key);
        }
        if (op.action === 'extra' || op.action === 'quota' || op.action === 'asset') {
          if (op.action === 'quota' && book.quota[op.key]) throw new ApiError(409, '权益已存在');
          return put(op.action + '.' + op.key, op.value);
        }
        const old = book.events[op.key]?.[op.token];
        const name = 'events.' + op.key + '.' + op.token;
        if (op.action === 'undo') return put(name);
        if (op.action === 'confirm') {
          if (!old || old.date > ymd()) throw new ApiError(409, '请在预约日或之后确认');
          return put(name, { ...old, reserved: false });
        }
        if (old) return;
        const q = services(book, product, op.date).find((s) => s.key === op.key);
        const choice = q?.choices[op.choice];
        if (!q?.active || !choice || (!op.reserved && op.date > ymd()))
          throw new ApiError(400, '请选择有效期内的日期，未来只能预约');
        const units = choice.cost * op.people;
        if (units > q.remaining) throw new ApiError(409, '可用权益不足，请刷新核对');
        return put(name, { date: op.date, units, people: op.people, label: choice.label, reserved: op.reserved });
      },
      { isolationLevel: 'Serializable' },
    ),
  );
}
