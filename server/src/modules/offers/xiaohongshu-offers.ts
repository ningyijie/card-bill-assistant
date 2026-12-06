import { createHash } from 'node:crypto';
import { ymd } from '../../lib/dates';
import { normalizedName } from './compare';
import type { RewardCard } from './compare';
import { offerSchema } from './rules';
import type { RewardOfferInput } from './rules';
import { wechatBanksIn } from './wechat-articles';
import type { OfferArticleEvidence } from './wechat-articles';
import { knownCardProductsIn, matchWechatCardOffers, verifyWechatCardOffers } from './wechat-card-offers';

const resale = /权益变现|闲置权益|出(?:售|闲置).{0,8}(?:券|权益)|(?:收|转让)权益|代抢|求购|有要的吗/;
const bankKey = (name: string) => normalizedName(name).replace(/^中国/, '');

export interface XiaohongshuEvidence extends OfferArticleEvidence {
  postedOn?: string;
}

function voucherOffers(article: XiaohongshuEvidence, cards: RewardCard[], merchants: string[]) {
  const text = article.text.normalize('NFKC').replace(/(?<=\d),(?=\d{3}\b)/g, '').replace(/\s+/g, '');
  const banks = [...new Map(wechatBanksIn(text + article.title, cards.map(({ bankName }) => bankName))
    .map((bank) => [bankKey(bank), bank])).values()];
  if (banks.length !== 1 || !/信用卡|持卡人/.test(text) || knownCardProductsIn(text, banks[0]).length
    || /联名(?:信用)?卡|指定卡种|仅限[^，。]{0,24}(?:白金卡|信用卡)|新户专享/.test(text)) return [];
  const range = text.match(/(20\d{2})年(\d{1,2})月(\d{1,2})日(?:至|到|~|-|—)(20\d{2})年(\d{1,2})月(\d{1,2})日/);
  if (!range) return [];
  const date = (index: number) => [range[index], range[index + 1].padStart(2, '0'), range[index + 2].padStart(2, '0')].join('-');
  const terms = text.matchAll(/(?:无消费门槛|(?:自然月|月|当月)消费满(\d{1,6})元)(?:可享|即可|可)?[-—:：]?[¥￥]?(\d{1,6}(?:\.\d{1,2})?)元(?:购买|兑换|购)([^0-9，,。；;]{2,20})(\d{1,6})元(?:通用)?代金券/g);
  const found: RewardOfferInput[] = [];
  for (const [evidence, spend, price, name, face] of terms) {
    const merchant = merchants.find((candidate) => normalizedName(candidate) === normalizedName(name));
    if (!merchant || Number(price) >= Number(face)) continue;
    const eligibility = spend ? '月消费满' + spend + '元' : '无消费门槛';
    const entry = text.includes('动卡空间')
      ? ['动卡空间', text.includes('精彩365') && '精彩365', '搜索' + merchant + '，核对所需权益和库存'].filter(Boolean).join(' → ')
      : undefined;
    // 兑换价和月消费条件来自海报，消费门槛不能当作单笔支付门槛。
    const rule = offerSchema.safeParse({
      title: [banks[0], merchant, eligibility + '，' + price + '元购' + face + '元券'].join(' · '),
      kind: 'activity', bankName: banks[0], merchants: [merchant], channels: entry ? ['bank_app'] : [],
      startsOn: date(1), endsOn: date(4), discount: { type: 'service' }, cycle: 'month',
      needsEligibility: true, requiresClaim: true, limited: /数量有限|先到先得/.test(text), entry,
      sourceText: evidence, sourceUrl: article.url,
    });
    if (rule.success) found.push(rule.data);
  }
  return found;
}

export function xiaohongshuDrafts(article: XiaohongshuEvidence, cards: RewardCard[], merchants: string[], today: string) {
  if (resale.test(article.title + '\n' + article.text)) return [];
  const vouchers = voucherOffers(article, cards, merchants);
  const matched = vouchers.length
    ? vouchers.flatMap((rule) => matchWechatCardOffers([rule], cards))
    : matchWechatCardOffers(verifyWechatCardOffers(article, cards, merchants, true).rules, cards);
  const recent = article.postedOn && article.postedOn <= today
    && Date.parse(today) - Date.parse(article.postedOn) <= 90 * 86_400_000;
  return matched.flatMap(({ rule, fingerprint }) => {
    if (rule.endsOn ? rule.endsOn < today : rule.kind === 'activity' && !recent) return [];
    // 优惠条款相同的笔记使用同一个指纹，搜索结果的加密 ID 和海报地址不参与。
    const digest = vouchers.length ? createHash('sha256').update(JSON.stringify([
      rule.bankName, normalizedName(rule.title), rule.startsOn, rule.endsOn, rule.cardIds,
    ])).digest('hex') : fingerprint;
    const source = ['小红书（Apify）', article.postedOn && '发布于 ' + article.postedOn, article.title].filter(Boolean).join(' · ');
    return [{
      rule: { ...rule, sourceText: [source, rule.sourceText].filter(Boolean).join('\n').slice(0, 4000) },
      fingerprint: digest,
    }];
  });
}

export function noteDate(value: string | null | undefined, timestamp: number | null | undefined) {
  const date = new Date(timestamp ?? value ?? NaN);
  return Number.isFinite(date.getTime()) ? ymd(date) : undefined;
}
