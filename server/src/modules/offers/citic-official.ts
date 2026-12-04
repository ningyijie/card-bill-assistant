import { createHash } from 'node:crypto';
import { DomUtils } from 'htmlparser2';
import type { Element, ParentNode } from 'domhandler';
import { addDays, fromYmd, ymd } from '../../lib/dates';
import { normalizedName } from './compare';
import { offerSchema } from './rules';
import type { RewardOfferInput } from './rules';

export interface OfficialEntry { key: string; review: 'ready' | 'draft'; rule: RewardOfferInput }

const bank = '中信银行';
export const citicOfferSources = [
  { key: 'citic-365', name: '中信精彩365 · 支付立减', bank,
    url: 'https://creditcard.ecitic.com/h5/youhui/250530/index.html',
    initialMerchants: ['海底捞', '肯德基', '美宜佳', '名创优品', '屈臣氏', '华润万家', '麦德龙', 'Olé精品超市', '中国石化'] },
  { key: 'citic-365-redeem', name: '中信精彩365 · 优惠券兑换', bank,
    url: 'https://creditcard.ecitic.com/jieshao/jieshao09.html', initialMerchants: ['海底捞', '奈雪', '百果园', '朴朴超市'] },
  { key: 'citic-9-points', name: '中信9分享兑', bank,
    url: 'https://creditcard.ecitic.com/jieshao/jieshao06.html',
    initialMerchants: ['奈雪', '喜茶', '星巴克', '霸王茶姬', '古茗', '蜜雪冰城', '京东', '天猫', '名创优品', '滴滴'] },
  { key: 'citic-9-video', name: '中信9元享看', bank,
    url: 'https://creditcard.ecitic.com/jieshao/jieshao07.html', initialMerchants: ['电影票', '优酷', '腾讯视频'] },
  { key: 'citic-99365', name: '中信99365 · 消费达标', bank,
    url: 'https://creditcard.ecitic.com/jieshao/jieshao08.html', initialMerchants: ['99365', '99365每天生活更优惠'] },
  { key: 'citic-overseas', name: '中信境外优惠', bank, url: 'https://creditcard.citicbank.cn/jingwai.shtml' },
  { key: 'citic-notices', name: '中信优惠活动公告', bank, url: 'https://creditcard.ecitic.com/gonggao/index.shtml' },
] as const;

type CiticSource = typeof citicOfferSources[number];

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();
const content = (node: Element | undefined) => node ? tidy(DomUtils.textContent(node)) : '';
const bankDate = (year: string, month: string, day: string) => `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
const chineseDate = '(20[0-9]{2})年\\s*(\\d{1,2})月\\s*(\\d{1,2})日';

function classElements(node: ParentNode, token: string) {
  return DomUtils.findAll((item) => item.attribs.class?.split(/\s+/).includes(token) ?? false, node.children);
}

function ruleEntry(source: CiticSource, key: string, rule: Partial<RewardOfferInput>, review: OfficialEntry['review'] = 'ready'): OfficialEntry {
  return { key, review, rule: offerSchema.parse({
    title: source.name, kind: 'activity', bankName: source.bank, discount: { type: 'service' }, sourceUrl: source.url, ...rule,
  }) };
}

function keyed(source: CiticSource, identity: string) {
  return `${source.key}:${createHash('sha256').update(identity).digest('hex')}`;
}

function parsePaymentOffers(source: CiticSource, document: ParentNode): OfficialEntry[] {
  const page = tidy(DomUtils.innerText(document.children));
  const rangePattern = `${chineseDate}\\s*至\\s*(?:(20[0-9]{2})年)?\\s*(\\d{1,2})月\\s*(\\d{1,2})日`;
  const range = page.match(new RegExp(`活动时间\\s*[:：]\\s*${rangePattern}`));
  const detail = classElements(document, 'rule_detail')[0];
  const rules = content(detail);
  const detailRange = rules.match(new RegExp(`${rangePattern}\\s*期间每日\\s*(\\d{1,2})点起`));
  const detailTiers = [...rules.matchAll(/满\s*(\d+)\s*元?随机立?减最高\s*(\d+)\s*元\s*[（(](微信支付|支付宝)[）)]/g)];
  if (!range || !detail || !detailRange || !detailTiers.length) throw new Error('支付立减活动缺少日期或档位细则');

  const startOf = (hit: RegExpMatchArray) => bankDate(hit[1], hit[2], hit[3]);
  const endOf = (hit: RegExpMatchArray) => bankDate(hit[4] ?? hit[1], hit[5], hit[6]);
  const startsOn = [startOf(range), startOf(detailRange)].sort()[1];
  const endsOn = [endOf(range), endOf(detailRange)].sort()[0];
  const totalUses = rules.match(/每自然月(?:可参与|限)\s*(\d{1,3})\s*次/)?.[1];
  const usage = new Map(DomUtils.getElementsByTagName('p', detail.children, true).flatMap((paragraph) => {
    const match = content(paragraph).match(/^[（(]\d+[）)]\s*([^：:]{1,40})[：:](.+)$/);
    return match ? [[normalizedName(match[1]), match[2]] as const] : [];
  }));
  const entries = new Map<string, OfficialEntry>();
  for (const [channel, label, heading] of [
    ['wechat', '微信支付', '微信满立减'], ['alipay', '支付宝', '支付宝满立减'],
  ] as const) {
    const section = classElements(document, 'tit_j').find((item) => content(item) === heading)?.parent;
    const groups = section ? classElements(section, 'nr_j') : [];
    if (!groups.length) throw new Error(`支付立减活动缺少${label}商户列表`);
    for (const group of groups) {
      const caption = content(classElements(group, 'tit1_j')[0]);
      const amount = caption.match(/^满\s*(\d+)\s*元随机立?减最高\s*(\d+)\s*元$/);
      const merchants = classElements(group, 'li_j').map((item) => content(DomUtils.getElementsByTagName('p', item.children, true)[0]));
      if (!amount || !merchants.length || merchants.some((merchant) => !merchant)) throw new Error(`支付立减活动的${label}档位信息不完整`);
      if (!detailTiers.some((tier) => tier[1] === amount[1] && tier[2] === amount[2] && tier[3] === label)) {
        throw new Error(`支付立减活动的${label}档位与细则不一致`);
      }
      for (const merchant of merchants) {
        const name = normalizedName(merchant);
        const key = name === '海底捞' && channel === 'wechat' && amount[1] === '200'
          ? `${source.key}:haidilao:wechat` : keyed(source, `${name}:${channel}:${amount[1]}`);
        const scope = usage.get(name);
        entries.set(key, ruleEntry(source, key, {
          title: `中信精彩365 · ${name === '海底捞' ? name : merchant}${label}`, merchants: [merchant],
          startsOn, endsOn, startsAt: `${detailRange[7].padStart(2, '0')}:00`, channels: [channel],
          threshold: Number(amount[1]), discount: { type: 'random', max: Number(amount[2]) },
          entry: [scope, totalUses && `每位客户同渠道同档位每月限 ${totalUses} 次。`,
            '动卡空间 → 优惠·积分 → 美食优惠，核对适用门店和名额。'].filter(Boolean).join(' '),
          cycle: totalUses ? 'month' : undefined, totalUses: totalUses ? Number(totalUses) : undefined,
          stacking: rules.includes('不可叠加多个立减优惠') ? '同一订单限用一种优惠' : undefined,
          limited: true, sourceText: caption,
        }));
      }
    }
  }
  return [...entries.values()];
}

function parseRedemptionOffers(source: Extract<CiticSource, { initialMerchants: readonly string[] }>, document: ParentNode): OfficialEntry[] {
  const tables = DomUtils.getElementsByTagName('table', document.children, true).map((table) =>
    DomUtils.getElementsByTagName('tr', table.children, true).map((row) =>
      DomUtils.getElementsByTagName('td', row.children, false).map(content)));
  const rows = new Map(tables.flat().map(([label, ...cells]) => [label, cells.join(' ')]));
  const range = rows.get('活动时间')?.match(new RegExp(`${chineseDate}\\s*至\\s*${chineseDate}`));
  const rules = rows.get('活动规则') ?? '';
  const audience = rows.get('活动对象') ?? '';
  const rewards = rows.get('活动奖励') ?? '';
  const tiers = [...new Set(rules.match(/\d{3,6}(?=\s*元)/g))];
  if (!range || !tiers.length || !audience.includes('主卡')) throw new Error('官网页面缺少活动日期、适用资格或达标规则');
  const claimAt = rules.match(/每日\s*(\d{1,2}:\d{2})/)?.[1]?.padStart(5, '0');
  const shared = {
    startsOn: bankDate(range[1], range[2], range[3]), endsOn: bankDate(range[4], range[5], range[6]), claimAt,
    needsEligibility: true, requiresClaim: true, limited: true,
  } as const;
  const tierText = `每自然月消费达标档位 ${tiers.join(' / ')} 元。`;
  if (source.key === 'citic-9-video') {
    const gifts = tables.find(([header]) => header?.[0] === '好礼内容' && header[1] === '兑换价格')?.slice(1);
    if (!gifts?.length || gifts.some(([gift, price]) => !gift || !/^\d+(?:\.\d{1,2})?元\//.test(price ?? ''))) {
      throw new Error('官网页面缺少9元享看兑换商品或价格');
    }
    return gifts.map(([gift, price, scope]) => {
      const merchant = source.initialMerchants.find((name) => gift.startsWith(name)) ?? gift;
      return ruleEntry(source, keyed(source, normalizedName(gift)), {
        ...shared, title: `${source.name} · ${gift}`, merchants: [merchant],
        entry: `官网示例价 ${price}。${scope ? `${scope}。` : ''}${tierText}请在动卡空间「9元享看」核对所需档位、名额和资格。`,
        sourceText: [gift, price, scope, rules].filter(Boolean).join('\n'),
      });
    });
  }
  if (source.key === 'citic-99365') {
    if (!['9元享看', '9分享兑', '精彩365'].every((name) => rewards.includes(name))) throw new Error('官网页面缺少99365兑换专区');
    return [ruleEntry(source, source.key, {
      ...shared, merchants: [...source.initialMerchants],
      entry: `${tierText}持卡时长及主卡资格以官网为准。对应权益在9元享看、9分享兑、精彩365中任选一个专区使用，进入动卡空间核对。`,
      sourceText: [audience, rewards, rules].join('\n'),
    })];
  }
  const isPoints = source.key === 'citic-9-points';
  const offers = isPoints ? [rewards, ...['咖啡奶茶场景', '线上购物场景', '用车出行场景'].map((name) => rows.get(name) ?? '')].join('\n') : rewards;
  const merchants = source.initialMerchants.filter((merchant) => offers.includes(merchant));
  if (!merchants.length || !offers.includes('券')) throw new Error('官网页面缺少适用商户，请在动卡空间核对');
  const cost = isPoints ? offers.match(/权益\s*\+\s*(\d+)\s*积分/)?.[1] : undefined;
  if (isPoints && !cost) throw new Error('官网页面缺少积分兑换条件，请在动卡空间核对');
  const entry = [
    `在动卡空间搜索「${isPoints ? '9分享兑' : '精彩365'}」，核对本期品牌、档位及库存。`, tierText,
    isPoints ? `主卡资格及持卡时长以活动页为准。兑换需对应档位权益和 ${cost} 积分。`
      : /0元档/.test(rows.get('活动内容') ?? '') ? '0 元档可直接购券，券种和价格以 App 为准。' : '',
  ].join(' ').trim();
  return [ruleEntry(source, source.key, { ...shared, merchants, entry, sourceText: [offers, rules].join('\n') })];
}

function parseOverseasOffers(source: CiticSource, document: ParentNode, now: Date) {
  const items = classElements(document, 'tc_text');
  if (!items.length) throw new Error('官网页面缺少境外活动列表');
  return items.flatMap((item) => {
    const title = content(classElements(item, 'hd_tit')[0]);
    const summary = content(classElements(item, 'hd_txt')[0]);
    const dates = content(classElements(item, 'hd_date')[0]).match(/(20\d{2})\/(\d{1,2})\/(\d{1,2})\s*[-至]\s*(20\d{2})\/(\d{1,2})\/(\d{1,2})/);
    const url = classElements(item, 'qrbtn')[0]?.attribs['data-href'];
    if (!title || !dates || !url || !/^https:\/\/creditcard\.(?:ecitic\.com|citicbank\.cn)\/h5\/youhui\/[\w/-]+\.html$/.test(url)) return [];
    const startsOn = bankDate(dates[1], dates[2], dates[3]);
    const endsOn = bankDate(dates[4], dates[5], dates[6]);
    if (endsOn < ymd(now)) return [];
    return [ruleEntry(source, keyed(source, new URL(url).pathname), {
      title, startsOn, endsOn, sourceUrl: url, sourceText: summary || undefined, needsEligibility: true,
    }, 'draft')];
  });
}

function parseOfferNotices(source: CiticSource, document: ParentNode, now: Date) {
  const links = classElements(document, 'gg_tit');
  if (!links.length) throw new Error('官网页面缺少公告列表');
  const since = ymd(addDays(fromYmd(ymd(now)), -120));
  return links.flatMap((link) => {
    const title = content(link);
    const date = link.parent && tidy(DomUtils.textContent(link.parent)).match(/\((20\d{2}-\d{2}-\d{2})\)$/)?.[1];
    const href = link.attribs.href;
    if (!date || date < since || !href || !/^\/gonggao\/news_\d+(?:_\d+)?\.shtml$/.test(href)
      || !/^关于(?:开展.+(?:消费|营销|返现|立减|优惠|兑换).*活动|.+(?:权益焕新|权益升级)).+公告$/.test(title)) return [];
    return [ruleEntry(source, keyed(source, href), { title, sourceUrl: new URL(href, source.url).href, needsEligibility: true }, 'draft')];
  }).slice(0, 20);
}

export function parseCiticPage(source: CiticSource, document: ParentNode, now = new Date()): OfficialEntry[] {
  if (source.key === 'citic-365') return parsePaymentOffers(source, document);
  if (source.key === 'citic-overseas') return parseOverseasOffers(source, document, now);
  if (source.key === 'citic-notices') return parseOfferNotices(source, document, now);
  return parseRedemptionOffers(source, document);
}
