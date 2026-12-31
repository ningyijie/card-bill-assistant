import { createHash } from 'node:crypto';
import { isValidYmd } from '../../lib/dates';
import { debitStatement } from './debit-statement';
import { paymentDetail } from './payment-detail';
import { parseScreenshotText, type ScreenshotFields, type ScreenshotTransaction } from '../bills/screenshot-parser';

export type CapturePurpose = 'plans' | 'receipts' | 'debit';

function mask(value: string) {
  return value.replace(/(?:\d[ -]?){12,}/g, s => '尾号' + s.replace(/\D/g, '').slice(-4)).slice(0, 120);
}

export type OrderDraft = ScreenshotTransaction & {
  dayHint?: string;
  gross?: number;
  discountLabel?: string;
  unitPrice?: number;
  region?: { top: number; bottom: number };
  position?: number;
  orderKey?: string;
  review?: string;
};
export type ReturnCapture = Omit<ReturnType<typeof parseScreenshotText>, 'transactions'> & { transactions: OrderDraft[] };
const excludedOrder = /退款|撤销|待支付|待付款|失败|已取消|处理中|交易关闭/;

function orderAmount(value: string) {
  const amount = Number(value.replace(/,/g, ''));
  return amount > 0 && amount < 21474836.48 ? amount : undefined;
}

// 悬浮按钮可能挡住末单实付。仅在能定位唯一单件商品时提供单价建议，不按单价入账。
function singleItemPrice(block: string) {
  if (/共\s*(?!1\s*件)\d+\s*件|优惠|抵扣|折扣|减免/.test(block)) return;
  const goods = block.split(/共\s*1\s*件商品|实付/, 1)[0];
  // 整元价格必须带人民币符号，避免把商品名中的券面值或课时数当单价。
  const items = [...goods.matchAll(/(?:^|\s)(¥?)[ \t]*(\d{1,8}(?:,\d{3})*(?:\.\d{1,2})?)\s*[×xX*]\s*(\d+)[ \t]*$/gm)];
  if (items.length) {
    const [, currency, price, quantity] = items[0];
    return items.length === 1 && quantity === '1' && (currency || price.includes('.')) ? orderAmount(price) : undefined;
  }
  // 数量在最右侧，有时单独一列漏读，此时要求有明确的「共1件商品」。
  if (!/共\s*1\s*件商品/.test(block) || /[×xX*]\s*\d/.test(goods)) return;
  const prices = [...goods.matchAll(/¥\s*(\d{1,8}(?:,\d{3})*(?:\.\d{1,2})?)[ \t]*$/gm)];
  if (prices.length === 1) return orderAmount(prices[0][1]);
}

// 极窄长图可能连订单编号也读不清。只在末尾两行仍有相互印证的金额片段时
// 提供一个无日期、无实付的候选，不推测订单状态、编号或其他订单的金额。
function obscuredLastPrice(lines: string[]) {
  const end = lines.filter(line => !/^[-\s]*END[-\s]*$/i.test(line)).slice(-2);
  const price = end[0]?.match(/^[¥Y]?\s*(\d{3,7})\.\d{1,2}$/);
  const fragment = end[1]?.match(/^[¥Y]\s*(\d{3,7})$/)?.[1];
  if (!price || !fragment || !(price[1].endsWith(fragment) || price[1].startsWith(fragment))) return;
  return orderAmount(price[0].replace(/^[¥Y]/, ''));
}

export function orderId(value: string) {
  return value.replace(/\s/g, '').toUpperCase().replace(/P0$/, 'PO');
}

// 订单摘要仅用于显示。完整编号只参与本地去重，不进入日志或存储。
export function orderKey(id: string) {
  return createHash('sha256').update('return:order:' + orderId(id)).digest('hex');
}

// 待出库不代表已支付。仅为零待付且汇总相符的单笔订单提供核对草稿。
function shipmentDraft(text: string) {
  const compact = text.replace(/[ \t]/g, '');
  const headers = [...compact.matchAll(/^(?:订单)?编号:?([A-Z0-9-]{8,48})\n?待出库$/gim)];
  if (headers.length !== 1 || (compact.match(/编号|订单号/g) ?? []).length !== 1 ||
      (compact.match(/待出库/g) ?? []).length !== 1 || /取消|关闭|未支付|未付款|退货|已完成|实付|抵扣|减免|优惠金额/.test(compact)) return;
  // 小字号零值可能只留下标签。仅允许紧邻下一字段的空白，不吞掉单独一行的非零金额。
  const missingDue = /^待付款:?¥?\n下单时间/m.test(compact);
  const missingShipping = /^运费:?\+?¥?\n总金?额/m.test(compact);
  const cleared = compact.replace(missingDue ? /^待付款:?¥?$/m : /^待付款:?\n?¥?0(?:\.0{1,2})?元?$/m, '');
  if (cleared === compact || excludedOrder.test(cleared)) return;

  const amounts = new Map<string, number>();
  if ((compact.match(/^(商品总额|运费|总金额|总额)/gm) ?? []).length !== 3) return;
  const entries = compact.matchAll(/^(商品总额|运费|总金额|总额):?\n?\+?¥?((?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?)元?$/gm);
  for (const [, label, value] of entries) {
    if (amounts.has(label)) return;
    amounts.set(label, Number(value.replace(/,/g, '')));
  }
  const amount = amounts.get('总金额') ?? amounts.get('总额');
  if (amounts.size !== (missingShipping ? 2 : 3) || !amount || amount >= 21474836.48 ||
      (!missingShipping && amounts.get('运费') !== 0) || amounts.get('商品总额') !== amount) return;
  const times = [...compact.matchAll(/^下单时间:?\n?(20\d{2})[-./年](\d{1,2})[-./月](\d{1,2})日?(?:\d{1,2}:\d{2}(?:[:.]\d{2})?)?$/gm)];
  if (times.length !== 1) return;
  const [, year, month, day] = times[0];
  const date = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
  if (!isValidYmd(date)) return;
  const title = compact.slice(compact.indexOf('待出库') + 3).trimStart().split('\n')[0];
  const name = /^[\p{Script=Han}A-Za-z0-9·()]{1,48}券(?:\d+(?:\.\d{1,2})?元)?$/u.test(title) ? title : '订单消费';
  const id = orderId(headers[0][1]);
  const draft = { date, amount, description: mask(name) + ' · 订单尾号' + id.slice(-6) };
  return { id, draft, missingDue, missingShipping };
}

export function orderHeaders(lines: string[]) {
  return lines.flatMap((line, index) => {
    const match = line.match(/^(.{0,10}?)订单(?:编号|号)\s*:?\s*(.*)$/);
    if (!match) return [];
    const status = match[1].trim();
    const separate = !status && /^(已完成|已退款|已取消|待支付|待付款|退款中|交易关闭)$/.test(lines[index - 1]);
    return [{ start: separate ? index - 1 : index, status: separate ? lines[index - 1] : status,
      id: orderId(match[2] || lines[index + 1] || ''), bodyStart: index + (match[2] ? 1 : 2) }];
  });
}

// 主解析和缺失行补位都只从本单取日期，实付是否完整不影响日期。
export function orderDate(block: string, id: string, detail = false) {
  const paid = block.match(/(?:付款|支付)(?:时间|日期)\s*:?\s*(20\d{2})[年./-](\d\d?)[月./-](\d\d?)/);
  const placed = detail ? block.match(/下单(?:时间|日期)\s*:?\s*(20\d{2})[年./-](\d\d?)[月./-](\d\d?)/) : null;
  const parts = paid ?? placed ?? id.match(/^(20\d{2})(\d{2})(\d{2})\d{4,}/);
  const day = parts ? [parts[1], parts[2].padStart(2, '0'), parts[3].padStart(2, '0')].join('-') : '';
  return { date: isValidYmd(day) ? day : '', source: paid ? 'paid' : placed ? 'placed' : 'id' };
}

// 订单列表一单可能同时显示商品单价、件数和实付款。按编号分段，只取本单的实付合计。
function orderDrafts(text: string, purpose: CapturePurpose, bands?: (number | null)[], annotate = false) {
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
  const headers = orderHeaders(lines);
  const list = /共\s*\d+\s*件商品/.test(text) || headers.some(h => h.status === '已完成' && /实付/.test(text));
  const detail = /订单详情/.test(text) || (/订单信息/.test(text) && /下单时间|商品总额/.test(text));
  if (!detail && !/预售订单/.test(text) && !(headers.length && list)) return;
  const transactions: OrderDraft[] = [];
  const fields: ScreenshotFields = { currency: 'CNY' };
  if (purpose === 'receipts') return { fields, transactions, warning: '订单截图仅用于记消费，请上传实际到账流水。' };
  if (detail && /待出库/.test(text)) {
    const order = shipmentDraft(text);
    if (!order) return { fields, transactions, warning: '待出库订单信息不全、金额不一致或付款状态不明确，请核对订单或上传支付凭证。' };
    if (order.missingDue) return { fields, transactions, warning: '未读到待付款金额，请核对是否已付清并上传支付凭证。' };
    transactions.push(annotate ? { ...order.draft, orderKey: orderKey(order.id),
      review: order.missingShipping ? '运费未读清，请核对运费及实付' : '待付款为零，请核对实际支付金额和日期' } : order.draft);
    return { fields, transactions, warning: order.missingShipping
      ? '未读到运费，商品总额与订单总额一致，待付款为零。请核对运费、实际付款金额和日期后保存。'
      : '待出库订单显示待付款为零，暂按订单总额和下单日期填入，请核对实际付款金额和日期后保存。' };
  }
  if (detail) {
    // 详情页的状态栏和订单信息区会重复展示同一编号，第二个编号不能截断实付款。
    const ids = headers.map(h => h.id);
    if (excludedOrder.test(text) || new Set(ids).size !== 1 || headers[0]?.status !== '已完成' || headers.slice(1).some(h => h.status)) {
      return { fields, transactions, warning: '请上传单笔已完成、未退款且订单号一致的订单详情。' };
    }
    headers.splice(1);
  }
  if (!headers.length && !excludedOrder.test(text.replace(/全部\s*已完成\s*已退款/, ''))) {
    const unitPrice = obscuredLastPrice(lines);
    // 缩略图编号已无法验证。保留原顺序和缺口，不把识别候选当作实付。
    if (bands && bands.length >= 3 && bands.length <= 40 && bands.some(v => v && v > 0)) {
      const skipped: number[] = [];
      bands.forEach((amount, i) => {
        const price = amount ?? (i === bands.length - 1 ? unitPrice : undefined);
        if (!price || !Number.isFinite(price) || price <= 0 || price >= 21474836.48) {
          skipped.push(i + 1);
          return;
        }
        transactions.push({ date: '', amount: 0, unitPrice: price, description: '预售订单 · 原图第' + (i + 1) + '笔' });
      });
      return { fields, transactions, warning: '检测到 ' + bands.length + ' 个订单区域，仅提取 ' + transactions.length +
        ' 个待核对金额。编号和状态不清，请确认未退款、日期和实付。' +
        (skipped.length ? '第 ' + skipped.join('、') + ' 笔金额不清，请分段上传或手动补录。' : '') };
    }
    if (unitPrice) return {
      fields, transactions: [{ date: '', description: '预售订单', amount: 0, unitPrice }],
      warning: '图片模糊，仅找到末笔候选。请核对订单是否已完成、消费日和实付款，其他订单请分段上传清晰截图。',
    };
  }
  let inferred = false;
  let ordered = false;
  const byId = new Map<string, OrderDraft>();
  for (const [i, header] of headers.entries()) {
    if (header.status !== '已完成') continue;
    const body = lines.slice(header.bodyStart, headers[i + 1]?.start);
    const id = header.id;
    if (!/^[A-Z0-9-]{8,48}$/.test(id) || byId.get(id)?.amount) continue;
    const block = body.join('\n').replace(/[- \t]*END[- \t]*$/i, '').trimEnd();
    if (excludedOrder.test(block)) continue;
    const price = detail ? undefined : singleItemPrice(block);
    if ((block.match(/实付/g)?.length ?? 0) > 1) continue;
    const value = block.match(/实付(?:款|金额)?\s*:?\s*(?:¥|人民币|CNY)?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)[ \t]*元?[ \t]*[↑⬆⇧]?[ \t]*$/m)?.[1];
    const amount = value ? orderAmount(value) : undefined;
    if (value && !amount) continue;
    // 例如 ¥11880.0 被挡后可能读成完整的整数 ¥1188。保留清晰的折后实付。
    const digits = value?.replace(/,/g, '');
    const review = !amount || (price && price !== amount && digits && !digits.includes('.') &&
      (String(price).startsWith(digits) || String(price).endsWith(digits) || amount > price));
    if (review && (!price || (!/实付|共\s*1\s*件商品/.test(block) && i !== headers.length - 1))) continue;
    const { date, source } = orderDate(block, id, detail);
    if (date && source === 'placed') ordered = true;
    if (date && source === 'id') inferred = true;
    // 详情页可能有收件人和地址，只取明确的商品名或券名。
    const product = detail ? body.find(line => /^(商品名称|商品说明)[:\s]|代金?券$/.test(line))
      ?.replace(/^商品(?:名称|说明)[:\s]+/, '') ?? '' : body[0] ?? '';
    const first = product.replace(/\s+¥\s*[\d,.]+(?:\s*[×xX*]\s*\d+)?$/, '');
    const title = /实付|共\s*\d+\s*件|¥|(?:付款|支付)(?:时间|日期)/.test(first) ? '' :
      first.replace(/\|[^|]*\.+$/, '').replace(/\.+$/, '').trim();
    // 保留短尾号，区别同日、同名且同价的订单，不把订单编号识别为银行卡。
    const suffix = id.replace(/PO$/, '').slice(-6);
    const description = mask(title || '订单消费').slice(0, 100) + ' · 订单尾号' + suffix;
    const row: OrderDraft = review ? { date, description, amount: 0, unitPrice: price } : { date, description, amount };
    if (annotate) {
      row.orderKey = orderKey(id);
      row.position = i + 1;
      if (review) row.review = '实付款不清晰，请核对后填写';
      else if (price && amount !== price) row.review = '单价和实付款不同，请核对优惠与实付';
    }
    byId.set(id, row);
  }
  transactions.push(...byId.values());
  const warnings = [];
  const pending = transactions.filter(t => t.unitPrice).length;
  if (pending) warnings.push(pending + ' 笔实付款不清晰，请核对后填入实际支付金额。');
  if (!transactions.length) warnings.push('未识别到有明确实付款的已完成订单，请保留订单状态、编号和实付款。');
  else if (headers.length !== transactions.length) warnings.push('已跳过 ' + (headers.length - transactions.length) + ' 条未完成、退款、重复或信息不全的订单。');
  if (ordered) warnings.push('消费日采用下单日期，请核对实际付款日期。');
  if (inferred) warnings.push('部分消费日按订单编号前八位推算，请核对实际付款日期。');
  if (transactions.some(t => !t.date)) warnings.push('缺少消费日，请补填。');
  return { fields, transactions, warning: warnings.join('') || undefined };
}

export function normalizeCapture(raw: string) {
  return raw.normalize('NFKC').replace(/([\p{Script=Han}])[^\S\n]+(?=[\p{Script=Han}])/gu, '$1')
    .replace(/[−–—]/g, '-').replace(/([+-])\s*¥\s*/g, '$1').replace(/¥\s*([+-])/g, '$1');
}

// 复读只补同一订单的零值，不能用第二次识别覆盖未付、退款或金额冲突。
export async function reviewShipment(raw: string, readAgain: () => Promise<string>) {
  const text = normalizeCapture(raw);
  if (!/订单详情/.test(text) || !/待出库/.test(text)) return;
  const first = shipmentDraft(text);
  if (!first || !(first.missingDue || first.missingShipping)) return;
  const secondText = normalizeCapture(await readAgain());
  if (!secondText.trim()) return;
  const second = shipmentDraft(secondText);
  if (!second || first.id !== second.id || first.draft.date !== second.draft.date ||
      first.draft.amount !== second.draft.amount || /美元|港币|USD|HKD|\$|€/.test(secondText)) {
    return { fields: {}, transactions: [], warning: '两次识别未能核对同一笔订单，请核对金额和付款状态或上传支付凭证。' };
  }
  if (second.missingDue || second.missingShipping) return;
  const reviewed = parseReturnScreenshot(raw, 'plans');
  if (reviewed.fields.currency !== 'CNY') return;
  return { fields: reviewed.fields, transactions: [{ ...first.draft, orderKey: orderKey(first.id), review: '待付款为零，请核对实际支付金额和日期' }],
    warning: '已复读核对运费和待付款均为零，暂按订单总额和下单日期填入，请核对实际付款金额和日期后保存。' };
}

// 截图只产生核对草稿。信用卡账单以支出为正，收支流水以入账为正。
export function parseReturnScreenshot(raw: string, purpose: CapturePurpose, banks: string[] = [], bands?: (number | null)[], annotate = false, checks?: Set<string>): ReturnCapture {
  const text = normalizeCapture(raw);
  const { fields, transactions } = parseScreenshotText(text, banks);
  const rows: ScreenshotTransaction[] = [];
  const incoming = purpose === 'receipts';
  const result = { fields, transactions: rows };
  if ((fields.currency && fields.currency !== 'CNY') || /美元|港币|USD|HKD|\$|€/.test(text)) return result;
  if (purpose === 'debit') return debitStatement(text.split('\n').map(s => s.trim()).filter(Boolean), mask, true) ?? result;
  const payment = paymentDetail(text, purpose, banks, checks);
  if (payment) {
    // 同一笔可能同时上传订单列表和支付凭证，复用订单指纹。编号只用于本地比对。
    const id = text.match(/(?:商品说明\s*:?\s*membership-|订单编号\s*:?\s*)(20\d{12,20}P[O0])\s*$/im)?.[1];
    if (annotate && id && payment.transactions.length === 1) payment.transactions[0].orderKey = orderKey(id);
    return payment;
  }
  const orders = orderDrafts(text, purpose, bands, annotate);
  if (orders) return orders;
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
  const statement = incoming && debitStatement(lines, mask, false, checks);
  if (statement) return statement;
  if (/失败|处理中|待到账|待支付|已撤销/.test(text) && transactions.length <= 1) return result;

  const bill = /信用卡|未出账单|本期应还|账单日/.test(text);
  const flow = /收支(?:明细)?/.test(text) && /信用卡\s*(?:尾号\s*)?\d{4}/.test(text);
  const positiveLines = lines.filter(line => /\+\s*\d/.test(line));
  for (const row of transactions) {
    if (/余额|手续费|应还|失败|处理中|待到账/.test(row.description)) continue;
    const credit = /收款|转入|入账|到账|收入|汇入|回款/.test(row.description);
    const debit = /支出|转出|付款|消费/.test(row.description);
    // 无符号、无方向的普通明细沿用上传时选择的类型，留给用户核对。
    let isIncoming = incoming;
    if (flow) isIncoming = row.amount < 0;
    else if (!bill && row.amount < 0) isIncoming = false;
    else if (credit || debit) isIncoming = credit;
    else if (bill) isIncoming = row.amount < 0;
    else if (positiveLines.some(line => line.includes(row.description))) isIncoming = true;
    if (row.amount && incoming === isIncoming) rows.push({ ...row, description: mask(row.description), amount: Math.abs(row.amount) });
  }
  if (transactions.length || /失败|处理中|待到账|待支付|已撤销|本期应还|账单日/.test(text)) return result;

  // 单笔支付详情或电子回单，不从余额、优惠金额和手续费中挑选数字。
  const date = text.match(/(20\d\d)[年./-](\d\d?)[月./-](\d\d?)/);
  const day = date && [date[1], date[2].padStart(2, '0'), date[3].padStart(2, '0')].join('-');
  const inward = /收款成功|转入成功|已到账|到账金额|入账金额|收款金额|收入金额|回款金额/;
  const outward = /支付成功|付款成功|消费金额|付款金额|支付金额|支出金额|转出成功/;
  if ((incoming && outward.test(text) && !inward.test(text)) || (!incoming && inward.test(text) && !outward.test(text))) return result;
  const amounts = new Set<number>();
  for (const [index, line] of lines.entries()) {
    const match = line.match(/^(到账金额|入账金额|收款金额|收入金额|回款金额|消费金额|实付金额|付款金额|支付金额|支出金额|交易金额|转账金额|金额)?\s*:?\s*(?:人民币|CNY)?\s*([+-]?)\s*(¥?)\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*元?$/);
    if (!match) continue;
    const [, label, sign, symbol, value] = match;
    if (sign && sign !== (incoming ? '+' : '-')) continue;
    if (!label && /余额|手续费|优惠|减免/.test(lines[index - 1] ?? '')) continue;
    if (!label && !sign && !symbol && !(value.includes('.') && /金额$/.test(lines[index - 1] ?? ''))) continue;
    if (label && (incoming ? outward : inward).test(label)) continue;
    const amount = Number(value.replace(/,/g, ''));
    if (amount > 0 && amount < 21474836.48) amounts.add(amount);
  }
  if (amounts.size !== 1) return result;
  const party = incoming ? /^(?:付款方|付款人|对方户名|摘要|备注)[:\s]*(.+)$/ : /^(?:商户名称|收款方|收款人|商品说明|摘要|备注)[:\s]*(.+)$/;
  const name = lines.map(line => line.match(party)?.[1]).find(Boolean);
  const account = incoming ? /收款账户|收款卡|到账账户|入账账户/ : /付款账户|付款方式|支付方式|消费卡/;
  const tail = lines.find(line => account.test(line))?.match(/(\d{4})\D*$/)?.[1];
  // 对方的卡尾不能用来推断本人的收款卡。
  if (incoming && /付款账户|付款卡|转出账户/.test(text)) fields.tail = tail;
  rows.push({ date: day && isValidYmd(day) ? day : '', description: mask(name ?? (incoming ? '回款' : '消费')), amount: [...amounts][0], tail });
  return result;
}
