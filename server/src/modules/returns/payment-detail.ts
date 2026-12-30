import { isValidYmd } from '../../lib/dates';
import type { CapturePurpose, OrderDraft, ReturnCapture } from './screenshot';

function cents(raw?: string) {
  if (!raw || !/^(?:\d{1,8}|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw)) return;
  const n = Math.round(Number(raw.replace(/,/g, '')) * 100);
  if (n > 0 && n <= 2147483647) return n;
}

// 支付详情顶部为实际扣款。无优惠时可能整段省略订单金额，仍以扣款上方的商户为标题。
export function paymentDetail(text: string, purpose: CapturePurpose, banks: string[], checks?: Set<string>): ReturnCapture | undefined {
  const compact = text.replace(/[ \t\r]/g, '').replace(/[>〉›》❯]+$/gm, '');
  if (!/交易成功|支付成功/.test(compact) || !/支付时间|付款时间|账单详情/.test(compact)) return;
  const [head, rest, duplicate] = compact.split('订单金额');
  const paidRow = head.match(/(?:^|\n)-¥?([\d.,]+)元?\n(?:交易成功|支付成功)(?=\n|$)/);
  // 只有明确的支出详情才走无原价分支，避免误拦收款凭证、普通流水和订单列表。
  if (rest === undefined && (!paidRow || !/账单详情/.test(head) ||
    !/(?:支付|付款)时间/.test(head) || !/(?:付款|支付)方式/.test(head))) return;
  checks?.add('payment_detail');
  const result: ReturnCapture = { fields: { currency: 'CNY' }, transactions: [] };
  if (purpose !== 'plans' || /已退款|退款成功|部分退款|退款中|撤销|失败|交易关闭|已取消|待付款/.test(compact)
    || duplicate !== undefined || compact.match(/交易成功|支付成功/g)?.length !== 1) return result;
  const paid = cents(paidRow?.[1]);
  const details = rest ?? head.split(/交易成功|支付成功/)[1];
  const [summary, after = ''] = details.trim().split(/(?:支付|付款)时间[:：]?/);
  const gross = rest === undefined ? undefined : cents(summary.match(/^:?\n?¥?([\d.,]+)元?(?:\n|$)/)?.[1]);
  // 银行立减金可能换行，OCR 偶尔漏掉「立」。只在金额区纠正，并且仍须三项按分核平。
  const discounts = [...summary.replace(/银行减/g, '银行立减')
    .matchAll(/(?:^|\n)([^\n\d¥-]{0,22}?(?:立减金?|红包|优惠|抵扣|减免|代金券|支付券)):?\n?-¥?([\d.,]+)元?(\n金)?(?=\n|$)/g)];
  const discount = discounts.reduce((sum, m) => sum + (cents(m[2]) ?? NaN), 0);
  const valid = !!paid && (rest === undefined ? !summary.trim() : !!gross && gross === paid + discount);
  const dateMatch = after.trim().match(/^(20\d\d)[年./-](\d\d?)[月./-](\d\d)/);
  const day = dateMatch ? [dateMatch[1], dateMatch[2].padStart(2, '0'), dateMatch[3]].join('-') : '';
  const card = after.match(/(?:付款方式|支付方式):?\n?([^\n(]{1,30})\(?(?:尾号)?(\d{4})\)?[>〉]?(\n|$)/);
  if (card) {
    result.fields.tail = card[2];
    const issuer = card[1].replace(/银信卡$/, '银行信用卡');
    const matches = [...new Set(banks.filter(bank => issuer.includes(bank)))];
    if (matches.length === 1) result.fields.bankName = matches[0];
  }
  const merchant = paidRow ? head.slice(0, paidRow.index).trim().split('\n').pop() : '';
  const draft: OrderDraft = {
    description: merchant && /\p{L}/u.test(merchant) && !/详情|\d{8}/.test(merchant) ? merchant.slice(0, 120) : '支付消费',
    date: isValidYmd(day) ? day : '', amount: (paid ?? 0) / 100, tail: result.fields.tail,
  };
  if (valid && gross && discount > 0) {
    draft.gross = gross / 100;
    draft.discountLabel = discounts.map(m => m[1] + (m[3] ? '金' : '')).join('、').slice(0, 32);
  } else if (!valid) {
    draft.review = '订单原价、支付优惠和实际扣款未核平，请对照原图核对实付并补充订单原价。';
  }
  // 诊断只说明字段来源和核对结果，不保留实际交易信息。
  if (checks) {
    checks.add(draft.description === '支付消费' ? 'merchant_missing' : 'merchant_header');
    checks.add(paid ? 'paid_read' : 'paid_missing');
    checks.add(rest === undefined ? 'gross_absent' : gross ? 'gross_read' : 'gross_unclear');
    if (/银行减/.test(summary)) checks.add('discount_normalized');
    if (discounts.length) checks.add('discount_read');
    else if (gross && paid && gross > paid) checks.add('discount_missing');
    if (valid && gross) checks.add('payment_balanced');
    if (!valid) checks.add('payment_unbalanced');
    checks.add(card ? 'tail_read' : 'tail_missing');
  }
  result.transactions.push(draft);
  return result;
}
