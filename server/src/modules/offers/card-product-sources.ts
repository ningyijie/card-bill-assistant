import type { parseDocument } from 'htmlparser2';
import { DomUtils } from 'htmlparser2';
import type { OfficialEntry } from './citic-official';
import { cardIssuerKey, cardProductNameKey, normalizedCardText } from './card-product-name';
import type { RewardOfferInput } from './rules';
import { offerSchema } from './rules';

type CardOffer = Pick<RewardOfferInput, 'kind' | 'title' | 'merchants' | 'entry'>
  & Partial<Pick<RewardOfferInput, 'discount' | 'channels' | 'threshold' | 'requiresClaim' | 'requiresRegistration'
    | 'network' | 'startsOn' | 'endsOn' | 'claimAt' | 'limited' | 'cycle' | 'faceValue' | 'estimateByChannel' | 'totalUses'>>
  & { id: string; evidence: string[] };

interface CardProduct {
  id: string;
  bank: string;
  name: string;
  aliases: string[];
  url: string;
  identity: string;
  offers: CardOffer[];
  referenceOnly?: true;
}

const benefit = (id: string, title: string, evidence: string[], merchants: string[], entry: string): CardOffer =>
  ({ id, title, evidence, merchants, entry, kind: 'benefit' });

export const cardProductCatalog: CardProduct[] = [
  {
    id: 'icbc-black', bank: '工商银行', name: '牡丹白金信用卡（万事达品牌）',
    aliases: ['黑白菜', '工银黑白菜', '工行黑白菜', '牡丹白金信用卡万事达双标'],
    url: 'https://www.gx.icbc.com.cn/ICBC/%E7%89%A1%E4%B8%B9%E5%8D%A1/%E7%99%BD%E9%87%91%E5%8D%A1/bjmc.htm',
    identity: '牡丹白金信用卡（万事达品牌）', offers: [
      benefit('lounges', '机场与高铁贵宾厅', ['机场、高铁贵宾厅', '工银e生活'], ['机场贵宾厅', '高铁贵宾厅'],
        '符合条件的持卡人可在工银e生活「机场高铁出行专区」查看余额、适用场站和出示凭证。'),
    ],
  },
  {
    id: 'hxb-safari', bank: '华夏银行', name: '华夏银行美国运通Safari信用卡',
    aliases: ['Safari', 'Safari卡', '华夏Safari', '华夏Safari白金卡', '运通Safari', '美运Safari'],
    url: 'https://creditcard.hxb.com.cn/creditcard/cpzx/cpjs/hxbjxl/2026081622322428998/index.shtml',
    identity: '华夏银行美国运通Safari信用卡', offers: [
      benefit('hotel', '酒店礼遇', ['酒店礼遇', '我要预约'], ['酒店'], '华彩生活 → 高端专区 → Safari卡 → 酒店礼遇，核对适用酒店、预约和使用条件。'),
      benefit('lounges', '机场与高铁贵宾厅', ['境内外机场贵宾厅', '境内高铁贵宾厅'], ['机场贵宾厅', '高铁贵宾厅'],
        '机场和高铁贵宾厅共用服务权益，扣减比例不同。到华彩生活「高端专区 → Safari卡」核对剩余次数。'),
      benefit('transfer', '机场接送机', ['接送机礼宾车'], ['接送机', '机场接送'], '在华彩生活 Safari 卡权益预约指定机场接送机，核对适用城市和车型。'),
      benefit('health', '健康体检', ['健康体检服务'], ['体检', '健康体检'], '在华彩生活 Safari 卡权益查看本周期体检套餐及预约入口。'),
      { id: 'overseas', kind: 'activity', title: '合格境外消费返现', merchants: ['境外消费', '消费返现'],
        evidence: ['2026年1月1日起至2026年12月31日', '合格境外消费1.5%', '每月最高返现人民币600元'],
        cycle: 'month', discount: { type: 'cashback', rate: 1.5, cap: 600 },
        startsOn: '2026-01-01', endsOn: '2026-12-31', requiresRegistration: true, limited: true,
        entry: '官网列明成功报名后，合格境外消费返1.5%，每位持卡人每月最高600元。适用交易、报名资格和活动额度以华彩生活为准。' },
    ],
  },
  {
    id: 'hxb-up', bank: '华夏银行', name: '华夏UP信用卡', aliases: ['UP', 'UP卡', '华夏UP', '华夏UP卡', '华夏UP信用卡白金卡', '华夏UP信用卡金卡',
      'UP卡白金卡', 'UP卡金卡', 'UP白', 'UP卡白'],
    url: 'https://creditcard.hxb.com.cn/creditcard/cpzx/cpjs/hxbzxl/2026081622323722877/index.shtml',
    identity: '华夏UP信用卡', offers: [
      { ...benefit('up-gold', 'UP成长金兑换', ['每个自然月任意交易满10笔', '次月可使用UP成长金'], ['UP成长金', 'UP金'],
        '官网规则为本自然月交易满10笔，次月可用UP成长金兑换指定权益。金卡、白金卡累计及兑换上限不同，商品和所需UP金以权益页为准。'), cycle: 'month' },
    ],
  },
  {
    id: 'hxb-youxiang', bank: '华夏银行', name: '华夏优享白金信用卡',
    aliases: ['优享白', '粉优享', '黑优享', '黑优享白金卡', '优享白金信用卡经典黑', '优享白金', '优享白金信用卡', '华夏优享白', '优享白金信用卡经典', '优享白金信用卡玫瑰金'],
    url: 'https://creditcard.hxb.com.cn/creditcard/cpzx/cpjs/hxbjxl/2026081622322492842/index.shtml',
    identity: '华夏优享白金信用卡', offers: [
      { id: 'fuel', kind: 'activity', title: '达标后加油满200减40', merchants: ['中石油', '中石化', '加油'], evidence: ['2026年4月17日-2026年12月31日', '累计交易满2888元', '单笔支付满200元可享40元立减'],
        startsOn: '2026-04-17', endsOn: '2026-12-31', claimAt: '14:30', threshold: 200, discount: { type: 'fixed', amount: 40 },
        channels: ['unionpay', 'bank_app'], requiresClaim: true, limited: true, entry: '自然月银联合格累计交易满2888元，次日起在华彩生活领取，到指定直营站用券。' },
      { id: 'charging', kind: 'activity', title: '达标后充电满40减15', merchants: ['星星充电', '新电途', '特来电', '小桔充电', '充电'], evidence: ['2026年4月17日-2026年12月31日', '累计交易满2888元', '单笔支付满40元可享15元立减', '小桔充电'],
        startsOn: '2026-04-17', endsOn: '2026-12-31', claimAt: '14:30', threshold: 40, discount: { type: 'fixed', amount: 15 },
        channels: ['unionpay'], requiresClaim: true, limited: true, entry: '自然月银联合格累计交易满2888元，次日起在华彩生活领取，在指定商户云闪付用券。与加油券共用购买资格，以银行权益页为准。' },
    ],
  },
  {
    id: 'abc-zunran', bank: '农业银行', name: '中国农业银行尊然白金信用卡',
    aliases: ['尊然白', '尊然白金', '农行尊然白', '尊然白金信用卡', '银联尊然白金信用卡', '万事达尊然白金信用卡', '运通尊然白金信用卡', 'Visa尊然白金信用卡', '尊然白金卡精粹版', '尊然白金卡典藏版'],
    url: 'https://www.abchina.com/cn/CreditCard/cjwt/202610/t20261026_2690766.htm', identity: '尊然白金信用卡常见问题', offers: [
      benefit('lounges', '境内机场贵宾厅', ['境内机场贵宾厅', '尊然白金信用卡'], ['机场贵宾厅'], '农行掌银 → 信用卡 → 高端专区 → 对应卡组织的尊然白查看机场、首刷条件及剩余次数。'),
      benefit('transfer', '积分兑换境内接送机', ['积分兑换境内接送机'], ['接送机', '机场接送'], '主卡激活后查看可兑次数和适用机场，所需积分及剩余名额以农行掌银为准。'),
      benefit('medical', '专家预约与陪诊', ['专家预约挂号及全程陪同就诊'], ['陪诊', '专家挂号'], '主卡按官网完成首刷等条件后，在农行掌银高端专区查看服务城市和次数。'),
    ],
  },
  {
    id: 'abc-airline', bank: '农业银行', name: '农行航司联名白金信用卡',
    aliases: ['航司白', '东航白金卡', '航司白金', '农行航司白', '航司联名白金信用卡', '航空联名白金信用卡', '南航明珠白金卡', '东航联名白金卡', '国航联名白金卡', '吉祥航空联名白金卡'],
    url: 'https://www.abchina.com/cn/CreditCard/cjwt/202610/t20261015_2686800.htm', identity: '航司联名信用卡', offers: [
      benefit('miles', '积分自动兑换航司里程', ['自动转化为对应航司里程', '兑换比例按卡片等级划分'], ['航空里程', '机票'], '对应航司和卡等级决定兑换比例，在农行掌银核对具体联名卡种的入账记录。'),
      benefit('lounges', '白金级机场贵宾厅', ['白金卡等级还可额外享受机场贵宾厅'], ['机场贵宾厅'], '在农行掌银查看本卡机场名单、预约方式和次数。'),
    ],
  },
  {
    id: 'cib-health', bank: '兴业银行', name: '悠悦健康白金信用卡',
    aliases: ['悠悦健康白', '悠悦健康白金卡', '悠然健康白', '悠然健康白金卡', '兴业悠悦健康白', '兴业悠然健康白', '悠悦健康万事达白金信用卡'],
    url: 'https://creditcard.cib.com.cn/apply/products/BJseries/yyjk.html', identity: '悠悦健康白金', offers: [
      benefit('consult', '专家健康咨询', ['免费专家健康咨询服务'], ['专家健康咨询', '健康咨询'], '按兴业官网细则预约本人专家健康咨询，次数和可预约时段以兴业生活或客服为准。'),
      benefit('travel-insurance', '公共交通意外保障', ['公共交通意外保险', '全额票款'], ['交通意外险', '旅行保险'], '按条款使用指定卡支付本人或同行家人的全额票款或满足旅行团费比例后，核对对应保险责任。'),
    ],
  },
  {
    id: 'cib-travel', bank: '兴业银行', name: '悠逸商旅白金信用卡',
    aliases: ['悠逸商旅', '悠逸商旅白', '悠逸商旅白金卡', '兴业悠逸商旅白', '悠逸商旅万事达白金信用卡'],
    url: 'https://creditcard.cib.com.cn/apply/products/BJseries/yysl.html', identity: '悠逸商旅白金', offers: [
      benefit('miles', '积分兑换航空里程', ['信用卡积分超值兑换航空里程'], ['航空里程', '机票'], '通过兴业生活查询对应航司、本人会员号要求、兑换比例和年度上限。'),
      benefit('lounges', '机场贵宾厅', ['机场贵宾厅的服务品质'], ['机场贵宾厅'], '按兴业官方白金卡权益查询机场服务，核对出示凭证及本人、携伴的适用条件。'),
    ],
  },
  {
    id: 'cmb-bird', bank: '招商银行', name: '招商银行银联白金信用卡',
    aliases: ['鸟白', '招行鸟白', '招商鸟白', '银联白金信用卡', '银联白金卡'],
    url: 'https://market.cmbchina.com/MPage/online/220531135951793/ylb01/index.html', identity: '银联白金信用卡', offers: [
      { ...benefit('lounges', '积分兑换机场贵宾厅', ['3000积分', '机场贵宾厅', '2026年7月1日至2027年6月30日'], ['机场贵宾厅'],
        '官网列明可用3000积分兑换1人次，或按机场公布价格付费。查看掌上生活本卡权益和参与机场。'), startsOn: '2026-07-01', endsOn: '2027-06-30' },
    ],
  },
  {
    id: 'cgb-zhenshang', bank: '广发银行', name: '广发臻尚万事达白金信用卡',
    aliases: ['臻尚白', '臻尚', '万事达臻尚白', '广发臻尚白', '广发万事达臻尚白', '臻尚白金卡', '臻尚白金信用卡', '广发臻尚白金信用卡', '臻尚万事达白金信用卡'],
    url: 'https://card.cgbchina.com.cn/subsite/201401/18224302/special.html', identity: '广发臻尚白金信用卡', referenceOnly: true, offers: [
      benefit('rail', '高铁贵宾礼遇', [], ['高铁贵宾厅'], '官网资料收录于2026年12月4日。请在发现精彩 → 我的 → 权益 → 贵宾厅权益专区核对本卡消费门槛、站点及可预约次数。'),
    ],
  },
  {
    id: 'czb-tourism', bank: '浙商银行', name: '诗画浙江文旅联名信用卡（白金）',
    aliases: ['文旅卡', '浙商文旅卡', '文旅白', '诗画浙江文旅卡', '诗画浙江文旅联名信用卡'],
    url: 'https://www.czbank.com/cn/personal/credit_card/products/various_shopping/202607/t20260717_180693.shtml', identity: '诗画浙江文旅联名信用卡', offers: [
      { id: 'cashback', kind: 'activity', title: '文旅卡微信与支付宝消费返现', merchants: ['消费返现'],
        evidence: ['微信、支付宝渠道消费返1%立减金', '每月累计上限为100元', '办理分期达标当月累计上限为200元'], channels: ['wechat', 'alipay'],
        cycle: 'month', estimateByChannel: true, discount: { type: 'cashback', rate: 1, cap: 100 },
        entry: '微信、支付宝合格消费累计1%立减金，标准月上限100元，分期达标档最高200元。同时持有浙商红利卡时共享上限，兑换资格以银行为准。' },
      { ...benefit('local', '县域商户立减权益', ['每月享20元县域金融活动商户立减权益'], ['文旅', '县域商户'],
        '到浙商银行手机银行核对当期县域商户及领取条件。'), cycle: 'month', faceValue: 20 },
      { ...benefit('welcome', '新客文旅惠民卡', ['新客户享价值199元', '文旅惠民卡'], ['文旅', '文旅惠民卡'],
        '活动期间的新客礼，资格、领取方式和使用条件以浙商银行为准。'), cycle: 'once', faceValue: 199 },
    ],
  },
  {
    id: 'czb-ces', bank: '浙商银行', name: '浙商银行东方航空联名信用卡',
    aliases: ['东航白', '浙商东航白', '东航白金卡', '东航联名白金卡', '东方航空联名信用卡', '东方航空联名白金信用卡'],
    url: 'https://www.czbank.com/cn/pub_info/important_notice/202607/t20260715_180659.shtml', identity: '浙商银行东方航空联名信用卡', offers: [
      { ...benefit('miles', '指定渠道消费累计东方万里行积分', ['2026年9月1日起', '15:1累计', '自然月累计的'], ['东方航空', '东航', '航空里程'],
        '自2026年9月1日，指定渠道消费按15:1累计东方万里行积分。具体渠道、年度上限和入账规则查看浙商银行公告。'), startsOn: '2026-09-01' },
    ],
  },
  {
    id: 'citic-yue', bank: '中信银行', name: '中信银行悦卡信用卡',
    aliases: ['悦卡', '中信悦卡', '悦卡信用卡', '悦卡白金卡', '悦卡金卡', '中信悦卡白金卡', '悦卡白金信用卡',
      '中信银行悦卡白金卡', '中信银行悦卡白金信用卡'],
    url: 'https://creditcard.ecitic.com/h5/shenqing/220309/index3.html?sid=ECCJRMH', identity: '中信银行悦卡信用卡', offers: [
      benefit('points', '悦卡分档消费积分', ['月日均资产', '交易所得一倍积分'], ['信用卡积分'], '积分按每月消费分档和月日均资产计算。新户赠送倍数与基础权益分开，查看动卡空间的适用条件。'),
    ],
  },
  {
    id: 'citic-safari', bank: '中信银行', name: '中信银行美国运通Safari信用卡',
    aliases: ['Safari', 'Safari卡', '中信Safari', '中信Safari白金卡', '中信银行美国运通Safari卡', '中信银行美国运通Safari白金卡', '中信银行美国运通Safari白金信用卡'],
    url: 'https://creditcard.ecitic.com/h5/shenqing/220613/index.html', identity: '中信银行美国运通Safari卡', offers: [
      benefit('life', '36+1新生活权益', ['36+1', '新生活'], ['36+1', '生活权益'], '在动卡空间「我的权益」核对年费方案下的权益点、可兑换商家及预约要求。'),
      benefit('lounges', '机场和高铁贵宾厅及餐厅', ['机场贵宾厅服务使用', '高铁贵宾厅服务使用'], ['机场贵宾厅', '高铁贵宾厅', '机场餐厅'],
        '各场景扣点及餐厅加价规则不同，以动卡空间 → 我的权益 → 贵宾厅权益所示余额和点数为准。'),
    ],
  },
  {
    id: 'ccb-family', bank: '建设银行', name: '龙卡家庭挚爱信用卡',
    aliases: ['家庭挚爱', '家庭挚爱卡', '建行家庭挚爱', '龙卡家庭挚爱信用卡银联版', '家庭挚爱银联版'],
    // 官网信用卡域名可能无法通过 Node 的 TLS 握手。收录已核对的条款，并沿用官网起止日期。
    url: 'https://creditcard.ccb.com/cn/creditcard/cards/20160418_1460955785.html', identity: '龙卡家庭挚爱信用卡', referenceOnly: true, offers: [
      { ...benefit('ride', '同城代驾', [], ['代驾'],
        '银联版主卡激活后，在建行手机银行 → 信用卡 → 卡权益 → 家庭关爱预约及查看剩余次数。'),
        totalUses: 4, network: '银联', startsOn: '2026-01-01', endsOn: '2026-12-31' },
      { ...benefit('transfer', '境内机场与高铁接送', [], ['机场接送', '高铁接送', '接送机'],
        '银联版主卡激活后可预约境内机场或高铁单程接送，至少提前6小时在建行手机银行家庭关爱专区预约。'),
        totalUses: 2, network: '银联', startsOn: '2026-01-01', endsOn: '2026-12-31' },
      { ...benefit('medical', '专家门诊预约与导诊', [], ['专家挂号', '导诊', '陪诊'],
        '银联版按官网规则供本人及指定亲属共享，在建行手机银行「家庭关爱」核对城市和预约条件。'),
        totalUses: 6, network: '银联', startsOn: '2026-01-01', endsOn: '2026-12-31' },
      { id: 'overseas', kind: 'activity', title: '银联版境外合格消费返现', merchants: ['境外消费', '消费返现'],
        evidence: [],
        network: '银联', startsOn: '2026-05-01', endsOn: '2027-04-30', limited: true,
        entry: '官网列明境外银联合格消费有机会获1%基础返现，指定国家或地区有机会加码。适用渠道、地区及每月资金池以建行活动细则为准。' },
    ],
  },
];

export interface CardProductSource {
  key: string;
  name: string;
  bank: string;
  url: string;
  productIds: string[];
  identity: string;
  offers: CardOffer[];
  referenceOnly?: true;
}

export const cardProductSources: CardProductSource[] = [
  ...cardProductCatalog.map(({ id, name, bank, url, identity, offers, referenceOnly }) => ({
    key: `card-${id}`, name, bank, url, identity, offers, productIds: [id], referenceOnly,
  })),
  {
    key: 'card-cib-fee', name: '兴业悠逸商旅与悠悦健康 · 交易达标返年费', bank: '兴业银行',
    url: 'https://creditcard.cib.com.cn/promotion/national/20260928_1.html', identity: '悠逸商旅和悠悦健康白金卡交易达标减免年费活动细则',
    productIds: ['cib-health', 'cib-travel'], offers: [{ id: 'fee', kind: 'activity', title: '合格线上消费达标返年费', merchants: ['年费减免'],
      evidence: ['2026年10月1日-2027年8月31日', '900元层级白金信用卡', '每12个自然月内', '交易金额满8万元', '先收后返'],
      startsOn: '2026-10-01', endsOn: '2027-08-31',
      entry: '限活动期进件并核发的指定900元层级主卡。按核卡月起每12个自然月计算，合格线上消费满8万元，达标次月返还，资格以兴业官方为准。' }],
  },
  {
    key: 'card-abc-zunran-december', name: '农行银联尊然白 · 十二月达标权益', bank: '农业银行',
    url: 'https://www.abchina.com/CN/PERSONALSERVICES/ABCPromotion/National/ylzrbjk20261130.htm', identity: '银联尊然白金信用卡',
    productIds: ['abc-zunran'], offers: [{ id: 'points', kind: 'activity', title: '银联渠道消费达标领权益点', merchants: ['银联消费达标', '消费权益'],
      evidence: ['2026年12月1日至2026年12月31日', '累计合格消费每满30000元', '获得1个权益点'], requiresRegistration: true,
      network: '银联', startsOn: '2026-12-01', endsOn: '2026-12-31', entry: '先在活动页选择银联尊然白报名。境内指定银联渠道累计合格消费每满3万元获得1点，最多12点，查阅官网排除项。' }],
  },
];

export function findCardProduct(bank: string, value?: string | null) {
  const name = normalizedCardText(value ?? '');
  if (!name) return undefined;
  const issuer = cardIssuerKey(bank);
  const products = cardProductCatalog.filter((product) => cardIssuerKey(product.bank) === issuer);
  const exact = products.filter((product) => [product.name, ...product.aliases].some((alias) => normalizedCardText(alias) === name));
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;

  const key = cardProductNameKey(issuer, name);
  if (key.length < 2) return undefined;
  const matches = products.filter((product) => [product.name, ...product.aliases].some((alias) => cardProductNameKey(issuer, alias) === key));
  return matches.length === 1 ? matches[0] : undefined;
}

export function findCardProductSources(bank: string, productName?: string | null) {
  const product = findCardProduct(bank, productName);
  return product ? cardProductSources.filter(({ productIds }) => productIds.includes(product.id)) : [];
}

export function parseCardProductPage(source: CardProductSource, document: ReturnType<typeof parseDocument>): OfficialEntry[] {
  const text = DomUtils.textContent(document.children).normalize('NFKC').replace(/\s+/g, '');
  const verified = (phrase: string) => text.includes(phrase.normalize('NFKC').replace(/\s+/g, ''));
  if (!source.referenceOnly && !verified(source.identity)) throw new Error('官网未显示指定卡产品，已保留原有记录');

  return source.productIds.flatMap((productId) => {
    const product = cardProductCatalog.find(({ id }) => id === productId)!;
    return source.offers.flatMap(({ id, evidence, title, merchants, ...terms }): OfficialEntry[] => {
      if (!evidence.every(verified)) return [];
      return [{ key: `${source.key}:${productId}:${id}`, review: 'ready', rule: offerSchema.parse({
        ...terms, title: `${product.name} · ${title}`, bankName: source.bank, product: product.name, sourceUrl: source.url,
        merchants: [...new Set([...merchants, product.name, ...product.aliases])].slice(0, 32),
        needsEligibility: true, discount: terms.discount ?? { type: 'service' },
      }) }];
    });
  });
}
