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

export function parseScreenshotText(raw: string, bankNames: readonly string[] = []): {
  fields: ScreenshotFields; transactions: ScreenshotTransaction[]; unbilled?: true; warning?: string;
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
  const merchantLine = new RegExp(`^(.+?)\\s+${moneyPattern}\\s*(?:[>›])?$`);
  const metadataLine = new RegExp(`^(${datePattern})\\s+${tailPattern}\\s*(?:[>›])?$`);
  const summaryLabel = /还款日|账单日|出账日|到期日|应还金额|最低还款/;
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const flow = parseAccountFlow(lines);
  if (flow.length) return { fields: { bankName, currency }, transactions: flow, unbilled: true };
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
  return {
    fields: {
      bankName, tail, period, statementDate, currency, dueDate,
      amount,
      minAmount: amountAfter('最低还款(?:金额|额)?|Minimum (?:Payment|Amount Due)'),
    },
    transactions,
    ...(unbilled ? { unbilled: true as const } : {}),
    ...(expected !== undefined && expected !== transactions.length
      ? { warning: `截图标注交易 ${expected} 笔，本张识别 ${transactions.length} 笔。请对照原图核对，必要时补充截图。` } : {}),
  };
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
