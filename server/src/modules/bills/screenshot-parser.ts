import { fromYmd, isValidYmd } from '../../lib/dates';
import { paymentChannel } from './payment-channel';

export interface ScreenshotTransaction {
  date: string;
  description: string;
  amount: number;
  tail?: string;
}

export interface ScreenshotFields {
  bankName?: string;
  tail?: string;
  period?: string;
  statementDate?: string;
  dueDate?: string;
  amount?: number;
  minAmount?: number;
  currency?: string;
}

const datePattern = String.raw`(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?`;
// OCR 偶尔把千位逗号识别成小数点。只接受完整数字，末尾的分隔符才是小数点。
const moneyPattern = String.raw`([-+−]?\s*(?:[¥￥$]\s*)?(?:\d{1,3}(?:\s*[.,]\s*\d{3})+|\d+)\s*[.,]\s*\d{2})(?![\d.,]|\s*[.,]\s*\d)`;
const shortDatePattern = String.raw`(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d|\s*[-/.年月])\s*日?`;
const tailPattern = String.raw`(?:尾号|卡片尾号|卡号后[四4]位|后[四4]位|[*•·]{2,})[\s:(]{0,8}(\d{4})(?!\d)`;

function dateValue(value?: string): string | undefined {
  const m = value?.match(new RegExp(datePattern));
  if (!m) return undefined;
  const result = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  return isValidYmd(result) ? result : undefined;
}

function moneyValue(value: string): number {
  const numberText = value.replace(/−/g, '-').replace(/[¥￥$\s]/g, '');
  const point = Math.max(numberText.lastIndexOf('.'), numberText.lastIndexOf(','));
  return Number(numberText.slice(0, point).replace(/[.,]/g, '') + '.' + numberText.slice(point + 1));
}

function unique<T>(values: (T | undefined)[]): T | undefined {
  const found = [...new Set(values.filter((item): item is T => item !== undefined))];
  return found.length === 1 ? found[0] : undefined;
}

function parseAccountFlow(lines: string[]): ScreenshotTransaction[] {
  const heading = lines.slice(0, 9);
  if (!heading.some((line) => /收支(?:明细)?/.test(line))) return [];
  const month = heading.map((line) => line.match(/^(20\d{2})\s*[-–—/.年]\s*(1[0-2]|0?[1-9])(?:月|(?=\s|$))/u)).find(Boolean);
  if (!month) return [];

  const period = `${month[1]}-${month[2].padStart(2, '0')}`;
  const metadata = /^信用卡\s*(?:尾号\s*)?(\d{4})\s*(?:\d{1,2}[:：]\d{2})?\s*$/;
  const signedMoney = moneyPattern.replace('[-+−]?', '[-+−]');
  const withAmount = new RegExp(`^(.+?)\\s*${signedMoney}\\s*(?:[>›〉》❯])?$`);
  const amountOnly = new RegExp(`^${signedMoney}\\s*(?:[>›〉》❯])?$`);
  const rows: ScreenshotTransaction[] = [];
  let date = '';
  for (const [index, line] of lines.entries()) {
    if (rows.length >= 200) break;
    const day = line.match(/^(\d{1,2})\s*日$/u);
    if (day) {
      const candidate = `${period}-${day[1].padStart(2, '0')}`;
      date = isValidYmd(candidate) ? candidate : '';
      continue;
    }
    const card = line.match(metadata);
    if (!card || !index) continue;
    const previous = lines[index - 1].replace(/[–—](?=\s*[¥￥$\d])/g, '-');
    const separateAmount = previous.match(amountOnly);
    const inline = separateAmount ? null : previous.match(withAmount);
    const rawAmount = separateAmount?.[1] ?? inline?.[2];
    const description = separateAmount ? lines[index - 2] : inline?.[1];
    if (!description?.trim() || metadata.test(description) || /^\d{1,2}\s*日$/u.test(description) || !rawAmount) continue;
    const amount = -moneyValue(rawAmount);
    if (Number.isFinite(amount)) rows.push({ date, description: description.trim().slice(0, 512), amount, tail: card[1] });
  }
  return rows;
}

// 账单列表左右两栏不一定共用基线。仅合并相邻、独占一行的字段，不能跨商户找日期。
const arrow = `(?:[>›〉》❯»])?`;
const dateOnly = new RegExp(`^${datePattern}\\s*${arrow}$`);
const tailOnly = new RegExp(`^${tailPattern}\\s*${arrow}$`);
const tailFirst = new RegExp(`^(${tailPattern})\\s*(${datePattern})\\s*${arrow}$`);
const amountOnlyLine = new RegExp(`^${moneyPattern}\\s*${arrow}$`);
const merchantLine = new RegExp(`^(.+?)\\s+${moneyPattern}\\s*${arrow}$`);
const metadataLine = new RegExp(`^(${datePattern})\\s*${tailPattern}\\s*${arrow}$`);

function statementLines(raw: string[]) {
  const lines: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i];
    const next = raw[i + 1] ?? '';
    // 换行的公司后缀有时与尾号同排，或者夹在商户和独立金额之间。
    const suffix = line.match(new RegExp(`^(公司|司)\\s*(${tailPattern})\\s*${arrow}$`));
    const previous = lines.at(-1) ?? '';
    const prefix = previous.match(merchantLine)?.[1] ?? previous;
    if (paymentChannel(prefix) && /有限公?$/.test(prefix)) {
      if (suffix && dateOnly.test(next) && previous.match(merchantLine)) {
        lines.push(suffix[1], next.match(new RegExp(datePattern))![0] + ' ' + suffix[2]);
        i++;
        continue;
      }
      if (/^(公司|司)$/.test(line) && amountOnlyLine.test(next) && !/\d[.,]\d/.test(previous)) {
        lines.push(line + ' ' + next);
        i++;
        continue;
      }
    }
    const reversed = line.match(tailFirst);
    if (reversed) {
      lines.push(reversed[3] + ' ' + reversed[1]);
    } else if ((dateOnly.test(line) && tailOnly.test(next)) || (tailOnly.test(line) && dateOnly.test(next))) {
      const [date, tail] = dateOnly.test(line) ? [line, next] : [next, line];
      lines.push(date.match(new RegExp(datePattern))![0] + ' 尾号' + tail.match(tailOnly)![1]);
      i++;
    } else if ((paymentChannel(line) || line === '银联信用卡还') && !merchantLine.test(line)
      && !/\d[.,]\d/.test(line) && amountOnlyLine.test(next)) {
      lines.push(line + ' ' + next);
      i++;
    } else {
      lines.push(line);
    }
  }
  return lines;
}

// 总支出是整张截图所列各卡的正向支出，不能与扣除退款后的待还款金额比较。
function spendCents(rows: ScreenshotTransaction[]) {
  return rows.reduce((sum, row) => row.amount > 0 ? sum + Math.round(row.amount * 100) : sum, 0);
}

function reviewWarning(rows: ScreenshotTransaction[], expected?: number, total?: number, retried = false) {
  const delta = total === undefined ? 0 : Math.round(total * 100) - spendCents(rows);
  const count = expected !== undefined && (retried || expected !== rows.length)
    ? '截图标注交易 ' + expected + ' 笔，本张识别 ' + rows.length + ' 笔。' : '';
  if (!count && !delta) return {};
  const gap = delta ? '本张各卡支出合计比截图总支出' + (delta > 0 ? '少' : '多') + ' ' + (Math.abs(delta) / 100).toFixed(2) + ' 元。' : '';
  return { warning: (retried ? '已二次识别，' : '') + count + gap + '请对照原图和已有流水核对，避免重复补录。' };
}

// 动卡空间已出账列表：卡尾在页首，商户和金额在上，月日、时间和交易类型在下。
function citicAppStatement(lines: string[]) {
  const header = lines.slice(0, 6).join('\n');
  const bankLine = lines.slice(0, 4).find(line => /中信/.test(line));
  const month = header.match(/(20\d{2})[年./-](0?[1-9]|1[0-2])(?!\d|[-/.月]\d)/);
  if (!bankLine || !month || /未出[账帐]单/.test(header)) return;
  const tail = bankLine.match(/(?:[([]|尾号|[^\d])(\d{4})(?=[)\]]|$)/)?.[1];
  if (!tail && !/中信银行/.test(bankLine)) return;
  const period = month[1] + '-' + month[2].padStart(2, '0');
  const dated = /^(\d{1,2})[-/.月](\d{2})/;
  const money = new RegExp(`^(.*?)(?:\\s+[vx×]?|[¥￥]|(?<=[\\p{Script=Han}…)])(?=\\d))\\s*([¥￥]?\\s*${moneyPattern})\\s*${arrow}$`, 'iu');
  const transactions: ScreenshotTransaction[] = [];
  let uncertain = 0;
  for (let i = 1; i < lines.length && transactions.length < 200; i++) {
    const stamp = lines[i].match(dated);
    if (!stamp) continue;
    const raw = lines[i - 1];
    const pair = raw.match(money);
    const only = raw.replace(/^[vx×]\s*/i, '').match(amountOnlyLine);
    if (!only && !pair) continue;
    const prior = lines[i - 2] ?? '';
    const description = only ? (dated.test(prior) ? '' : prior) : pair![1].trim();
    if (/账单金额|还款额|还款金额|账单分期|立即还款|总金额/.test(description)) continue;
    const amount = moneyValue(only?.[1] ?? pair![2]);
    if (!Number.isFinite(amount)) continue;
    const m = Number(stamp[1]);
    const year = Number(month[1]) - Number(m > Number(month[2]));
    const date = (m === Number(month[2]) || m === (Number(month[2]) + 10) % 12 + 1)
      ? dateValue(year + '-' + m + '-' + stamp[2]) : undefined;
    if (!date || !description) uncertain++;
    transactions.push({ date: date ?? '', description: description.slice(0, 512), amount });
  }
  if (!transactions.length) return;
  const top = lines.slice(0, 10);
  const summary = top.map(line => line.replace(/^[vx×]\s*/i, '').match(amountOnlyLine))
    .flatMap(match => match ? [moneyValue(match[1])] : []);
  const billed = top.findIndex(line => /本期账单金额|本期应还金额/.test(line));
  const labeled = billed < 0 ? undefined : top[billed].match(new RegExp(moneyPattern)) ??
    top[billed + 1]?.match(amountOnlyLine);
  const amount = labeled ? moneyValue(labeled[1]) : summary.length >= 2 ? unique(summary) : undefined;
  const expectedCount = Number(top.join(' ').match(/(?:账单|共|交易笔数)[( :]*(\d{1,4})\s*笔/)?.[1]) || undefined;
  const warnings = [expectedCount && expectedCount !== transactions.length &&
    `标注 ${expectedCount} 笔，识别 ${transactions.length} 笔。`,
    uncertain && `${uncertain} 笔缺少日期或商户，请补填。`,
    '请核对账期、金额和退款方向。已有中信汇总邮件时仅补明细，已有银行明细时跳过。'];
  return { fields: { bankName: '中信银行', period, tail, currency: 'CNY', amount },
    transactions, expectedCount, warning: warnings.filter(Boolean).join('') };
}

export function parseScreenshotText(raw: string, bankNames: readonly string[] = []): {
  fields: ScreenshotFields; transactions: ScreenshotTransaction[]; unbilled?: true; warning?: string; expectedCount?: number;
  expectedSpend?: number;
} {
  const text = raw.replace(/^\s*[\u2460-\u24ff][^\S\n]*/gmu, '').normalize('NFKC')
    .replace(/([\p{Script=Han}])[^\S\n]+(?=[\p{Script=Han}])/gu, '$1')
    .replace(/[–—−](?=\s*\d)/g, '-');
  const afterLabel = (label: string, expression: string) =>
    new RegExp(`(?:${label})[：:\\s]{0,12}(${expression})`, 'gi');
  const dateAfter = (label: string) =>
    unique([...text.matchAll(afterLabel(label, datePattern))].map((match) => dateValue(match[1])));
  const shortDateAfter = (label: string, year: number, after?: string) => unique(
    [...text.matchAll(afterLabel(label, shortDatePattern))].map((match) => {
      const date = dateValue(`${year}-${match[2]}-${match[3]}`);
      return date && after && date < after ? dateValue(`${year + 1}-${match[2]}-${match[3]}`) : date;
    }),
  );
  const amountAfter = (label: string) =>
    unique([...text.matchAll(afterLabel(label, `(?:\\(?(?:CNY|RMB|USD|HKD|人民币|美元|港币)\\)?)?\\s*${moneyPattern}`))]
      .map((match) => moneyValue(match[2])).filter(Number.isFinite));
  const explicitPeriod = unique(
    [...text.matchAll(/(20\d{2})\s*年\s*(1[0-2]|0?[1-9])\s*月(?:份)?(?:信用卡)?(?:电子)?账单/g)]
      .map((match) => `${match[1]}-${match[2].padStart(2, '0')}`),
  );
  const statementLabel = '出账日(?:期)?|账单日(?:期)?|statement date';
  const projectedStatement = explicitPeriod && shortDateAfter(statementLabel, Number(explicitPeriod.slice(0, 4)));
  const statementDate = dateAfter(statementLabel)
    ?? (projectedStatement?.slice(0, 7) === explicitPeriod ? projectedStatement : undefined);
  const period = statementDate?.slice(0, 7) ?? explicitPeriod;
  const dueLabel = '最后还款日(?:期)?|到期还款日(?:期)?|最迟还款日(?:期)?|还款截止日(?:期)?|还款日(?:期)?|(?:payment )?due date';
  const projectedDue = statementDate && shortDateAfter(dueLabel, Number(statementDate.slice(0, 4)), statementDate);
  const dueDate = dateAfter(dueLabel) ?? (projectedDue && statementDate &&
    fromYmd(projectedDue).getTime() - fromYmd(statementDate).getTime() <= 90 * 86400_000 ? projectedDue : undefined);
  const tail = unique([...text.matchAll(new RegExp(tailPattern, 'g'))].map((match) => match[1]));
  const heading = text.split('\n', 5).join('\n');
  const bankName = unique(bankNames.filter((name) => heading.includes(name)));
  const currencies = [
    ['CNY', /人民币|\b(?:CNY|RMB)\b|¥/i],
    ['USD', /美元|\bUSD\b|US\$/i],
    ['HKD', /港[币元]|\bHKD\b|HK\$/i],
    ['JPY', /日[元圆]|\bJPY\b/i],
    ['EUR', /欧元|\bEUR\b|€/i],
    ['GBP', /英镑|\bGBP\b|£/i],
  ] as const;
  const currency = unique(currencies.filter(([, pattern]) => pattern.test(text)).map(([code]) => code));
  const transactions: ScreenshotTransaction[] = [];
  const transactionLine = new RegExp(`^\\s*(${datePattern}|(?:0?[1-9]|1[0-2])[-/.](?:[0-2]?\\d|3[01]))\\s+(.+?)\\s+${moneyPattern}\\s*(?:CNY|RMB|USD|HKD|元)?(?:\\s+${tailPattern})?\\s*$`, 'i');
  const summaryLabel = /还款日|账单日|出账日|到期日|应还金额|最低还款/;
  const rawLines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const citic = citicAppStatement(rawLines);
  if (citic) return citic;
  const flow = parseAccountFlow(rawLines);
  if (flow.length) return { fields: { bankName, currency }, transactions: flow, unbilled: true };
  const lines = statementLines(rawLines);
  for (const [index, line] of lines.entries()) {
    if (transactions.length >= 200) break;
    const metadata = line.match(metadataLine);
    let merchant = metadata ? lines[index - 1]?.match(merchantLine) : undefined;
    // 长商户名的公司后缀可能换行，金额可能在第一行或第二行。限定渠道、公司后缀和唯一金额，避免跨笔拼接。
    if (metadata && index >= 2 && (paymentChannel(lines[index - 2]) || /^银联信用卡还\s/.test(lines[index - 2]))) {
      const first = lines[index - 2].match(merchantLine);
      const prefix = first?.[1] ?? lines[index - 2];
      const suffix = merchant?.[1] ?? lines[index - 1];
      const amountText = first ? (merchant ? null : first[2]) : merchant?.[2];
      const name = prefix + suffix;
      if (amountText && /^[\p{Script=Han}]{1,10}$/u.test(suffix)
        && /(?:有限公[司]?|股份公司|集团公司)$/.test(name)) {
        merchant = (name + ' ' + amountText).match(merchantLine);
      } else if (amountText && prefix === '银联信用卡还' && /^款(?:[-—\s]*\d{1,4}[*•·.]+\d{1,4})?$/.test(suffix.replace(/\s/g, ''))) {
        // 只保留还款类型，避免把换行的付款卡信息误作商户。
        merchant = ('银联信用卡还款 ' + amountText).match(merchantLine);
      }
    }
    if (metadata && merchant && !summaryLabel.test(merchant[1]) && !dateValue(merchant[1])) {
      const date = dateValue(metadata[1]);
      if (date) transactions.push({ date, description: merchant[1].slice(0, 512), amount: moneyValue(merchant[2]), tail: metadata[5] });
      continue;
    }
    const m = line.match(transactionLine);
    if (!m || summaryLabel.test(m[5])) continue;
    const date = dateValue(m[1]) ?? m[1].replace(/[/.]/g, '-');
    const amount = moneyValue(m[6]);
    if (Number.isFinite(amount) && m[5].trim()) {
      transactions.push({ date, description: m[5].trim().slice(0, 512), amount, ...(m[7] ? { tail: m[7] } : {}) });
    }
  }
  const amount = amountAfter('本期应还(?:总额|金额|款项)?|本期账单金额|应还总额|(?<!最低)应还金额|账单总额|Total Amount Due|(?<!Minimum )Amount Due');
  const expected = unique([...text.matchAll(/交易笔数\s*:?\s*(\d{1,5})\s*笔/g)].map(m => Number(m[1])));
  const unbilled = /未出[账帐]单/.test(text) && !statementDate && !dueDate && amount === undefined;
  const total = unbilled && expected !== undefined && (!currency || currency === 'CNY')
    ? amountAfter('总支出金额(?:\\(元\\))?') : undefined;
  return {
    fields: {
      bankName, tail, period, statementDate, currency, dueDate,
      amount,
      minAmount: amountAfter('最低还款(?:金额|额)?|Minimum (?:Payment|Amount Due)'),
    },
    transactions,
    ...(unbilled ? { unbilled: true as const } : {}),
    ...(expected !== undefined ? { expectedCount: expected } : {}),
    ...(total !== undefined ? { expectedSpend: total } : {}),
    ...reviewWarning(transactions, expected, total),
  };
}

type ParsedPage = ReturnType<typeof parseScreenshotText>;

export function needsStatementRetry(page: ParsedPage, text: string) {
  if (!page.unbilled) return false;
  return (page.expectedCount != null && page.expectedCount > page.transactions.length) ||
    (page.expectedSpend != null && Math.round(page.expectedSpend * 100) !== spendCents(page.transactions)) ||
    unmatchedChannelAmounts(text, page.transactions).length > 0;
}

// 局部重读只能补同一笔缺失的日期。相邻有效日期界定范围，绝不按上下行猜日期。
export function retryStatementDates(first: ParsedPage, second: ParsedPage) {
  const rows = first.transactions;
  if (!rows.length || rows.length !== second.transactions.length || first.fields.period !== second.fields.period ||
      first.fields.bankName !== '中信银行' || second.fields.bankName !== first.fields.bankName ||
      first.fields.tail !== second.fields.tail || first.fields.amount !== second.fields.amount) return null;
  const filled: number[] = [];
  const transactions = rows.map((row, i) => {
    const next = second.transactions[i];
    if (row.date || !dateValue(next.date) || next.description !== row.description || next.amount !== row.amount) return row;
    const before = rows.slice(0, i).reverse().find(r => r.date)?.date;
    const after = rows.slice(i + 1).find(r => r.date)?.date;
    if (!before || !after || !isValidYmd(before) || !isValidYmd(after) || before < next.date || next.date < after ||
        fromYmd(before).getTime() - fromYmd(after).getTime() > 86400000) return row;
    filled.push(i + 1);
    return { ...row, date: next.date };
  });
  if (!filled.length || transactions.some((r, i) => i && r.date && transactions[i-1].date && transactions[i-1].date < r.date)) return null;
  const missing = transactions.flatMap((r, i) => r.date && r.description ? [] : [i + 1]);
  const note = missing.length ? '第 ' + missing.join('、') + ' 笔缺少日期或商户，请补填。' : '';
  return { transactions, warning: '已复读第 ' + filled.join('、') + ' 笔日期，请核对。' + note +
    (first.warning ?? '').replace(/\d+ 笔缺少日期或商户，请补填。/, '') };
}

// 二次识别只补缺，不把两次 OCR 的商户错字当成两笔。所有原记录必须按原顺序完整匹配。
export function retryScreenshotRows(first: ReturnType<typeof parseScreenshotText>, second: ReturnType<typeof parseScreenshotText>) {
  const expected = first.expectedCount ?? second.expectedCount;
  if (!first.unbilled || !second.unbilled || !expected || (second.expectedCount != null && second.expectedCount !== expected)
    || second.transactions.length <= first.transactions.length || second.transactions.length > expected
    || (first.fields.currency && second.fields.currency && first.fields.currency !== second.fields.currency)) return null;
  const total = first.expectedSpend ?? second.expectedSpend;
  if (total !== undefined && ((second.expectedSpend !== undefined && second.expectedSpend !== total)
    || spendCents(second.transactions) > Math.round(total * 100))) return null;
  const rows: ScreenshotTransaction[] = [];
  let i = 0;
  for (const row of second.transactions) {
    if (!row.tail || !dateValue(row.date)) return null;
    const previous = first.transactions[i];
    if (previous && row.date === previous.date && row.tail === previous.tail && row.amount === previous.amount) {
      rows.push(previous);
      i++;
    } else {
      rows.push(row);
    }
  }
  if (i !== first.transactions.length) return null;
  return { transactions: rows, ...reviewWarning(rows, expected, total, true) };
}

export function screenshotTransactionKey(transaction: ScreenshotTransaction): string {
  return JSON.stringify([
    transaction.date,
    transaction.description.normalize('NFKC').replace(/\s/g, '').toLowerCase(),
    Math.round(transaction.amount * 100),
  ]);
}

/** 不因日期和金额偶然相同而跨商户去重；同页出现的重复笔数完整保留。 */
export function combineScreenshotTransactions(pages: ScreenshotTransaction[][]): ScreenshotTransaction[] {
  const result: ScreenshotTransaction[] = [];
  const counts = new Map<string, number>();
  for (const page of pages) {
    const pageCounts = new Map<string, number>();
    for (const row of page) {
      const key = screenshotTransactionKey(row);
      const count = (pageCounts.get(key) ?? 0) + 1;
      pageCounts.set(key, count);
      if (count <= (counts.get(key) ?? 0)) continue;
      counts.set(key, count);
      result.push(row);
    }
  }
  return result;
}

// 只在当前用户的核对页面提示未配对的渠道金额。不能据此推断卡片、日期或自动入账。
export function unmatchedChannelAmounts(text: string, rows: ScreenshotTransaction[]) {
  const remaining = rows.map(row => row.amount);
  const missing: number[] = [];
  for (const line of text.normalize('NFKC').split('\n')) {
    const match = line.trim().match(merchantLine);
    if (!match || !paymentChannel(match[1])) continue;
    const amount = moneyValue(match[2]);
    const index = remaining.indexOf(amount);
    if (index >= 0) remaining.splice(index, 1);
    else if (Number.isFinite(amount)) missing.push(amount);
  }
  return missing.slice(0, 10);
}
