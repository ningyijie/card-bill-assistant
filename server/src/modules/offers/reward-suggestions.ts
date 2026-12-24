import { pointChannels } from './channel-points';
import { customReward, customTarget, extra, type Extra, type Tx } from './portfolio-engine';

type Draft = { source: string; rule: Partial<Extra> & Pick<Extra, 'unit' | 'name' | 'channels'> };

// 每条原文独立拆解。只接受能解释全部金额的简单比例，复杂资格保留在官网条款。
function extract(source: string, month: string): Draft | undefined {
  let text = source.normalize('NFKC').replace(/\s+/g, '').replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  if (text.length > 160 || /不|未|除外|年费|分期|指定|仅限|部分|新户|首|活动|有效|报名|生日|倍|每笔|单笔|逐笔|额外|分别|各自|账单|示例|境外|美元|外币|合并|共享|主附|等级|每周|每日|每季|季度|档|超出|超过|封顶后/.test(text)) return;
  if (/(?:消费|支付|交易)(?:金额|总额)?(?:上限|限额|封顶)|最高(?:可)?返现?[\d.]+%/.test(text)) return;
  const monthLimit = /每(?:个)?(?:自然)?月|单月|月度|月(?:累计|累积|上限|限额|封顶|最多)/.test(text);
  const yearLimit = /每(?:个)?(?:自然)?年|年度|年(?:累计|累积|上限|限额|封顶|最多)/.test(text);
  if (monthLimit && yearLimit) return;
  const cycle = monthLimit ? 'month' : yearLimit ? 'year' : undefined;
  const channels = pointChannels.filter(c => text.includes(c) || (c === '微信' && text.includes('财付通')));
  if (channels.length > 1 && !/合计/.test(text)) return;
  const cash = /返现|立减金|返还|返利/.test(text);
  const miles = /里程|公里/.test(text);
  const points = /积分|积\d+分/.test(text);
  if (Number(cash) + Number(miles) + Number(points) !== 1) return;
  const unit = cash ? '元' : miles ? '里程' : '积分';
  const name = channels.join('、') + '消费' + (cash ? '返现' : unit);
  if (name.length > 32) return;
  const rule: Draft['rule'] = {
    name, unit, channels, cycle, scope: /每(?:位|名|个)?(?:客户|持卡人)/.test(text) ? 'owner' : 'card',
    starts: (yearLimit ? month.slice(0, 4) + '-01' : month) + '-01',
  };
  const cap = text.match(/(?:上限|限额|封顶|最多|最高)(?:为|可|累计|累积|获得|获赠|奖励|返现|返还|积分|里程|达|:|人民币|¥)*(\d+(?:\.\d{1,2})?)(万)?个?(积分|分|公里|里程|元)/);
  if (cap) {
    if ((cash && cap[3] !== '元') || (points && !/分$/.test(cap[3])) || (miles && !/公里|里程/.test(cap[3]))) return;
    rule.cap = +cap[1] * (cap[2] ? 10000 : 1);
    if (rule.cap <= 0 || rule.cap > 1e8) return;
    text = text.replace(cap[0], '');
  }
  if (cash) {
    const match = text.match(/(\d+(?:\.\d{1,4})?)%/);
    if (match) {
      if (+match[1] <= 0 || +match[1] > 100) return;
      rule.rate = Number((+match[1] / 100).toFixed(6));
      text = text.replace(match[0], '');
    }
  } else {
    const match = text.match(/每(?:消费|支付|交易)?满?(?:人民币)?(\d+)?元(?:人民币)?(?:消费|可|获赠|获得|计|累计|累积|积|奖励|获|兑换)*(\d+(?:\.\d{1,6})?)个?(积分|分|里程|公里)/);
    if (match) {
      if (points !== /分$/.test(match[3])) return;
      rule.per = Number(match[1] ?? 1);
      rule.rate = +match[2];
      if (rule.per < 1 || rule.per > 1e8 || rule.rate < 0.000001 || rule.rate > 10000) return;
      text = text.replace(match[0], '');
    }
  }
  const count = text.match(/(?:满|达到|至少)(\d+)笔/);
  if (count) {
    rule.count = +count[1];
    if (!rule.count || rule.count > 10000) return;
    text = text.replace(count[0], '');
  }
  const minimum = text.match(/累计(?:消费|交易|支付)(?:金额)?(?:满|达到)(\d+(?:\.\d{1,2})?)元/);
  if (minimum) {
    rule.minimum = +minimum[1];
    if (!rule.minimum || rule.minimum > 1e8) return;
    text = text.replace(minimum[0], '').replace('且', '');
  }
  if ((!rule.rate && !rule.cap) || /[\d%]|上限|限额|封顶|最高|最多/.test(text)) return;
  // 未支持的支付方式、门槛、币种或定向商户不能默认为全部消费。
  for (const channel of [...channels, '财付通']) text = text.replaceAll(channel, '');
  const rest = text.replace(/人民币|持卡人|客户|本卡|信用卡|每位|每名|每个|自然|每|单月|月度?|年度?|支付|交易|消费|金额|渠道|通过|合计|累计|累积|返现|返还|返利|立减金|积分|里程|奖励|可获|可享|享受|按照|按|的|享|为|和|及|或|可|获|返|元|后|[，,。、:;()]/g, '');
  if (rest) return;
  return { source, rule };
}

export function rewardDrafts(clauses: string[], month: string) {
  const groups = new Map<string, Draft | null>();
  for (const source of clauses) {
    const draft = extract(source, month);
    if (!draft) continue;
    const key = draft.rule.name;
    const previous = groups.get(key);
    if (previous === undefined) groups.set(key, draft);
    else if (JSON.stringify(previous?.rule) !== JSON.stringify(draft.rule)) groups.set(key, null);
  }
  return [...groups.values()].filter((x): x is Draft => !!x);
}

export function previewDraft(draft: Draft, rows: Tx[]) {
  const { rule } = draft;
  const parsed = rule.cycle && extra.safeParse(rule);
  if (!parsed?.success) return draft;
  const r = parsed.data;
  const target = customTarget(r);
  if (target == null) return draft;
  const { amount, count, earned } = customReward(rows, r);
  return { ...draft, preview: {
    name: r.name, annual: r.cycle === 'year', unit: r.unit, cap: r.cap, earned, amount, unknown: count === 0,
    goal: { target, gap: earned >= r.cap ? 0 : Math.max(0, Math.round((target - amount) * 100) / 100),
      countLeft: Math.max(0, r.count - count) },
  } };
}
