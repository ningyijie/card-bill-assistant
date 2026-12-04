import { DomUtils, parseDocument } from 'htmlparser2';
import { findCardProduct, cardProductSources } from './card-product-sources';
import { boundedOfferDocument } from './sources';

interface BankSite {
  names: string[];
  domains: string[];
  catalogs: string[];
  catalogsPath: RegExp;
}

const hx = 'https://creditcard.hxb.com.cn/creditcard/cpzx/cpjs/';
const bankSites: BankSite[] = [
  { names: ['华夏银行', '华夏'], domains: ['hxb.com.cn'], catalogs: ['hxbjxl', 'hxbzxl']
    .map((section) => `${hx}${section}/index.shtml`).concat(`${hx}index.shtml`), catalogsPath: /\/cpjs\/[^/]+\/index\d*\.shtml$/i },
  { names: ['兴业银行', '兴业'], domains: ['cib.com.cn'], catalogs: ['https://creditcard.cib.com.cn/apply/'],
    catalogsPath: /\/apply\/products\/[^/]+\/?(?:index(?:\.html)?)?$/i },
  { names: ['工商银行', '工行', '工银'], domains: ['icbc.com.cn'], catalogs: ['https://www.sh.icbc.com.cn/column/1438058474549690478.html'],
    catalogsPath: /\/column\/\d+\.html$|卡片世界|标准产品系列|联名卡产品系列/i },
  { names: ['农业银行', '农行'], domains: ['abchina.com'], catalogs: ['https://www.abchina.com/cn/CreditCard/', 'https://www.abchina.com/cn/CreditCard/ApplyCard/'],
    catalogsPath: /\/CreditCard\/ApplyCard\/(?!.*\/20\d\d\/)/i },
  { names: ['建设银行', '建行'], domains: ['ccb.com', 'ccb.cn'], catalogs: ['https://creditcard.ccb.com/creditCard/creditCard.html', 'https://creditcard.ccb.com/cn/creditcard/card_list.html?isvisible=2'],
    catalogsPath: /\/creditcard\/(?:card_list|elite|creditcard)/i },
  { names: ['中信银行', '中信'], domains: ['ecitic.com', 'citicbank.cn'], catalogs: ['https://creditcard.citicbank.cn/shenqing/', 'https://creditcard.ecitic.com/daohang.shtml'],
    catalogsPath: /\/shenqing\/(?:index\.shtml)?$/i },
  { names: ['广发银行', '广发'], domains: ['cgbchina.com.cn'], catalogs: ['https://www.cgbchina.com.cn/Channel/23158038'],
    catalogsPath: /\/Channel\/\d+$/i },
  { names: ['招商银行', '招行', '招商'], domains: ['cmbchina.com', 'cmbchina.cn', 'cmbimg.com'], catalogs: ['https://www.cmbchina.com/personal/CreditInfo', 'https://xykstatic.cc.cmbimg.com/card/cardList'],
    catalogsPath: /\/ccard\/|\/card\/cardList/i },
  { names: ['浙商银行', '浙商'], domains: ['czbank.com'], catalogs: ['https://www.czbank.com/cn/personal/credit_card/products/all/'],
    catalogsPath: /\/credit_card\/products\/(?!.*\/20\d\d\/)[^?]*\/$/i },
  { names: ['中国银行', '中行'], domains: ['boc.cn'], catalogs: ['https://www.boc.cn/bcservice/bc1/index.html'],
    catalogsPath: /\/bcservice\/bc1\/[^?]*index(?:_\d+)?\.html$/i },
  { names: ['中国邮政储蓄银行', '邮政储蓄银行', '邮储银行', '邮储'], domains: ['psbc.com'], catalogs: ['https://www.psbc.com/cn/grfw/xyk/xykqjf/'],
    catalogsPath: /\/xykqjf\/[^?]*\/$/i },
  { names: ['中国民生银行', '民生银行', '民生'], domains: ['cmbc.com.cn'],
    catalogs: ['https://creditcard.cmbc.com.cn/tyglweb/home/cn/wap/product/hot/list_1.shtml?tabSize=0'],
    catalogsPath: /\/product\/[^?]+\/list_\d+\.shtml$/i },
];

function key(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s®]/gu, '');
}

export interface CardOfficialIdentity { bank: string; product: string; network?: string; url?: string }

export function cardOfficialIdentity(card: { bankName: string; nickname: string | null; profile: { product?: string; network?: string; officialUrl?: string } }): CardOfficialIdentity {
  const explicit = card.profile.product?.trim();
  const known = findCardProduct(card.bankName, explicit || card.nickname);
  return { bank: card.bankName, product: known?.name ?? (explicit || (/信用卡|联名卡/.test(card.nickname ?? '') ? card.nickname!.trim() : '')),
    network: card.profile.network, url: card.profile.officialUrl };
}

export function officialCardKey(identity: CardOfficialIdentity) {
  return [key(identity.bank), key(identity.product), identity.network ?? '', identity.url ?? ''].join('|');
}

function bankFor(name: string) {
  const bank = key(name);
  return bankSites.find(({ names }) => names.some((item) => key(item) === bank || key(item) === bank.replace(/^中国/, '')));
}

function officialUrl(site: BankSite, value: string, base?: URL) {
  try {
    const url = new URL(value, base);
    if (url.protocol !== 'https:' || url.port || url.username || url.password
      || !site.domains.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) return;
    url.hash = '';
    return url;
  } catch { return; }
}

function productKey(name: string, site: BankSite) {
  const cleaned = key(name).replace(/^中国/, '');
  const issuer = [...site.names].sort((left, right) => right.length - left.length).find((alias) => cleaned.startsWith(key(alias)));
  return (issuer ? cleaned.slice(key(issuer).length) : cleaned)
    .replace(/(?:信用卡(?:产品介绍|详情)?|卡产品介绍|信用卡中心)$/i, '');
}

function matchesName(label: string, product: string, site: BankSite) {
  const name = productKey(product, site);
  return name.length >= 2 && productKey(label, site) === name;
}

function listingKey(url: URL) {
  const address = new URL(url);
  for (const parameter of [...address.searchParams.keys()]) {
    if (/^utm_|^(?:source|ref)$/i.test(parameter)) address.searchParams.delete(parameter);
  }
  address.searchParams.sort();
  return address.href;
}

const directoryCache = new Map<string, { until: number; page: Promise<PublicPage> }>();
type PublicPage = { url: URL; document: ReturnType<typeof parseDocument> };

async function readPage(site: BankSite, first: URL): Promise<PublicPage> {
  let url = first;
  for (let redirects = 0; redirects <= 2; redirects++) {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(6_000), headers: { Accept: 'text/html' } });
    if (response.status >= 300 && response.status < 400) {
      const next = officialUrl(site, response.headers.get('location') ?? '', url);
      await response.body?.cancel();
      if (!next || next.href === url.href) break;
      url = next;
      continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`银行官网返回 HTTP ${response.status}`); }
    const document = parseDocument(await boundedOfferDocument(response));
    DomUtils.findAll((item) => ['script', 'style', 'noscript'].includes(item.name), document.children).forEach(DomUtils.removeElement);
    return { url, document };
  }
  throw new Error('银行官网跳转地址无法验证');
}

async function directory(site: BankSite, url: URL) {
  const existing = directoryCache.get(url.href);
  if (existing && existing.until > Date.now()) return existing.page;
  if (directoryCache.size >= 50) directoryCache.clear();
  const page = readPage(site, url).catch((error) => { directoryCache.delete(url.href); throw error; });
  directoryCache.set(url.href, { page, until: Date.now() + 60 * 60_000 });
  return page;
}

function links(page: PublicPage, site: BankSite) {
  return DomUtils.getElementsByTagName('a', page.document.children, true).flatMap((anchor) => {
    const address = anchor.attribs.href;
    if (!address || address.startsWith('#')) return [];
    const url = officialUrl(site, address, page.url);
    const label = DomUtils.textContent(anchor).trim() || anchor.attribs.title
      || DomUtils.getElementsByTagName('img', anchor.children, true)[0]?.attribs.alt || '';
    return url && label.length > 1 ? [{ url, label }] : [];
  });
}

export type DiscoveredCard = { status: 'found'; profile: PublicPage; name: string; related: PublicPage[]; partial: boolean }
  | { status: 'needs_product' | 'not_found' | 'ambiguous' | 'unavailable'; message: string };

export async function discoverOfficialCard(identity: CardOfficialIdentity): Promise<DiscoveredCard> {
  if (!identity.product) return { status: 'needs_product', message: '填写卡产品名称后，可自动匹配官网资料。账单仅有尾号时无法确认卡种。' };
  const site = bankFor(identity.bank);
  if (!site) return { status: 'not_found', message: '暂未接入该银行的官方产品目录。' };
  const known = findCardProduct(identity.bank, identity.product);
  const direct = officialUrl(site, identity.url || known?.url || '');
  if (identity.url && !direct) return { status: 'not_found', message: '产品链接需要使用发卡银行的官方 HTTPS 域名。' };

  let match: { url: URL; label: string } | undefined = direct && { url: direct, label: known?.name ?? identity.product };
  try {
    if (!match) {
      const first = await Promise.allSettled(site.catalogs.map((url) => directory(site, new URL(url))));
      const pages = first.flatMap((item) => item.status === 'fulfilled' ? [item.value] : []);
      if (!pages.length) throw new Error('暂时无法打开银行信用卡产品目录');
      const discovered = pages.flatMap((page) => links(page, site));
      const candidates = new Map(discovered.filter(({ label }) => matchesName(label, identity.product, site))
        .map(({ url, label }) => [url.href, { url, label }]));
      if (!candidates.size) {
        const shown = new Set(pages.map(({ url }) => url.href));
        const second = new Map(discovered.filter(({ url }) => !shown.has(url.href) && site.catalogsPath.test(decodeURI(url.pathname)))
          .map(({ url }) => [url.href, url]));
        const extra = await Promise.allSettled([...second.values()].slice(0, 12).map((url) => directory(site, url)));
        for (const item of extra) {
          if (item.status !== 'fulfilled') continue;
          links(item.value, site).filter(({ label }) => matchesName(label, identity.product, site))
            .forEach(({ url, label }) => candidates.set(url.href, { url, label }));
        }
      }
      // 一些官网通过同一路径上的产品编号区分卡种。
      const unique = new Map([...candidates.values()].map((item) => [listingKey(item.url), item]));
      if (unique.size > 1) return { status: 'ambiguous', message: '官网找到多个同名页面，可补充卡组织、版本全名或官方产品链接。' };
      match = unique.values().next().value;
    }
    if (!match) return { status: 'not_found', message: '官网目录暂未找到此卡。可在编辑卡片补全官网卡名或产品链接。' };
    const profile = await readPage(site, match.url);
    const pageText = key(DomUtils.textContent(profile.document.children));
    const identifier = known ? key(known.identity) : productKey(match.label, site);
    if (!identifier || !pageText.includes(identifier)) {
      return { status: 'not_found', message: '拿到的网页没有可验证的卡种正文，部分银行需要在 App 或浏览器查看。' };
    }
    const relatedSources = new Map<string, URL>();
    for (const { url, label } of links(profile, site)) {
      if (url.href === profile.url.href || !/活动|权益细则|领取规则|年费减免/.test(label)) continue;
      if (productKey(label, site).includes(productKey(match.label, site))) relatedSources.set(url.href, url);
    }
    for (const source of cardProductSources.filter((item) => known && item.productIds.includes(known.id) && !item.referenceOnly)) {
      const url = officialUrl(site, source.url);
      if (url && url.href !== profile.url.href) relatedSources.set(url.href, url);
    }
    const related = await Promise.allSettled([...relatedSources.values()].slice(0, 4).map((url) => readPage(site, url)));
    return { status: 'found', profile, name: match.label, partial: related.some((item) => item.status === 'rejected'),
      related: related.flatMap((item) => item.status === 'fulfilled' ? [item.value] : []) };
  } catch (error) {
    return { status: 'unavailable', message: error instanceof Error ? error.message.slice(0, 180) : '银行官网暂时不可读取' };
  }
}
