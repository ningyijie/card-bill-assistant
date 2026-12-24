import { createHash } from 'node:crypto';
import { DomUtils } from 'htmlparser2';
import { z } from 'zod';
import type { DiscoveredCard } from './official-card-discovery';
import { offerSchema } from './rules';

export const automaticFeeSchema = z.object({
  charge: z.enum(['annual', 'firstYearFree', 'free']).optional(),
  amount: z.number().nonnegative().max(999_999).optional(), currency: z.literal('CNY').optional(),
  waiver: z.enum(['count', 'points', 'either']).optional(),
  requiredCount: z.number().int().min(1).max(100_000).optional(),
  requiredPoints: z.number().int().min(1).max(1_000_000_000).optional(),
});
export type AutomaticFeePolicy = z.infer<typeof automaticFeeSchema>;

type Page = Extract<DiscoveredCard, { status: 'found' }>['profile'];

function linesFrom(page: Page) {
  const content = DomUtils.findOne((item) => item.name === 'main' || item.name === 'article'
    || /\bDetails_main_main\b/i.test(item.attribs.class ?? ''), page.document.children)?.children ?? page.document.children;
  return [...new Set(DomUtils.findAll((item) => ['title', 'h1', 'h2', 'h3', 'h4', 'p', 'li', 'tr', 'td'].includes(item.name), content)
    .map((item) => DomUtils.innerText(item).normalize('NFKC').replace(/\s+/g, '').trim())
    .filter((line) => line.length >= 5 && line.length <= 800))];
}

function feeTable(page: Page, product: string) {
  const normalized = (value: string) => value.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  return DomUtils.getElementsByTagName('table', page.document.children, true).flatMap((table) => {
    const rows = DomUtils.getElementsByTagName('tr', table.children, true).map((row) =>
      DomUtils.findAll((element) => element.name === 'td' || element.name === 'th', row.children).map((cell) => normalized(DomUtils.textContent(cell))));
    const header = rows.findIndex((cells) => cells.includes('年费标准') && cells.includes('优惠政策'));
    if (header < 0) return [];
    const terms = rows[header];
    return rows.slice(header + 1).filter(([name]) => name === normalized(product)).map((cells) => ({
      base: cells[terms.indexOf('年费标准')] ?? '', discount: cells[terms.indexOf('优惠政策')] ?? '',
    }));
  });
}

const feeContext = /主卡|首年|次年|当年|本年|有效期|每年|年度|年费标准|年费(?:为|:)|\/卡\/年|\/年/;
const feeHeading = /^(?:[\d.、]+)?(?:主卡)?年费(?:收费)?标准[:：]?$/;
const unclear = /详见收费|多套方案|二选一|尊享版|臻享版|精英版|标准版|优惠价|先收后返|首年优惠|年费减免活动/;

function amountOf(text: string) {
  const value = text.match(/(?:主卡(?:每年)?年费(?:标准)?(?:为|:)?|^年费(?:标准)?(?:为|:)?(?:主卡)?)(?:人民币|RMB|CNY)?([\d,]+(?:\.\d{1,2})?)元/i)
    ?? text.match(/^(?:年费(?:收费)?标准:)?主卡:?(?:人民币|RMB|CNY)([\d,]+(?:\.\d{1,2})?)元\/卡(?:\/年)?(?:[,。;；]|$)/i);
  return value ? Number(value[1].replaceAll(',', '')) : undefined;
}

function unique(values: number[]) {
  const distinct = [...new Set(values.filter((value) => value > 0))];
  return distinct.length === 1 ? distinct[0] : undefined;
}

export function extractOfficialAnnualFee(lines: string[], product: string) {
  const relevant = lines.filter((line, index) => (line.includes('年费') && feeContext.test(line))
    || (index > 0 && feeHeading.test(lines[index - 1]) && /^主卡/.test(line)));
  const detail = relevant.sort((left, right) => Number(/主卡年费|首年免|免年费/.test(right)) - Number(/主卡年费|首年免|免年费/.test(left))
    || left.length - right.length).slice(0, 5).join('\n').slice(0, 650);
  // 同页存在不同年费档或者营销方案时保留原文，待确认个人适用版本。
  const source = relevant.filter((line) => !unclear.test(line) || (line.includes(product) && !/先收后返|优惠价|二选一|多套/.test(line)));
  const clauses = source.flatMap((line) => line.split(/[。;；]/)).filter((line) => !/^(?:附属卡|副卡|附卡)/.test(line));
  const amounts = clauses.flatMap((line) => {
    const amount = amountOf(line);
    return amount !== undefined ? [amount] : [];
  });
  const waivedForever = clauses.some((line) => /(?:终身|有效期内)免(?:收)?年费/.test(line) && !/满|达到|达标|条件|否则|次年|累计/.test(line));
  const firstYearFree = clauses.some((line) => /^(?:主卡[:：]?)?(?:免首年年费|首年免(?:收)?年费)(?:[,，]|$)/.test(line)
    && !/(?:免(?:收)?年费|免首年年费)[,，]?(?:需|须|条件|前提|仅限)/.test(line));
  const count = unique(clauses.flatMap((line) => [...line.matchAll(/(?:刷卡|消费|交易)(?:累计|次数)?满\s*(\d{1,4})笔[^。;；]{0,14}免(?:收)?(?:当|本|次|下)年年费/g)].map((match) => Number(match[1]))));
  const points = unique(clauses.flatMap((line) => [...line.matchAll(/([\d,]+)(万)?积分(?:可|即可)?(?:兑换|抵扣)(?:当|本|次|下)年年费/g)]
    .map((match) => Number(match[1].replaceAll(',', '')) * (match[2] ? 10_000 : 1))));
  const amount = unique(amounts);
  const waivesDifferently = clauses.some((line) => /连续[^。]{0,32}(?:满|消费)|每月[^。]{0,24}消费|消费[^。]{0,30}满[\d,]+(?:万)?元|积分[^。]{0,14}\+\d|累计满[\d,]+(?:万)?积分|先收后返/.test(line));
  const spendingAlternatives = source.flatMap((line) => {
    const combined = line.match(/使用([\d,]+)(万)?(?:交易)?积分(?:兑换|抵扣)(?:次年年费|年费)?或连续(\d{1,2})个(自然月|账单月)[,，]?(?:每(?:个)?\4)([^。;；]{0,26})(?:达到|达|满)([\d,]+(?:\.\d{1,2})?)元/);
    if (!combined) return [];
    const [, value, unit, consecutive, basis, qualification, spend] = combined;
    const pointsTarget = Number(value.replaceAll(',', '')) * (unit ? 10_000 : 1);
    const spendTarget = Number(spend.replaceAll(',', ''));
    return [`${pointsTarget} 积分兑换，或连续 ${consecutive} 个${basis}，每月${qualification.includes('计积分') ? '计积分' : ''}交易达到 ${spendTarget} 元。`];
  });
  const alternatives = count && points && clauses.some((line) => line.includes('或') && /\d+笔/.test(line) && line.includes('积分'));
  const policy = automaticFeeSchema.safeParse({
    ...(!amounts.length && waivedForever ? { charge: 'free', amount: 0, currency: 'CNY' }
      : amount && (!waivedForever || firstYearFree) ? { charge: firstYearFree ? 'firstYearFree' : 'annual', amount, currency: 'CNY' }
      : firstYearFree && !waivedForever && !amounts.length ? { charge: 'firstYearFree' } : {}),
    ...(!waivesDifferently && new Set(amounts).size <= 1 && !(waivedForever && !amounts.length)
      ? alternatives ? { waiver: 'either', requiredCount: count, requiredPoints: points }
        : count && !points ? { waiver: 'count', requiredCount: count } : points && !count ? { waiver: 'points', requiredPoints: points } : {} : {}),
  });
  const known = policy.success && Object.keys(policy.data).length ? policy.data : undefined;
  return { detail: [...new Set([...spendingAlternatives, detail])].filter(Boolean).join('\n').slice(0, 800),
    policy: known, needsReview: !known || waivesDifferently || (detail.length > 0
    && !known.waiver && known.charge !== 'free' && /免(?:收)?(?:当|本|次|下)年年费|兑换年费|年费减免|抵扣年费/.test(detail)) };
}

const rights = [
  ['机场贵宾厅', /机场.{0,8}(?:贵宾厅|贵宾室|贵宾登机)|机场[、与和]高铁贵宾厅/],
  ['快速安检', /快速安检|机场安检快速通道/],
  ['紧急救援', /全球紧急救援|境外紧急救援/],
  ['失卡保障', /失卡保障|盗刷保障/],
  ['礼宾服务', /私人礼宾|专属礼宾服务/],
  ['运动健身', /健身礼遇|游泳权益|运动健身权益/],
  ['餐饮优惠', /餐饮礼遇|餐饮折扣/],
  ['高铁贵宾厅', /高铁.{0,6}(?:贵宾厅|贵宾室)/],
  ['接送机', /接送机|机场接送/],
  ['体检', /体检服务|体检礼遇|健康体检/],
  ['专家挂号', /专家预约|专家挂号|专家门诊预约/],
  ['陪诊', /陪诊|导医导诊|全程导诊/],
  ['酒店', /酒店礼遇|酒店住宿|酒店权益/],
  ['航空里程', /航空里程|兑换里程|自动转换.{0,8}里程/],
  ['旅行保险', /交通意外险|旅行意外险|航班延误险|公共交通意外/],
  ['积分兑换', /积分兑换|积分累计|消费积分/],
  ['代驾', /代驾服务|代驾礼遇/],
  ['道路救援', /道路救援/],
  ['洗车', /洗车服务|洗车礼遇/],
  ['境外消费积分', /境外消费.{0,7}(?:积分|积分倍数)/],
  ['行李服务', /行李寄送|行李配送|行李礼遇/],
  ['高尔夫', /高尔夫练习|高尔夫球场|高尔夫礼遇/],
  ['延误险', /航班延误保险|航班延误保障/],
] as const;

const datePattern = '(20\\d{2})[年./-]\\s*(\\d{1,2})[月./-]\\s*(\\d{1,2})日?';
const activityDate = new RegExp(`${datePattern}(?:起)?\\s*(?:至|[-~～—])\\s*${datePattern}`);
function range(text: string) {
  const match = text.match(activityDate);
  if (!match) return undefined;
  const fullDate = (y: string, m: string, d: string) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const startsOn = fullDate(match[1], match[2], match[3]);
  const endsOn = fullDate(match[4], match[5], match[6]);
  return z.iso.date().safeParse(startsOn).success && z.iso.date().safeParse(endsOn).success && startsOn <= endsOn ? { startsOn, endsOn } : undefined;
}

const campaignTerms = /立减|返现|满减|达标送|消费达标|积分加赠|开卡礼|首刷礼|年费减免|优惠券|代金券|返年费|汇率优惠/;
const enumerated = /^(?:\([一二三四五六七八九十\d]+\)|[一二三四五六七八九十]+、|\d+[.、])/;
const ignored = /^(?:具体)?(?:活动规则|活动细则|免责声明|活动条款)|本活动以|信息仅供参考/;

function activitySections(lines: string[]) {
  const records: { title: string; context: string; timing?: ReturnType<typeof range> }[] = [];
  const dated = new Set<number>();
  const titles = lines.map((line) => line.replace(enumerated, '').replace(/^[【［]|[】］]$/g, ''));
  for (const [index, line] of lines.entries()) {
    if (!enumerated.test(line) || ignored.test(titles[index]) || titles[index].length > 48) continue;
    const nearby = lines.slice(index + 1, index + 4);
    const nextHeading = nearby.findIndex((value) => enumerated.test(value));
    const following = nextHeading >= 0 ? nearby.slice(0, nextHeading) : nearby;
    const dateAt = following.findIndex((value) => range(value));
    const timing = dateAt >= 0 ? range(following[dateAt]) : undefined;
    if (!timing || (!campaignTerms.test(titles[index]) && !rights.some(([, pattern]) => pattern.test(titles[index])))) continue;
    dated.add(index + 1 + dateAt);
    records.push({ title: titles[index], context: following[dateAt], timing });
  }
  for (const [index, line] of lines.entries()) {
    if (dated.has(index) || ignored.test(titles[index]) || !campaignTerms.test(line)) continue;
    const timing = range(line);
    const title = timing ? (titles[index].split(/[,，]/).find((part) => campaignTerms.test(part) && part.length >= 5)
      ?? line.match(campaignTerms)![0]).slice(0, 40) : titles[index];
    if (!timing && (title.length > 40 || records.some((record) => record.title.includes(title)))) continue;
    records.push({ title, context: line, timing });
  }
  return records.slice(0, 20);
}

function merchantFrom(title: string) {
  const voucher = title.match(/^(?:(?:品牌|商户)[:：])?([\p{L}·]{2,16}?)(?:新户|通用)?(?:\d+(?:\.\d+)?元(?:代金券|优惠券|立减券)|满\d+元减)/u)?.[1];
  return voucher && !/^(?:境内|境外|单笔|笔笔|指定|消费|领取|累计|新户)/.test(voucher) ? voucher : undefined;
}

// 只从匹配产品原文提取，条件不完整的规则不自动参与估算。
export function rewardClauses(lines: string[]) {
  return [...new Set(lines.filter(line => line.length >= 8 && /积分|积\d+分|里程|返现|立减金|成长金|返利|返还[\d.]+%/.test(line)
    && /每|上限|有效期|限额|累积|累计|不计|不享|倍|兑换|返还|折算|封顶|到期|失效/.test(line)))]
    .slice(0, 12).map(line => line.slice(0, 800));
}

export function analyzeOfficialCard(found: Extract<DiscoveredCard, { status: 'found' }>, cardId: number, bankName: string) {
  const core = linesFrom(found.profile);
  const feeRows = feeTable(found.profile, found.name);
  const annualFee = extractOfficialAnnualFee(core, found.name);
  if (feeRows.length === 1) {
    const { base, discount } = feeRows[0];
    annualFee.detail = [`年费标准 ${base}`, `优惠政策 ${discount}`].join('\n');
    if (/^主卡(?:[、和及](?:副卡|附卡|附属卡))?[:：]免(?:收)?年费[。.]?$/.test(discount)) {
      annualFee.policy = { charge: 'free', amount: 0, currency: 'CNY' };
      annualFee.needsReview = false;
    } else if (!annualFee.policy && !discount && /^主卡[:：](?:人民币)?\d+(?:\.\d{1,2})?元\/卡\/年[。.;；]/.test(base)) {
      const fixedFee = extractOfficialAnnualFee([`主卡年费${base.split(/[。;；]/)[0].replace(/^主卡[:：]/, '')}`], found.name);
      annualFee.policy = fixedFee.policy;
      annualFee.needsReview = fixedFee.needsReview;
    }
  }
  const records = new Map<string, { key: string; rule: z.infer<typeof offerSchema>; review: 'ready' | 'draft' }>();
  function store(title: string, kind: 'benefit' | 'activity', description: string, sourceUrl: string,
    dates?: { startsOn: string; endsOn: string }) {
    const key = `auto-card:${cardId}:${createHash('sha256').update(`${kind}|${title}|${sourceUrl}`).digest('hex')}`;
    if (records.has(key)) return;
    const merchant = kind === 'activity' ? merchantFrom(title) : undefined;
    const parsed = offerSchema.safeParse({ title: `${found.name} · ${title}`.slice(0, 120), kind, bankName,
      cardIds: [cardId], merchants: [...new Set([title.slice(0, 60), found.name.slice(0, 60), ...(merchant ? [merchant] : [])])],
      discount: { type: 'service' }, needsEligibility: true, sourceUrl, entry: description.slice(0, 280), ...dates });
    if (parsed.success) records.set(key, { key, rule: parsed.data, review: kind === 'activity' && !dates ? 'draft' : 'ready' });
  }

  const datedRights: string[] = [];
  for (const page of [found.profile, ...found.related]) {
    const lines = page === found.profile ? core : linesFrom(page);
    for (const { title, context, timing } of activitySections(lines)) {
      store(title, 'activity', context, page.url.href, timing);
      if (timing) datedRights.push(title);
    }
  }
  for (const [title, pattern] of rights) {
    if (datedRights.some((line) => pattern.test(line))) continue;
    const evidence = core.find((line) => line.length >= 8 && !/不再提供|不享受|取消该|暂停提供/.test(line) && pattern.test(line));
    if (evidence) store(title, 'benefit', evidence, found.profile.url.href);
  }
  return { ...annualFee, rewardClauses: rewardClauses(core), records: [...records.values()] };
}
