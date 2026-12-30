import { normalizeCapture, orderDate, orderHeaders, orderId, orderKey, parseReturnScreenshot, reviewShipment,
  type CapturePurpose, type OrderDraft, type ReturnCapture } from './screenshot';

export interface Layout {
  text: string;
  dates?: string;
  boxes?: { x: number; y: number; w: number; h: number; text: string; score: number }[];
  amounts?: { label: string; value: string; y: number; score: number }[];
  bands?: (number | null)[];
  bandRegions?: { top: number; bottom: number }[];
}

const blocked = /取消|退款|退货|撤销|关闭|失败|待支付|未支付|未付款|处理中|待发起/;
const foreign = /美元|港币|USD|HKD|\$|€/i;
const field = /^(商品总额|总金额|总额|运费|待付款|实付款|实付金额|实付)[: ]*(.*)$/;
const amount = /^(?:\+?¥?)(\d{1,8}|\d{1,3}(?:,\d{3})+)(\.\d{1,2})?元?$/;
const normalize = (s: string) => s.normalize('NFKC').replace(/[ \t]/g, '');
function cents(text: string) {
  const match = normalize(text).match(amount);
  if (!match) return;
  const value = Math.round(Number((match[1] + (match[2] ?? '')).replace(/,/g, '')) * 100);
  if (value <= 2147483647) return value;
}

function canonical(label: string) {
  return label.startsWith('实付') ? '实付款' : label === '总额' ? '总金额' : label;
}

// Only pair a unique label with a unique local reading. Never turn a conflicting
// number, negative sign, or a value on the following line into a different amount.
function readSummary(layout: Layout, issues: Set<string>) {
  const lines = layout.text.normalize('NFKC').split(/\r?\n/);
  const found = new Map<string, number>();
  const seen = new Set<string>();
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const pair = normalize(lines[i]).match(field);
    if (!pair) continue;
    const label = canonical(pair[1]);
    if (seen.has(label)) { issues.add('amount_conflict'); continue; }
    seen.add(label);
    const split = /^[+¥]*$/.test(pair[2]) && /^[+\-¥$￥\d.]/.test(lines[i + 1]?.trim() ?? '');
    const raw = split ? pair[2] + normalize(lines[i + 1]) : pair[2];
    // A detached currency glyph in "+ ￥ 0" sometimes reads as * or ×.
    // Without a corroborating local read this is unreadable, not a mismatch.
    const unclearFreight = label === '运费' && /^\+?[*×]0(?:\.0{1,2})?元?$/.test(raw);
    let value = cents(raw);
    const candidates = layout.amounts?.filter(a => canonical(a.label) === label && a.score >= .8) ?? [];
    if (candidates.length === 1) {
      const candidate = candidates[0];
      const local = cents(candidate.value);
      const digits = unclearFreight ? raw.replace(/^\+?[*×]/, '') : raw.replace(/^[+¥$vV]+/, '');
      if (local !== undefined && value === undefined && !split &&
          (/^[oO]?$/.test(digits) && (!digits || local === 0) || cents(digits) === local)) {
        // A locally verified zero has no currency impact. Pending orders
        // still require an explicit check of the actual payment and date.
        if (raw.includes('$')) issues.add('low_confidence');
        lines[i] = label + ':' + normalize(candidate.value);
        value = local;
        used++;
      } else if (local !== undefined && value !== local) issues.add('amount_conflict');
    }
    if (value !== undefined) found.set(label, value);
    else if (!unclearFreight && /[0-9]/.test(raw)) issues.add('amount_conflict');
  }
  return { text: lines.join('\n'), found, used };
}

// A partial detail never becomes a paid transaction by inference. Exclude
// explicit non-payments and conflicting orders even when a price is legible.
function partialDetail(text: string, values: Map<string, number>, issues: Set<string>): OrderDraft | undefined {
  if (blocked.test(text) || foreign.test(text) || (text.match(/待出库|已完成/g) ?? []).length !== 1 ||
      (values.get('待付款') ?? 0) > 0 || values.get('实付款') === 0) return;
  const ids = [...text.matchAll(/(?:订单号|(?:订单)?编号)[ :]*([A-Za-z0-9-]{8,48})/g)].map(m => orderId(m[1]));
  if (new Set(ids).size > 1) return;
  const { date } = orderDate(text, '', true);
  if (!ids.length) issues.add('missing_id');
  if (!date) issues.add('missing_date');
  if (!date && !ids.length && !values.size) return;
  const name = text.split('\n').map(s => s.trim()).find(s => /^[\p{Script=Han}a-zA-Z0-9 ·()]{1,48}券(?:\d+(?:\.\d{1,2})?元)?$/u.test(s) && !/\d{12}/.test(s));
  const tail = ids[0]?.replace(/PO$/, '').slice(-6);
  const reasons = [];
  if (issues.has('missing_due')) reasons.push('待付款未读清');
  if (issues.has('missing_shipping')) reasons.push('运费未读清');
  if (!ids.length) reasons.push('订单编号未读清');
  if (!date) reasons.push('日期未读清');
  if (issues.has('amount_conflict')) reasons.push('金额有冲突');
  return { date, amount: 0, description: (name || '订单消费') + (tail ? ' · 订单尾号' + tail : ''),
    ...(ids.length ? { orderKey: orderKey(ids[0]) } : {}),
    review: [...reasons, '请核对支付状态并填写实际付款金额'].join('，') };
}

function locate(layout: Layout, rows: OrderDraft[]) {
  // Keep the original file on the client. Only return vertical fractions,
  // never OCR text from unrelated rows, addresses or account fields.
  const boxes = layout.boxes ?? [];
  const taken = new Set<number>();
  for (const row of rows) {
    if (row.region || !row.amount) continue;
    const hits = boxes.filter(b => !taken.has(b.y) && Math.round(row.amount * 100) ===
      cents(normalize(b.text).replace(/^.*?[+\-¥]([0-9.,]+)$/, '$1')));
    const hit = hits[0];
    if (!hit) continue;
    taken.add(hit.y);
    const margin = Math.min(.18, Math.max(.02, 2.5 * hit.h));
    row.region = { top: Math.max(0, hit.y - margin), bottom: Math.min(1, hit.y + hit.h + margin) };
    if (hit.score < .80) row.review ||= '金额清晰度较低，请对照原图核对';
  }
}

type Box = NonNullable<Layout['boxes']>[number];
type Reading = NonNullable<Layout['amounts']>[number];

// Whole-line parsing can lose the item price when the thumbnail has text or
// the quantity is garbled. Keep evidence local to this one completed order.
function reviewListPayment(row: OrderDraft, block: string, boxes: Box[], readings: Reading[], issues: Set<string>) {
  let text = normalize(block).replace(/-*END-*$/i, '').trimEnd();
  const counts = text.match(/共\d+件/g) ?? [];
  const quantities = [...text.matchAll(/[×xX*](\d+)/g)];
  if (counts.length > 1 || counts.some(c => c !== '共1件') ||
      quantities.length > 1 || quantities.some(q => q[1] !== '1')) return false;
  if (!row.unitPrice && !counts.length && !quantities.length) return false;
  if ((text.match(/实付/g) ?? []).length !== 1) {
    issues.add('unclear_paid_label');
    return false;
  }
  const paid = readings.filter(r => r.label === '实付款');
  const fragments = readings.filter(r => r.label === '实付整数部分');
  const anchors = boxes.filter(b => /实付/.test(normalize(b.text)));
  if (anchors.length > 1 || paid.length + fragments.length > 1) {
    issues.add('unclear_paid_label');
    return false;
  }
  const anchor = anchors[0];
  const paymentY = anchor ? anchor.y + anchor.h / 2 : paid[0]?.y;
  const reading = paid[0] ?? fragments[0];
  if (!paymentY || (anchor && reading && Math.abs(reading.y - paymentY) > anchor.h)) {
    issues.add('unclear_paid_label');
    row.review = '未能定位本单实付款，请核对日期并对照原图填写实付';
    return false;
  }

  const items = boxes.filter(b => b.y + b.h / 2 < (anchor?.y ?? paymentY));
  // A separate caption on the left of the item may advertise discounts.
  // Never discard a settlement label, a numeric discount or a currency value.
  for (const b of items) {
    const caption = normalize(b.text);
    if ((b.x + b.w <= .45 && /^[\p{Script=Han}]{2,12}优惠(?:使用|可用)$/u.test(caption)) ||
        (b.x + b.w <= .26 && /^可叠加[\p{Script=Han}]{0,5}优惠(?:使|使用|可用)?!?$/u.test(caption))) {
      text = text.replace(caption, '');
    }
  }
  // An extra fee can change only the digits under the overlay. Even a matching
  // integer part cannot corroborate the unit price in that case.
  if (/优惠|抵扣|折扣|减免|运费|满减|立减|折让|手续费|配送费|邮费|服务费|包装费|打包费|附加费|补贴|税费|保险费/.test(text) ||
      (fragments.length && /(?:^|[^\d])[+-]¥?\d[\d,.]*元?$/m.test(text))) {
    issues.add('settlement_adjustment');
    delete row.unitPrice;
    row.review = '本单有优惠或额外费用，实付款未读清，请核对支付凭证并填写';
    return false;
  }
  const prices = readings.filter(r => r.label === '单价' && r.y < (anchor?.y ?? paymentY));
  const candidates = items.filter(b => b.x >= .24 && /^¥[\d,.]+(?:[×xX*][1Iil丨|]?)?$/.test(normalize(b.text)));
  if (prices.length > 1 || candidates.length > 1) return false;
  const item = candidates[0];
  const boxed = item && cents(normalize(item.text).split(/[×xX*]/)[0]);
  const price = row.unitPrice ? Math.round(row.unitPrice * 100) :
    prices.length ? cents(prices[0].value) : item?.score >= .8 ? boxed : undefined;
  if (!price) {
    issues.add('missing_unit_price');
    row.review = '未读清单件价格，无法核对被遮挡的实付款，请对照原图填写';
    return false;
  }
  // There may be a dot with no decimal digits, a stray glyph after the
  // decimals, or a split label. Never drop a visible digit or a minus sign.
  const visible = text.match(/实付(?:款|金额)?:?\n?¥(\d{1,8}|\d{1,3}(?:,\d{3})+)(\.\d{0,2})?[^\d.,¥+\-\s万亿]{0,2}$/);
  const shown = visible && cents(visible[1] + (visible[2] === '.' ? '' : visible[2] ?? ''));
  const local = paid.length ? cents(paid[0].value) : undefined;
  const fragment = fragments[0];
  if ((visible && shown !== price) || (item && boxed !== price) ||
      (prices.length && cents(prices[0].value) !== price) || (paid.length && local !== price) ||
      (fragment && cents(fragment.value) !== price)) {
    issues.add('amount_conflict');
    delete row.unitPrice;
    row.review = '单价与实付款读数不一致，请核对支付凭证并填写实付';
    return false;
  }
  // A cropped decimal is never a complete payment. Only suggest a whole-yuan
  // single-item price when a separate crop of the same payment line corroborates
  // every integer digit and there is no readable fractional digit to overwrite.
  if (fragment && fragment.score >= .85 && anchor && anchor.score >= .8 &&
      prices.length === 1 && prices[0].score >= .85 && price % 100 === 0 &&
      (counts.length || quantities.length) && shown === price && visible?.[2] === '.' &&
      /^¥[1-9]\d{0,7}$/.test(normalize(fragment.value))) {
    row.amount = price / 100;
    delete row.unitPrice;
    row.review = '实付小数位被遮挡，整数部分与单价一致。已按单价预填，请核对实际支付金额和消费日期';
    issues.add('partial_paid_review');
    return true;
  }
  if (!local || !visible) {
    row.unitPrice = price / 100;
    row.review = '实付款末位不清，已找到同一订单的单价，请核对后填写';
    issues.add('missing_paid_read');
    return false;
  }
  row.amount = local / 100;
  delete row.unitPrice;
  row.review = '实付款局部识别与单价一致，请核对金额和消费日期';
  return true;
}

function completeList(layout: Layout, result: ReturnCapture, issues: Set<string>) {
  const text = normalizeCapture(layout.text);
  const rows = result.transactions;
  const bands = layout.bands;
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
  const headers = orderHeaders(lines);
  if (bands && bands.length >= 3 && bands.length <= 40 && !headers.length &&
      !blocked.test(text.replace(/全部\s*已完成\s*已退款/, '')) && !foreign.test(text)) {
    const existing = new Map(rows.map(row => [Number(row.description.match(/原图第(\d+)笔/)?.[1]), row]));
    result.transactions = bands.map((price, i) => {
      const position = i + 1;
      const old = existing.get(position);
      const unitPrice = old?.unitPrice ?? (price && price > 0 && price < 21474836.48 ? price : undefined);
      if (!unitPrice) issues.add('missing_amount');
      return { position, region: layout.bandRegions?.[i], date: '', amount: 0, unitPrice,
        description: '预售订单 · 原图第' + position + '笔',
        review: unitPrice ? '仅有候选金额，请核对状态、日期和实付款' : '未读清本笔，请对照原图补填或移除' };
    });
    issues.add('missing_status');
    const missing = result.transactions.filter(row => !row.unitPrice).length;
    result.warning = '定位到 ' + bands.length + ' 笔，' + (bands.length - missing) + ' 笔有候选金额，' + missing + ' 笔需补填。请逐笔确认已支付且未退款。';
    return;
  }
  const starts = layout.boxes?.filter(b => /订单(?:编号|号)/.test(normalize(b.text))).sort((a,b) => a.y - b.y) ?? [];
  if (foreign.test(text)) return;
  const byId = new Map(rows.map(row => [row.orderKey, row]));
  const excluded = new Set<string>();
  for (const [i, header] of headers.entries()) {
    const block = lines.slice(header.start, headers[i + 1]?.start).join('\n');
    const key = /^[A-Z0-9-]{8,48}$/.test(header.id) ? orderKey(header.id) : undefined;
    if (blocked.test(block) || /待付款/.test(block)) {
      if (key) excluded.add(key);
      issues.add('excluded');
      continue;
    }
    const item = key && byId.get(key);
    if (item && item.position !== i + 1) {
      const value = block.match(/实付(?:款|金额)?[: ]*([¥0-9.,]+)/)?.[1];
      if (value && item.amount && cents(value) !== Math.round(item.amount * 100)) {
        item.amount = 0;
        item.review = '同一订单实付金额不一致，请核对';
        issues.add('amount_conflict');
      }
      continue;
    }
    if (!item && /已完成/.test(block) && !/实付(?:款|金额)?\s*:?\s*¥?\s*0(?:\.0+)?\s*(?:元|$)/m.test(block)) {
      const { date, source } = orderDate(block, key ? header.id : '', true);
      const review = date && source === 'id' ? '日期由订单编号推算，请核对日期并补填实付款' : '实付款或编号不清晰，请核对后补填';
      const missing: OrderDraft = { date, amount: 0, orderKey: key,
        description: '预售订单 · 原图第' + (i+1) + '笔', position: i+1, review };
      rows.push(missing);
      if (key) byId.set(key, missing);
    }
  }
  const retained = rows.filter(row => !row.orderKey || !excluded.has(row.orderKey));
  let recovered = 0;
  if (starts.length === headers.length) for (const row of retained) {
    if (!row.position) continue;
    const first = starts[row.position - 1];
    if (!first) continue;
    const region = { top: Math.max(0, first.y - first.h), bottom: starts[row.position]?.y ?? 1 };
    row.region = region;
    const readings = layout.amounts?.filter(a => a.y >= first.y && a.y < region.bottom && a.score >= .8) ?? [];
    if (!row.amount && row.orderKey && (!bands?.length || bands.length === headers.length)) {
      const header = headers[row.position - 1];
      const block = lines.slice(header.bodyStart, headers[row.position]?.start).join('\n');
      if (header.status !== '已完成' || headers.filter(h => h.id === header.id).length !== 1) continue;
      const boxes = layout.boxes?.filter(b => b.y >= first.y && b.y < region.bottom) ?? [];
      if (reviewListPayment(row, block, boxes, readings, issues)) recovered++;
    }
    const local = readings.filter(a => a.label === '实付款');
    if (local.length === 1 && row.amount && cents(local[0].value) !== Math.round(row.amount * 100)) {
      row.amount = 0;
      delete row.unitPrice;
      row.review = '两次识别的实付款不同，请核对';
      issues.add('amount_conflict');
    }
  }
  // If a few headers disappeared, use the independently detected card regions.
  // Do not align by array index: a single gap would shift every later order.
  const regions = layout.bandRegions;
  if (bands && headers.length && regions?.length === bands.length && bands.length > headers.length &&
      starts.length === headers.length && bands.length <= 40 && !foreign.test(text)) {
    const positions = starts.map(b => regions.findIndex(r => b.y + b.h / 2 >= r.top && b.y + b.h / 2 < r.bottom));
    if (!positions.includes(-1) && new Set(positions).size === positions.length) {
      for (const row of retained) {
        const i = positions[(row.position ?? 0) - 1];
        if (i === undefined) continue;
        row.position = i + 1;
        row.region = regions[i];
        // A header gap can attach the next real payment to the previous order.
        if (row.amount && bands[i] !== row.amount) {
          row.amount = 0;
          delete row.unitPrice;
          row.review = '订单区域与实付款未能核对，请确认金额';
          issues.add('amount_conflict');
        }
      }
      for (const [i, region] of regions.entries()) {
        if (positions.includes(i)) continue;
        const content = layout.boxes?.filter(b => b.y >= region.top && b.y < region.bottom).map(b => b.text).join('') ?? '';
        if (blocked.test(content) || /待付款/.test(content)) continue;
        const price = bands[i];
        retained.push({ date: '', amount: 0, position: i+1, region,
          unitPrice: price && price > 0 && price < 21474836.48 ? price : undefined,
          description: '预售订单 · 原图第' + (i+1) + '笔', review: '编号未读清，请核对状态、日期和实付款' });
        issues.add('missing_id');
      }
    } else {
      issues.add('count_mismatch');
      result.warning = '部分订单编号与金额位置无法对应，请核对原图笔数。';
      for (const row of retained) row.review ||= '订单位置不确定，请对照原图核对';
    }
  }
  result.transactions = retained.sort((a,b) => (a.position ?? 0) - (b.position ?? 0));
  if (retained.some(row => !row.amount)) {
    result.warning = '部分实付款或订单信息不清晰，请核对后补填。已排除明确未付和退款的订单。';
  } else if (recovered) {
    result.warning = recovered + ' 笔实付款已根据局部识别结果预填。请核对金额和日期，未显示付款日期时按订单编号推算。' +
      (headers.length > retained.length ? '已跳过未完成、退款或重复的订单。' : '') +
      (retained.some(row => !row.date) ? '缺少消费日，请补填。' : '');
  } else if (excluded.size && !retained.length) result.warning = '已排除退款或未支付的订单。';
}

export async function reviewReturnImage(layout: Layout, purpose: CapturePurpose, banks: string[], retry?: () => Promise<string>) {
  const issues = new Set<string>();
  const raw = normalizeCapture(layout.text);
  const detail = purpose === 'plans' && (/订单详情/.test(raw) || /订单信息/.test(raw) && /下单时间|商品总额/.test(raw));
  const shipment = detail && /待出库/.test(raw);
  const summary = detail ? readSummary(layout, issues) : undefined;
  const text = normalizeCapture(summary?.text ?? raw);
  const checks = new Set<string>();
  const firstPass = parseReturnScreenshot(layout.text, purpose, banks, layout.bands, true, checks);
  const first = firstPass.transactions.length;
  let page = summary?.used ? parseReturnScreenshot(text, purpose, banks, undefined, true) : firstPass;
  let repeated: number | undefined;
  let conflictOnRetry = false;
  let accepted = !!summary?.used;
  if (summary) {
    const values = summary.found;
    const total = values.get('总金额');
    const goods = values.get('商品总额');
    const paid = values.get('实付款');
    const shipping = values.get('运费');
    const due = values.get('待付款');
    if (shipment && due === undefined) issues.add('missing_due');
    if (shipment && shipping === undefined) issues.add('missing_shipping');
    const subtotal = goods === undefined ? undefined : goods + (shipping ?? 0);
    const expected = total ?? subtotal;
    if ((total !== undefined && subtotal !== undefined && total !== subtotal) ||
        (paid !== undefined && expected !== undefined && paid !== expected)) issues.add('amount_conflict');
    if (shipment && retry && !issues.has('amount_conflict')) {
      const repaired = await reviewShipment(text, async () => {
        repeated = 0;
        const value = await retry().catch(() => '');
        if (!value.trim()) issues.add('retry_failed');
        return value;
      });
      if (repaired) {
        page = repaired;
        repeated = repaired.transactions.length;
        accepted = repeated > 0;
        if (accepted) {
          issues.delete('missing_due');
          issues.delete('missing_shipping');
        } else { conflictOnRetry = true; issues.add('retry_failed'); }
      }
    }
    if (blocked.test(text) || (due !== undefined && due > 0) || paid === 0 || foreign.test(text)) {
      issues.add('excluded');
      page.transactions = [];
      page.warning = '订单已取消、退款、尚未付清或币种不符，不作为人民币消费导入。';
    } else if (!page.transactions.length && !conflictOnRetry) {
      const draft = partialDetail(text, values, issues);
      if (draft) {
        page.transactions = [draft];
        page.warning = draft.review;
      }
    }
    for (const row of page.transactions) {
      row.region = { top: 0, bottom: 1 };
      if (issues.has('amount_conflict')) {
        row.amount = 0;
        row.review = '商品总额、订单总额或实付不一致，请对照优惠和支付凭证填写';
      } else if (issues.has('low_confidence')) {
        row.review = [row.review, '币种符号有歧义，请确认人民币金额'].filter(Boolean).join('。');
      }
    }
    if (issues.has('amount_conflict') && page.transactions.length) page.warning = '金额有冲突，未自动采用任何金额。';
  } else if (purpose === 'plans' && /预售订单|订单编号/.test(text)) {
    completeList(layout, page, issues);
  }
  locate(layout, page.transactions);
  for (const row of page.transactions) {
    if (!row.date) { issues.add('missing_date'); row.review ||= '日期未读清，请对照原图补填'; }
    if (!row.amount) issues.add('missing_amount');
    if (row.review) issues.add('manual_review');
  }
  if (!page.transactions.length && !issues.has('excluded')) issues.add('incomplete');
  if (purpose === 'plans' && !checks.size && /账单详情/.test(raw)) checks.add('payment_fallback');
  if (purpose === 'receipts' && page.transactions.some(row => !row.date && row.dayHint)) checks.add('day_only');
  if (checks.has('payment_unbalanced')) issues.add('amount_conflict');
  return { page, checks: [...checks], first, retry: repeated, accepted, issues: [...issues],
    reviewCount: page.transactions.filter(row => row.review || row.unitPrice || !row.date).length };
}
