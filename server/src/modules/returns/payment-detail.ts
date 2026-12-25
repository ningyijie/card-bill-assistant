import { isValidYmd } from '../../lib/dates';
import type { CapturePurpose, OrderDraft, ReturnCapture } from './screenshot';

function cents(raw?: string) {
  if (!raw || !/^(?:\d{1,8}|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw)) return;
  const n = Math.round(Number(raw.replace(/,/g, '')) * 100);
  if (n > 0 && n <= 2147483647) return n;
}

// 支付详情顶部为实际扣款，下面还有订单价、立减项、积分广告等。只核对订单金额和支付时间之间的优惠行。
export function paymentDetail(text: string, purpose: CapturePurpose, banks: string[]): ReturnCapture | undefined {
  const compact = text.replace(/[ \t]/g, '');
  if (!/订单金额/.test(compact) || !/交易成功|支付成功/.test(compact) || !/支付时间|付款时间|账单详情/.test(compact)) return;
  const result: ReturnCapture = { fields: { currency: 'CNY' }, transactions: [] };
  if (purpose !== 'plans' || /已退款|退款成功|部分退款|退款中|撤销|失败|交易关闭|已取消|待付款/.test(compact)
    || compact.split('订单金额').length !== 2) return result;
  const [head, rest] = compact.split('订单金额');
  const paidRow = head.match(/(?:^|\n)-¥?([\d.,]+)元?\n(?:交易成功|支付成功)/);
  const paid = cents(paidRow?.[1]);
  const [summary, after = ''] = rest.split(/(?:支付|付款)时间[:：]?/);
  const gross = cents(summary.match(/^:?\n?¥?([\d.,]+)元?(?:\n|$)/)?.[1]);
  const discounts = [...summary.matchAll(/(?:^|\n)([^\n\d¥-]{0,22}?(?:立减金?|红包|优惠|抵扣|减免|代金券|支付券)):?\n?-¥?([\d.,]+)元?(\n金)?(?=\n|$)/g)];
  const discount = discounts.reduce((sum, m) => sum + (cents(m[2]) ?? NaN), 0);
  const valid = !!paid && !!gross && gross === paid + discount;
  const dateMatch = after.trim().match(/^(20\d\d)[年./-](\d\d?)[月./-](\d\d)/);
  const day = dateMatch ? [dateMatch[1], dateMatch[2].padStart(2, '0'), dateMatch[3]].join('-') : '';
  const card = after.match(/(?:付款方式|支付方式):?\n?([^\n(]{1,30})\(?(?:尾号)?(\d{4})\)?[>〉]?(\n|$)/);
  if (card) {
    result.fields.tail = card[2];
    const matches = banks.filter(bank => card[1].includes(bank));
    if (matches.length === 1) result.fields.bankName = matches[0];
  }
  const merchant = paidRow ? head.slice(0, paidRow.index).trim().split('\n').pop()?.replace(/[>〉›]+$/, '') : '';
  const draft: OrderDraft = {
    description: merchant && /\p{L}/u.test(merchant) && !/详情|\d{8}/.test(merchant) ? merchant.slice(0, 120) : '支付消费',
    date: isValidYmd(day) ? day : '', amount: (paid ?? 0) / 100, tail: result.fields.tail,
  };
  if (valid && discount > 0) {
    draft.gross = gross / 100;
    draft.discountLabel = discounts.map(m => m[1] + (m[3] ? '金' : '')).join('、').slice(0, 32);
  } else if (!valid) {
    draft.review = '订单原价、支付优惠和实际扣款未核平，请对照原图核对实付并补充订单原价。';
  }
  result.transactions.push(draft);
  return result;
}
