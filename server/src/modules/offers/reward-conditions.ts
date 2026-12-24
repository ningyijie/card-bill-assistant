import { createHash } from 'node:crypto';
import type { Personal } from './portfolio-engine';

export function holderKey(name?: string | null) {
  const value = name?.normalize('NFKC').replace(/\s/g, '').toUpperCase();
  if (!value || !/\p{L}{2}/u.test(value) || /[*×?•●]|^(?:未知|未填写|持卡人|先生|女士|本人|NONE|NULL|X+)$/.test(value)) return '';
  return createHash('sha256').update(value).digest('hex');
}

type Entry = {
  id: number; bank: string; holder: string; p: Personal; saved: string;
};
type Source = Partial<Record<keyof Personal, string>>;

// 共享字段只来自已保存的资料。未确认的邮件候选、额度、核卡日和提醒设置均不跨卡复制。
export function rewardConditions(card: Entry, cards: Entry[], product?: string, names: string[] = []) {
  const p = { ...card.p };
  const sources: Source = {};
  const conflicts: string[] = [];
  for (const key of ['limit', 'approved', 'assets', 'birthday', 'tier'] as const) {
    if (p[key] != null) sources[key] = '本卡已保存';
  }
  if (card.holder) {
    const same = cards.filter(c => c.holder === card.holder);
    for (const field of ['birthday', 'assets'] as const) {
      const candidates = same.filter(c => c.p[field] != null && (field === 'birthday' || (card.bank && c.bank === card.bank)))
        .sort((a, b) => b.saved.localeCompare(a.saved));
      const recent = candidates[0];
      if (!recent) continue;
      if (candidates.some(c => c.saved === recent.saved && c.p[field] !== recent.p[field])) {
        conflicts.push(field);
        delete p[field];
        delete sources[field];
      } else if (recent.id !== card.id && recent.p[field] !== p[field]) {
        if (field === 'birthday') p.birthday = recent.p.birthday;
        else p.assets = recent.p.assets;
        sources[field] = field === 'birthday' ? '同一持卡人' : '同一持卡人 · 同银行';
      }
    }
  }
  if (product === 'hxb-up' && !p.tier) {
    const name = names.join(' ').normalize('NFKC');
    const white = /白金|UP\s*卡?白/i.test(name);
    const gold = /(?<!白)金卡|UP\s*卡?金/i.test(name);
    if (white !== gold) {
      p.tier = white ? 'white' : 'gold';
      sources.tier = '卡产品名称';
    }
  }
  return { p, sources, conflicts };
}
