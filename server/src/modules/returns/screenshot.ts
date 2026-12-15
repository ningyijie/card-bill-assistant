import { isValidYmd } from '../../lib/dates';
import { parseScreenshotText, type ScreenshotTransaction } from '../bills/screenshot-parser';

export type CapturePurpose = 'plans' | 'receipts';

function mask(value: string) {
  return value.replace(/(?:\d[ -]?){12,}/g, s => '尾号' + s.replace(/\D/g, '').slice(-4)).slice(0, 120);
}

// 截图只产生核对草稿。信用卡账单以支出为正，收支流水以入账为正。
export function parseReturnScreenshot(raw: string, purpose: CapturePurpose, banks: string[] = []) {
  const text = raw.normalize('NFKC').replace(/([\p{Script=Han}])[^\S\n]+(?=[\p{Script=Han}])/gu, '$1')
    .replace(/[−–—]/g, '-').replace(/([+-])\s*¥\s*/g, '$1').replace(/¥\s*([+-])/g, '$1');
  const { fields, transactions } = parseScreenshotText(text, banks);
  const rows: ScreenshotTransaction[] = [];
  const incoming = purpose === 'receipts';
  const result = { fields, transactions: rows };
  if ((fields.currency && fields.currency !== 'CNY') || /美元|港币|USD|HKD|\$|€/.test(text)) return result;
  if (/失败|处理中|待到账|待支付|已撤销/.test(text) && transactions.length <= 1) return result;

  const bill = /信用卡|未出账单|本期应还|账单日/.test(text);
  const flow = /收支(?:明细)?/.test(text) && /信用卡\s*(?:尾号\s*)?\d{4}/.test(text);
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
  const positiveLines = lines.filter(line => /\+\s*\d/.test(line));
  for (const row of transactions) {
    if (/余额|手续费|应还|失败|处理中|待到账/.test(row.description)) continue;
    const credit = /收款|转入|入账|到账|收入|汇入|回款/.test(row.description);
    const debit = /支出|转出|付款|消费/.test(row.description);
    // 无符号、无方向的普通明细沿用上传时选择的类型，留给用户核对。
    let isIncoming = incoming;
    if (flow) isIncoming = row.amount < 0;
    else if (credit || debit) isIncoming = credit;
    else if (bill) isIncoming = row.amount < 0;
    else if (row.amount < 0) isIncoming = false;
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
