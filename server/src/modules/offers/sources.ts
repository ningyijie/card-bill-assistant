import { createHash } from 'node:crypto';
import { DomUtils, parseDocument } from 'htmlparser2';
import { prisma } from '../../lib/prisma';
import { ApiError } from '../../lib/errors';
import { ymd } from '../../lib/dates';
import { withTransactionRetry } from '../../parsers/pipeline';
import { cardProductName, normalizedName } from './compare';
import type { RewardCard } from './compare';
import { cardProductSources, findCardProduct, parseCardProductPage } from './card-product-sources';
import { citicOfferSources, parseCiticPage } from './citic-official';
import type { OfficialEntry } from './citic-official';
import { offerSchema, readOfferRule } from './rules';
import { rewardCards, saveOfferInTransaction } from './service';

export const offerSources = [
  ...citicOfferSources,
  { key: 'cib', name: '兴业缤纷优惠', bank: '兴业银行', url: 'https://creditcard.cib.com.cn/promotion/' },
  { key: 'cgb', name: '广发福利专区', bank: '广发银行', url: 'https://www.cgbchina.com.cn/Channel/23158038' },
  ...cardProductSources,
] as const;
type Source = typeof offerSources[number];

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

export function parseOfficialOfferPage(source: Source, html: string): OfficialEntry[] {
  const document = parseDocument(html);
  DomUtils.findAll((element) => element.name === 'style' || element.name === 'script', document.children).forEach(DomUtils.removeElement);
  if ('productIds' in source) return parseCardProductPage(source, document);
  if (source.key !== 'cib' && source.key !== 'cgb') return parseCiticPage(source, document);

  // 公告目录只提供标题和入口。确认商户、卡种、期限和金额后，草稿才能进入查询。
  const urls = new Set<string>();
  const links = DomUtils.getElementsByTagName('a', document.children, true);
  return links.flatMap((link): OfficialEntry[] => {
    const title = tidy(DomUtils.textContent(link));
    if (title.length < 9 || /消费者接待|消费者权益保护/.test(title)
      || !/优惠|立减|满减|返现|达标|领取|消费|抢兑|券包|礼包|新户|有礼|积分|权益金/.test(title)) return [];
    let target: URL;
    try { target = new URL(link.attribs.href ?? '', source.url); } catch { return []; }
    if (target.origin !== new URL(source.url).origin || target.username || target.password) return [];
    if (source.key === 'cib' ? !/\/promotion\/(?:national|area|global|overseas)\/(?!index)/.test(target.pathname)
      : !/^\/Info\/\d+$/i.test(target.pathname)) return [];
    target.hash = '';
    if (urls.has(target.href)) return [];
    urls.add(target.href);
    const key = createHash('sha256').update(target.href).digest('hex');
    return [{
      key: `${source.key}:${key}`, review: 'draft',
      rule: offerSchema.parse({ title: title.slice(0, 120), kind: 'activity', bankName: source.bank,
        discount: { type: 'service' }, sourceUrl: target.href }),
    }];
  }).slice(0, 20);
}

export async function boundedOfferBytes(response: Response, max: number) {
  if (!response.body || Number(response.headers.get('content-length') ?? 0) > max) throw new Error('来源内容体积超过限制');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw new Error('来源内容体积超过限制');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return Buffer.concat(chunks);
}

export async function boundedOfferDocument(response: Response, max = 1_500_000) {
  const buffer = await boundedOfferBytes(response, max);
  const charset = response.headers.get('content-type') + buffer.subarray(0, 4000).toString('latin1');
  return new TextDecoder(/charset\s*=\s*["']?(?:gbk|gb2312|gb18030)/i.test(charset) ? 'gb18030' : 'utf-8').decode(buffer);
}

export function initialOfferSources(merchant: string, cards: readonly RewardCard[] = []) {
  const name = normalizedName(merchant);
  return portfolioSources(cards).filter((source) => {
    if ('productIds' in source) {
      const product = findCardProduct(source.bank, merchant);
      return (product && source.productIds.includes(product.id))
        || source.offers.some(({ merchants }) => merchants.some((item) => normalizedName(item) === name));
    }
    return 'initialMerchants' in source && source.initialMerchants.some((item) => normalizedName(item) === name);
  });
}

function portfolioSources(cards: readonly RewardCard[]) {
  const productIds = new Set(cards.map((card) => findCardProduct(card.bankName, cardProductName(card))?.id));
  return offerSources.filter((source) => !('productIds' in source) || source.productIds.some((id) => productIds.has(id)));
}

export async function initializeHeldSources() {
  for (const source of portfolioSources(await rewardCards())) {
    if ('productIds' in source) await refreshOfferSource(source.key, 'initial').catch(() =>
      console.error('[job] 持卡产品来源补全失败', source.key));
  }
}

export async function refreshCardProductSources(cardId: number) {
  const card = (await rewardCards()).find(({ id }) => cardId === id);
  if (!card) throw new ApiError(404, '没有找到正在使用的卡片');
  const sources = portfolioSources([card]).filter((source) => 'productIds' in source);
  const results = await Promise.allSettled(sources.map(({ key }) => refreshOfferSource(key, 'manual')));
  return { sources: sources.length, updated: results.reduce((sum, item) => sum + (item.status === 'fulfilled' ? item.value.updated : 0), 0),
    failed: sources.filter((_, index) => results[index].status === 'rejected').map(({ name }) => name) };
}

const refreshing = new Map<string, Promise<{ updated: number }>>();
export async function refreshOfferSource(key: string, mode: 'daily' | 'manual' | 'initial' = 'daily') {
  const source = offerSources.find((item) => item.key === key);
  if (!source) throw new ApiError(404, '找不到活动来源');
  let job = refreshing.get(key);
  try {
    if (!job) {
      const state = await prisma.rewardSource.findUnique({ where: { key } });
      job = refreshing.get(key);
      if (!job) {
        if (mode !== 'manual' && (state?.enabled === false
          || state?.lastAttempt && (mode === 'initial' || ymd(state.lastAttempt) === ymd()))) return { updated: 0 };
        job = syncOfferSource(source, state, mode === 'manual');
        refreshing.set(key, job);
      }
    }
    return await job;
  } catch (error) {
    if (mode === 'daily') return { updated: 0 };
    throw error;
  } finally {
    if (job && refreshing.get(key) === job) refreshing.delete(key);
  }
}

async function syncOfferSource(source: Source, state: Awaited<ReturnType<typeof prisma.rewardSource.findUnique>>, reparse: boolean) {
  const { key } = source;
  const productSource = 'productIds' in source;
  const referenceOnly = productSource && source.referenceOnly;
  const lastAttempt = new Date();
  await prisma.rewardSource.upsert({ where: { key }, create: { key, enabled: true, lastAttempt }, update: { lastAttempt } });
  try {
    // 手动同步读取完整页面，让新版本的解析规则也能处理未修改的官网内容。
    const useCache = !reparse && !key.startsWith('citic-');
    const response = referenceOnly ? null : await fetch(source.url, { redirect: 'error', signal: AbortSignal.timeout(7500), headers: {
      Accept: 'text/html', 'User-Agent': 'Mozilla/5.0',
      ...(useCache && state?.etag ? { 'If-None-Match': state.etag } : {}),
      ...(useCache && state?.lastModified ? { 'If-Modified-Since': state.lastModified } : {}),
    } });
    let updated = 0;
    if (response?.status !== 304) {
      if (response && !response.ok) throw new Error(`官方页面返回 HTTP ${response.status}`);
      const records = parseOfficialOfferPage(source, response ? await boundedOfferDocument(response) : '');
      if (!records.length && !productSource && key !== 'citic-overseas' && key !== 'citic-notices') throw new Error('公开目录没有可识别的活动');
      updated = await withTransactionRetry(() => prisma.$transaction(async (tx) => {
        let count = 0;
        for (const record of records) {
          const fingerprint = createHash('sha256').update(JSON.stringify(record.rule)).digest('hex');
          const stored = await tx.rewardOffer.findUnique({ where: { sourceKey: record.key } });
          if (stored?.review === 'archived') continue;
          if (stored?.fingerprint === fingerprint) {
            if (!referenceOnly && stored.review === 'ready' && record.review === 'ready') {
              await tx.rewardOffer.update({ where: { id: stored.id }, data: { verifiedAt: new Date() } });
            }
            continue;
          }
          const priorRule = stored ? readOfferRule(stored.rule) : undefined;
          const rule = record.review === 'draft' && priorRule
            ? { ...priorRule, title: record.rule.title, sourceUrl: record.rule.sourceUrl }
            : record.rule;
          await saveOfferInTransaction(tx, rule, record.review, stored?.id, { sourceKey: record.key, fingerprint });
          count++;
        }
        if (productSource || key === 'citic-365' || key === 'citic-9-video') {
          const { count: withdrawn } = await tx.rewardOffer.updateMany({
            where: { review: 'ready', sourceKey: { startsWith: `${key}:`, notIn: records.map((record) => record.key) } },
            data: { review: 'draft', verifiedAt: null, fingerprint: null },
          });
          count += withdrawn;
        }
        return count;
      }, { isolationLevel: 'Serializable' }));
    }
    await prisma.rewardSource.update({ where: { key }, data: {
      lastSuccess: new Date(), error: null,
      ...(response && response.status !== 304 ? {
        etag: response.headers.get('etag')?.slice(0, 255) ?? null,
        lastModified: response.headers.get('last-modified')?.slice(0, 100) ?? null,
      } : {}),
    } });
    return { updated };
  } catch (error) {
    const code = error instanceof Error ? (error.cause as { code?: unknown } | undefined)?.code : undefined;
    const detail = typeof code === 'string' && /SSL|TLS|CERT/.test(code) ? `官网 HTTPS 连接失败（${code}）`
      : error instanceof Error ? error.message.slice(0, 200) : '公开来源暂时无法读取';
    await prisma.rewardSource.update({ where: { key }, data: { error: detail } });
    throw new ApiError(502, `同步失败，已保留之前的活动。 ${detail}`);
  }
}

export async function refreshEnabledOfferSources() {
  for (const { key } of portfolioSources(await rewardCards())) await refreshOfferSource(key);
}

export async function offerSourceStatus() {
  const [rows, cards] = await Promise.all([prisma.rewardSource.findMany(), rewardCards()]);
  const states = new Map(rows.map((state) => [state.key, state]));
  return portfolioSources(cards).map((source) => ({
    key: source.key, name: source.name, url: source.url, referenceOnly: 'productIds' in source && source.referenceOnly === true,
    enabled: states.get(source.key)?.enabled ?? true,
    lastSuccess: states.get(source.key)?.lastSuccess ?? null, error: states.get(source.key)?.error ?? null,
  }));
}
