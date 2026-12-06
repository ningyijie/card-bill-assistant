import { DomUtils, parseDocument } from 'htmlparser2';
import { z } from 'zod';
import { config } from '../../config';
import { decrypt, encrypt } from '../../lib/crypto';
import { prisma } from '../../lib/prisma';
import { normalizedName } from './compare';
import type { RewardOfferInput } from './rules';
import { rewardCards } from './service';
import { boundedOfferDocument } from './sources';
import { wechatBanksIn } from './wechat-articles';
import { matchWechatCardOffers, verifyWechatCardOffers } from './wechat-card-offers';

export const communityPlatforms = {
  xiaohongshu: { name: '小红书', domain: 'xiaohongshu.com', search: 'https://www.xiaohongshu.com/search_result/', parameter: 'keyword' },
  smzdm: { name: '什么值得买', domain: 'smzdm.com', search: 'https://search.smzdm.com/', parameter: 's' },
} as const;
export type CommunityPlatform = keyof typeof communityPlatforms;
export type CommunityLead = { platform: CommunityPlatform; title: string; url: string; excerpt?: string; draft?: RewardOfferInput };
type Platform = CommunityPlatform;
type Lead = CommunityLead;
const platforms = communityPlatforms;

const smzdmCreditCards = 'https://www.smzdm.com/zy/category/av6ko9y/';
export const smzdmCreditCardOffers = 'https://www.smzdm.com/zy/specialty/app6lu22o/';
const searchKey = 'offerCommunitySearchToken';
export const communitySearchSettings = z.object({ token: z.string().trim().regex(/^tvly-[a-zA-Z0-9_-]{5,104}$/, '请输入 Tavily API Key').nullable() });

async function storedKey() {
  return prisma.appSetting.findUnique({ where: { key: searchKey } });
}

export async function communitySearchStatus() {
  return { configured: Boolean((await storedKey())?.value) };
}

export async function setCommunitySearchToken({ token }: z.infer<typeof communitySearchSettings>) {
  if (token) {
    const value = Buffer.from(encrypt(config.encryptionKey, token)).toString('base64');
    await prisma.appSetting.upsert({ where: { key: searchKey }, create: { key: searchKey, value }, update: { value } });
  } else {
    await prisma.appSetting.deleteMany({ where: { key: searchKey } });
  }
  searches.clear();
}

export function articleAddress(platform: Platform, raw: string): { url: URL; id: string } | undefined {
  let url: URL;
  try { url = new URL(raw); } catch { return; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 600) return;
  if (platform === 'xiaohongshu') {
    if (!['www.xiaohongshu.com', 'xiaohongshu.com'].includes(url.hostname)) return;
    const id = url.pathname.match(/^\/(?:explore|discovery\/item)\/([a-f\d]{24})\/?$/i)?.[1];
    if (!id) return;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (!['xsec_token', 'xsec_source'].includes(key)) url.searchParams.delete(key);
    return { url, id };
  }
  if (!['www.smzdm.com', 'post.smzdm.com', 'post.m.smzdm.com', 'm.smzdm.com', 'faxian.smzdm.com'].includes(url.hostname)) return;
  const id = url.pathname.match(/^\/p\/([a-z\d]{5,20})\/?$/i)?.[1];
  if (!id) return;
  url.pathname = '/p/' + id + '/';
  url.search = '';
  url.hash = '';
  return { url, id };
}

const htmlText = (text: string) => text.replace(/\s+/g, ' ').trim();

function fromSmzdmCreditCards(html: string): Lead[] {
  const document = parseDocument(html);
  const entries = DomUtils.getElementsByTagName('a', document.children, true);
  return entries.flatMap((anchor): Lead[] => {
    const classes = anchor.attribs.class?.split(/\s+/) ?? [];
    if (!classes.some((name) => ['haowen-item', 'side-haojia-max', 'recommend-haowen-item'].includes(name))) return [];
    const address = articleAddress('smzdm', anchor.attribs.href ?? '');
    const title = htmlText(anchor.attribs.title ?? '');
    if (!address || !title) return [];
    const body = DomUtils.findOne((node) => node.attribs.class === 'haowen-content', anchor.children);
    return [{ platform: 'smzdm', title, url: address.url.href, excerpt: body ? htmlText(DomUtils.textContent(body)) : undefined }];
  });
}

const smzdmCache = new Map<string, { expires: number; data: Promise<Lead[]> }>();
export function smzdmArticles(address: typeof smzdmCreditCards | typeof smzdmCreditCardOffers = smzdmCreditCards) {
  const cached = smzdmCache.get(address);
  if (cached && cached.expires > Date.now()) return cached.data;
  const data = (async () => {
    const response = await fetch(address, { redirect: 'error', signal: AbortSignal.timeout(4_000), headers: { Accept: 'text/html' } });
    if (!response.ok) { await response.body?.cancel(); throw new Error('什么值得买公开频道暂时不可用'); }
    const entries = fromSmzdmCreditCards(await boundedOfferDocument(response));
    if (!entries.length) throw new Error('什么值得买公开频道暂时没有可读取的条目');
    return entries;
  })().catch((reason) => {
    if (smzdmCache.get(address)?.data === data) smzdmCache.delete(address);
    throw reason;
  });
  smzdmCache.set(address, { expires: Date.now() + 30 * 60_000, data });
  return data;
}

const indexedResults = z.object({ results: z.array(z.unknown()).max(30) });
const indexedHit = z.object({ url: z.string(), title: z.string(), content: z.string().optional() });
const searches = new Map<string, { expires: number; data: Promise<Lead[]> }>();

function indexedArticles(keyword: string, platform: Platform, token: string) {
  const cacheKey = platform + ':' + keyword.toLowerCase();
  const cached = searches.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.data;
  if (searches.size >= 100) searches.delete(searches.keys().next().value!);
  const data = (async () => {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6_000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: keyword, include_domains: [platforms[platform].domain],
        search_depth: 'basic', auto_parameters: false, max_results: 5, include_answer: false, include_raw_content: false }),
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error('联网搜索暂时不可用'); }
    const payload = indexedResults.parse(JSON.parse(await boundedOfferDocument(response, 400_000)));
    return payload.results.flatMap((raw): Lead[] => {
      const result = indexedHit.safeParse(raw);
      if (!result.success) return [];
      const { url, title, content } = result.data;
      const address = articleAddress(platform, url);
      return address && htmlText(title)
        ? [{ platform, title: htmlText(title), url: address.url.href, excerpt: content && htmlText(content) }]
        : [];
    });
  })().catch((reason) => {
    if (searches.get(cacheKey)?.data === data) searches.delete(cacheKey);
    throw reason;
  });
  searches.set(cacheKey, { data, expires: Date.now() + 20 * 60_000 });
  return data;
}

function snippet(text: string | undefined, term: string) {
  if (!text) return undefined;
  const at = text.toLowerCase().indexOf(term.toLowerCase());
  const start = Math.max(0, at - 35);
  return (start > 0 ? '…' : '') + text.slice(start, start + 138) + (text.length > start + 138 ? '…' : '');
}

export async function searchCommunityOffers(merchant: string) {
  const term = merchant.replace(/(?:\d[ -]?){12,}/g, '').trim();
  const keyword = term + ' 信用卡 优惠';
  const links = Object.entries(platforms).map(([platform, value]) => {
    const url = new URL(value.search);
    url.searchParams.set(value.parameter, keyword);
    return { platform: platform as Platform, name: value.name, url: url.href };
  });
  if (!normalizedName(term)) return { leads: [] as Lead[], links: [], configured: false, unavailable: [] as string[] };

  const encrypted = await storedKey();
  let token: string | undefined;
  try { if (encrypted?.value) token = decrypt(config.encryptionKey, Buffer.from(encrypted.value, 'base64')); } catch { /* 可重新设置搜索密钥 */ }
  const tasks = [{ name: '什么值得买公开频道', work: smzdmArticles() }];
  if (token) {
    for (const platform of Object.keys(platforms) as Platform[]) {
      tasks.push({ name: platforms[platform].name, work: indexedArticles(keyword, platform, token) });
    }
  }
  const results = await Promise.allSettled(tasks.map(({ work }) => work));
  const unavailable = results.flatMap((result, i) => result.status === 'rejected' ? [tasks[i].name] : []);
  if (encrypted?.value && !token) unavailable.push('联网搜索密钥');
  const leads = new Map<string, Lead>();
  const target = normalizedName(term);
  const offerTerms = /信用卡|持卡|白金卡|积分兑|刷卡|绑卡|银联|万事达|Visa|运通/i;
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const lead of result.value) {
      const text = lead.title + ' ' + (lead.excerpt ?? '');
      if (!normalizedName(text).includes(target) || !offerTerms.test(text)) continue;
      const id = lead.platform + ':' + articleAddress(lead.platform, lead.url)?.id;
      if (!leads.has(id)) leads.set(id, { ...lead, title: lead.title.slice(0, 120), excerpt: snippet(lead.excerpt, term) });
    }
  }
  const matching = [...leads.values()];
  if (matching.length) {
    const cards = await rewardCards();
    const bankNames = cards.map(({ bankName }) => bankName);
    for (const lead of matching) {
      const article = { url: lead.url, title: lead.title, text: lead.excerpt ?? '' };
      const banks = new Set(wechatBanksIn(article.title + ' ' + article.text, bankNames)
        .map((name) => normalizedName(name).replace(/^中国/, '')));
      if (banks.size !== 1) continue;
      const { rules } = verifyWechatCardOffers(article, cards, [term]);
      const drafts = matchWechatCardOffers(rules, cards);
      if (drafts.length === 1) lead.draft = drafts[0].rule;
    }
    matching.sort((left, right) => Number(Boolean(right.draft)) - Number(Boolean(left.draft)));
  }
  return { leads: matching.slice(0, 10), links, configured: Boolean(token), unavailable };
}
