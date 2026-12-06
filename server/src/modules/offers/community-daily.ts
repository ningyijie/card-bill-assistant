import { createHash } from 'node:crypto';
import { DomUtils, parseDocument, parseFeed } from 'htmlparser2';
import { ymd } from '../../lib/dates';
import { prisma } from '../../lib/prisma';
import { withTransactionRetry } from '../../parsers/pipeline';
import { apifyConfigured } from './apify-xiaohongshu';
import { articleAddress, communityPlatforms, smzdmArticles, smzdmCreditCardOffers } from './community-offers';
import type { CommunityLead, CommunityPlatform } from './community-offers';
import { normalizedName } from './compare';
import type { RewardCard } from './compare';
import { commonOfferMerchants } from './intent';
import type { RewardOfferInput } from './rules';
import { knownOfferMerchants, rewardCards, saveOfferInTransaction } from './service';
import { boundedOfferDocument } from './sources';
import { wechatBanksIn } from './wechat-articles';
import { matchWechatCardOffers, verifyWechatCardOffers } from './wechat-card-offers';

const key = 'community-daily';
const offerPrefix = 'community:';
const smzdmFeedUrl = 'https://post.smzdm.com/feed';
const xhsPublicSearch = new URL(communityPlatforms.xiaohongshu.search);
xhsPublicSearch.searchParams.set('keyword', '信用卡 权益 优惠');

async function publicDocument(url: URL | string, limit = 1_500_000) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5_000),
    headers: { Accept: 'text/html, application/rss+xml, application/atom+xml' } });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error('公开页面暂时无法读取');
  }
  return boundedOfferDocument(response, limit);
}

const creditTerms = /信用卡|贷记卡|持卡人|白金卡|银联|万事达|刷卡|绑卡|消费达标|年费|贵宾厅/;
const promoTerms = /立减|满减|满\s*\d+(?:\.\d+)?\s*元?\s*[减返]|优惠|返现|折扣|领券|代金券|权益|兑换|贵宾厅|道路救援|接送机/;

async function readSmzdmFeed() {
  const feed = parseFeed(await publicDocument(smzdmFeedUrl));
  if (!feed) throw new Error('什么值得买未返回可读取的 RSS');
  return feed.items.flatMap(({ title, link, description }): CommunityLead[] => {
    const address = link && articleAddress('smzdm', link);
    if (!title || !address) return [];
    const excerpt = description && DomUtils.textContent(parseDocument(description).children).trim();
    return [{ platform: 'smzdm', title, url: address.url.href, excerpt }];
  });
}

async function readSmzdm() {
  const results = await Promise.allSettled([smzdmArticles(), smzdmArticles(smzdmCreditCardOffers), readSmzdmFeed()]);
  const entries = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
  if (results.every((result) => result.status === 'rejected')) throw new Error('什么值得买的公开频道和 RSS 暂不可读。');
  return { entries, partial: results.some((result) => result.status === 'rejected') };
}

async function readXiaohongshu() {
  const page = parseDocument(await publicDocument(xhsPublicSearch));
  const entries = DomUtils.getElementsByTagName('a', page.children, true).flatMap((anchor): CommunityLead[] => {
    const href = anchor.attribs.href;
    if (!href || !URL.canParse(href, xhsPublicSearch.href)) return [];
    const address = articleAddress('xiaohongshu', new URL(href, xhsPublicSearch).href);
    if (!address) return [];
    const title = (anchor.attribs.title || DomUtils.textContent(anchor)).trim();
    return [{ platform: 'xiaohongshu', title, url: address.url.href }];
  });
  if (!entries.length) throw new Error('小红书免登录搜索暂未返回可读取的笔记。');
  return { entries, partial: false };
}

const readers = { smzdm: readSmzdm, xiaohongshu: readXiaohongshu };

function eligiblePublicEntries(entries: CommunityLead[], cards: RewardCard[]) {
  const banks = cards.map(({ bankName }) => bankName);
  const owned = new Set(banks.map((bank) => normalizedName(bank).replace(/^中国/, '')));
  const candidates = new Map<string, CommunityLead>();
  for (const entry of entries) {
    const text = entry.title + '\n' + (entry.excerpt ?? '');
    if (!creditTerms.test(text) || !promoTerms.test(text) || /^(?:已过期|已结束)/.test(entry.title)) continue;
    const mentioned = wechatBanksIn(text, banks);
    if (mentioned.length && mentioned.every((name) => !owned.has(normalizedName(name).replace(/^中国/, '')))) continue;
    const address = articleAddress(entry.platform, entry.url);
    if (address && !candidates.has(address.id)) candidates.set(address.id, entry);
  }
  return [...candidates.values()];
}

function articleFormat(text: string) {
  return text.replace(/(?<!\d)(?=\d{1,2}、[\p{Script=Han}])/gu, '\n').trim().slice(0, 16_000);
}

function namedMerchants(text: string) {
  const names = text.normalize('NFKC').matchAll(/(?:在|前往)([\p{L}\p{N}·]{2,14}?)(?:APP|App|小程序|指定门店|门店)?(?:单笔)?(?:消费|下单|支付)满|(?:适用商户|适用品牌)[:：]\s*([\p{L}\p{N}·]{2,14})/gu);
  return [...new Set([...names].map(([, venue, label]) => venue ?? label))]
    .filter((name) => !/^(?:指定|任意|银行|活动|实体)|(?:线上|线下)$/.test(name));
}

async function readArticle(lead: CommunityLead) {
  try {
    const page = parseDocument(await publicDocument(lead.url));
    const container = DomUtils.findOne((node) => node.name === 'article' || node.attribs.id === 'articleContent'
      || node.attribs.id === 'noteContainer' || /(?:^|\s)(?:article-content|note-content)(?:\s|$)/.test(node.attribs.class ?? ''), page.children);
    if (container) {
      const paragraphs = DomUtils.findAll((node) => /^(?:p|li|h[1-4])$/.test(node.name), container.children);
      const text = (paragraphs.length ? paragraphs.map(DomUtils.textContent).join('\n') : DomUtils.textContent(container)).trim();
      if (text && promoTerms.test(text)) return text;
    }
    const meta = DomUtils.findOne((node) => node.name === 'meta' && node.attribs.property === 'og:description', page.children);
    const description = meta?.attribs.content?.trim();
    if (description && creditTerms.test(description) && promoTerms.test(description)) return description;
  } catch { /* 正文可能要求验证，仍可使用公开列表或 RSS 中的片段。 */ }
  return lead.excerpt ?? '';
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function draftEntry(lead: CommunityLead, rule: RewardOfferInput) {
  const { sourceUrl, sourceText, cardIds: _cards, ...details } = rule;
  const condition = details.merchants.length && details.startsOn && details.endsOn && details.discount.type !== 'service';
  const scope = condition ? [] : [lead.platform, articleAddress(lead.platform, lead.url)!.id];
  const digest = hash([scope, details]);
  return { rule: { ...rule, sourceText: sourceText?.slice(0, 1000) },
    sourceKey: offerPrefix + digest, fingerprint: digest };
}

async function collectDrafts(entries: CommunityLead[], cards: RewardCard[], merchants: string[], today: string) {
  const selected = eligiblePublicEntries(entries, cards);
  const drafts = new Map<string, ReturnType<typeof draftEntry>>();
  // 每站限制正文请求量，防止一次同步拉取过多网页。
  for (const [index, lead] of selected.slice(0, 20).entries()) {
    const excerpt = lead.excerpt?.trim() ?? '';
    const title = lead.title.trim().slice(0, 120);
    const article = (text: string) => ({ url: lead.url, title, text: articleFormat(text || title) });
    const verified = (text: string) => verifyWechatCardOffers(article(text), cards,
      [...new Set([...merchants, ...namedMerchants(text || title)])], true).rules;
    let rules = verified(excerpt);
    if (index < 6 && !rules.length) {
      const body = await readArticle(lead);
      if (body && body !== excerpt) rules = verified(body);
    }
    for (const { rule } of matchWechatCardOffers(rules, cards)) {
      if ((rule.endsOn && rule.endsOn < today) || /(?:活动|优惠|权益)(?:现)?已(?:结束|过期|取消)/.test(rule.sourceText ?? '')) continue;
      const draft = draftEntry(lead, rule);
      if (!drafts.has(draft.sourceKey)) drafts.set(draft.sourceKey, draft);
    }
  }
  return [...drafts.values()];
}

export async function communityDailyStatus() {
  const [state, drafts] = await Promise.all([
    prisma.rewardSource.findUnique({ where: { key } }),
    prisma.rewardOffer.count({ where: { review: 'draft', sourceKey: { startsWith: offerPrefix } } }),
  ]);
  return { enabled: state?.enabled ?? true, lastAttempt: state?.lastAttempt ?? null, lastSuccess: state?.lastSuccess ?? null,
    error: state?.error ?? null, drafts };
}

export async function configureCommunityDaily(enabled: boolean) {
  await prisma.rewardSource.upsert({ where: { key }, create: { key, enabled }, update: { enabled } });
}

let runningDaily: Promise<{ updated: number; duplicates: number; warning: string | null }> | undefined;

export function refreshCommunityDaily(manual = false, now = new Date()) {
  if (!runningDaily) runningDaily = runOnce(manual, now).finally(() => { runningDaily = undefined; });
  return runningDaily;
}

async function runOnce(manual: boolean, now: Date) {
  const empty = { updated: 0, duplicates: 0, warning: null as string | null };
  const currentDate = ymd(now);
  const started = await withTransactionRetry(() => prisma.$transaction(async (tx) => {
    const state = await tx.rewardSource.findUnique({ where: { key } });
    if (!manual && (state?.enabled === false || state?.lastAttempt && ymd(state.lastAttempt) === currentDate)) return false;
    await tx.rewardSource.upsert({ where: { key }, create: { key, enabled: true, lastAttempt: now }, update: { lastAttempt: now } });
    return true;
  }, { isolationLevel: 'Serializable' }));
  if (!started) return empty;
  try {
    const cards = await rewardCards();
    if (!cards.length) {
      const warning = '暂无启用的信用卡。';
      await prisma.rewardSource.update({ where: { key }, data: { error: warning } });
      return { ...empty, warning };
    }
    const merchants = [...new Set([...await knownOfferMerchants(), ...commonOfferMerchants])];
    const platforms: CommunityPlatform[] = (await apifyConfigured()) ? ['smzdm'] : ['smzdm', 'xiaohongshu'];
    const results = await Promise.allSettled(platforms.map((platform) => readers[platform]()));
    const warnings: string[] = [];
    let updated = 0;
    let duplicates = 0;
    for (const [index, result] of results.entries()) {
      const name = communityPlatforms[platforms[index]].name;
      if (result.status === 'rejected') {
        warnings.push(platforms[index] === 'xiaohongshu' ? '小红书免登录搜索暂未返回可读取的笔记。' : name + '的公开来源暂不可读。');
        continue;
      }
      if (result.value.partial) warnings.push(name + '部分公开来源暂不可读。');
      const drafts = await collectDrafts(result.value.entries, cards, merchants, currentDate);
      for (const { rule, sourceKey, fingerprint } of drafts) {
        const created = await withTransactionRetry(() => prisma.$transaction(async (tx) => {
          if (await tx.rewardOffer.findUnique({ where: { sourceKey }, select: { id: true } })) return false;
          await saveOfferInTransaction(tx, rule, 'draft', undefined, { sourceKey, fingerprint });
          return true;
        }, { isolationLevel: 'Serializable' }));
        if (created) updated++;
        else duplicates++;
      }
    }
    const warning = warnings.join(' ') || null;
    await prisma.rewardSource.update({ where: { key }, data: {
      ...(results.some((result) => result.status === 'fulfilled') ? { lastSuccess: new Date() } : {}),
      error: warning,
    } });
    return { updated, duplicates, warning };
  } catch (error) {
    await prisma.rewardSource.update({ where: { key }, data: { error: '同步中断，请稍后重试。' } });
    throw error;
  }
}
