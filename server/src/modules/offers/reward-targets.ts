import { inNewCustomerPeriod, upGroup, yue, type Personal, type Tx } from './portfolio-engine';

export type Scenario = {
  label: string;
  rate: string;
  target: number;
  cap: number;
  earned: number;
  gap: number;
};

export type Goal = {
  target?: number;
  gap?: number;
  note?: string;
  scenarios?: Scenario[];
  preferred?: number;
  basis?: string;
  countLeft?: number;
  switchHint?: string;
};

export function spendTarget(target: number, amount: number): Goal {
  return { target, gap: Math.max(0, Math.round((target - amount) * 100) / 100) };
}

// 参考档只返回给界面。个人估算、下一笔试算和推送始终使用已确认的条件。
export function yueTargets(rows: Tx[], p: Personal, month: string): Goal {
  const limit = p.limit ?? 25000;
  const current = Number(month.slice(5));
  const assets = inNewCustomerPeriod(p, month) ? 'high' : p.assets;
  const bands = [
    ['high', '超过20万', '4 / 6 / 8', '8'],
    ['mid', '超过5万至20万', '2 / 3 / 4', '4'],
    ['low', '不超过5万', '1 / 1.5 / 2', '2'],
  ] as const;
  const scenarios = bands.flatMap(([tier, label, rate, birthdayRate]) =>
    [false, true].map(birthday => {
      const example = { limit, assets: tier, birthday: birthday ? current : current % 12 + 1, warn: 90, alert: false };
      const { cap, earned, gap } = yue(rows, example, month)!;
      return { label, rate: birthday ? birthdayRate : rate, target: yue([], example, month)!.gap, cap, earned, gap };
    }));
  const preferred = Math.max(0, bands.findIndex(([tier]) => tier === assets)) * 2 + Number(p.birthday === current);
  const actual = yue(rows, p, month);
  return {
    scenarios, preferred, target: actual ? scenarios[preferred].target : undefined, gap: actual?.gap,
    basis: p.limit ? '按已确认固定额度' : '假设固定额度 ≥ ¥25,000',
    note: '奖励上限为固定额度的 8 倍，最高 20 万分。普通月按 5,000、10,000 元分段，生日月统一倍率。新户前三个自然月按最高资产档。金额按整元估算。',
    switchHint: '后续仍有基础分，可对比其他卡的奖励。',
  };
}

export function upTargets(cards: { id: number; tier?: Personal['tier'] }[], rows: Tx[]): Goal {
  const missing = cards.some(c => !c.tier);
  const scenarios = missing ? [true, false].map(white => {
    const tiers = cards.map(c => ({ id: c.id, white: c.tier ? c.tier === 'white' : white }));
    const { cap, earned, gap } = upGroup(tiers, rows);
    return {
      label: (missing && cards.length > 1 ? '待核卡按' : '') + (white ? '白金卡' : '金卡'),
      rate: white ? '1%' : '0.5%', target: upGroup(tiers, []).gap, cap, earned, gap,
    };
  }) : undefined;
  const tiers = cards.map(c => ({ id: c.id, white: c.tier === 'white' }));
  const current = upGroup(tiers, rows);
  return {
    scenarios,
    target: missing ? undefined : upGroup(tiers, []).gap, gap: missing ? undefined : current.gap,
    countLeft: Math.max(0, 10 - current.count),
    note: '微信、支付宝、云闪付线上消费。白金卡返 1%，月积上限 200，月兑上限 100。金卡返 0.5%，月积上限 100，月兑上限 50。' +
      (cards.length > 1 ? '多卡合计按优先使用白金卡估算。' : ''),
    switchHint: '成长金已达累计上限，后续可换卡。兑换资格另看交易笔数。',
  };
}
