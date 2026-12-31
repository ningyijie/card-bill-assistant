import { isValidYmd, ymd } from '../../lib/dates';
import type { ScreenshotTransaction } from '../bills/screenshot-parser';

const credit = /收款|转入|入账|到账|收入|汇入|回款|存入|来账|汇款入/;
const ignore = /余额|手续费|合计|总计|小计|累计|总收入|收入总额|本月收入|本月支出|支出|转出|付款|扣款|取款|消费|失败|处理中|待到账|待入账|未到账|已撤销|冻结/;
const amountLine = /^(.*?)([+-]?)\s*¥?\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})\s*元?\s*[>›〉》❯]?$/;
const card = /(?:储蓄卡|借记卡|收款卡|收款账户|本人账户|本方账号|一卡通)\s*[:(]?\s*(?:尾号)?\s*[\d*• ]*?(\d{4})(?!\d)/;
const counterparty = /付款方|付款账户|付款卡|付款人|对方|转出账户/;
// OCR 可能把「储蓄卡1234 20:21」连成「储蓄卡123420:21」，先分离时间再读卡尾。
function ownTail(line: string) {
  if (counterparty.test(line)) return;
  return line.split(/余额/)[0].trim().replace(/\d{2}:\d{2}(?::\d{2})?$/, '').match(card)?.[1];
}
const pad = (value: string) => value.padStart(2, '0');
const weekday = /^(?:周|星期)\s*([一二三四五六日天])/;

// 月份标题没有年份时，只预填最近两个月，并要求当天的星期与日历相符。
function recentDate(today: string, month: string, day: string, week: string) {
  const current = Number(today.slice(5, 7));
  const m = Number(month);
  if (!(m === current || m === (current === 1 ? 12 : current - 1))) return '';
  const stamp = (Number(today.slice(0, 4)) - Number(m > current)) + '-' + pad(month) + '-' + pad(day);
  if (!week || !isValidYmd(stamp) || stamp > today) return '';
  return '日一二三四五六'[new Date(stamp).getUTCDay()] === week.replace('天', '日') ? stamp : '';
}

// 工行以「金额 / 付款方 / 卡尾、时间及余额」展示。不能跨到下一笔取卡号。
function statementDetail(lines: string[], i: number) {
  const next = lines[i + 1] ?? '';
  if (ownTail(next) || counterparty.test(next) || amountLine.test(next) || /^(?:\d|余额|今天|昨天|昨日)/.test(next)) return next;
  const detail = lines[i + 2] ?? '';
  return /^[\p{Script=Han}]{0,10}(?:借记卡|储蓄卡)/u.test(detail) && ownTail(detail) ? detail : next;
}

// 只沿用同一张截图内的日期标题。下一张仍需看到日期，不能继承上一张的最后一天。
export function debitStatement(lines: string[], mask: (s: string) => string, both = false, checks?: Set<string>) {
  const heading = lines.slice(0, 8).join('\n');
  if (/未出账单|本期应还|账单日/.test(heading) || (!both && /信用卡\s*(?:尾号\s*)?\d{4}/.test(heading))) return;
  const signed = lines.filter(line => /[+-]\s*¥?\s*[\d,]+\.\d{2}/.test(line)).length;
  const list = /交易明细|账户明细|收支|明细查询|交易流水|储蓄卡|借记卡|账户流水/.test(heading);
  if (!list && signed < 2) return;
  if (!signed && lines.filter(l => amountLine.test(l)).length < 2 && !lines.some(l => credit.test(l) && amountLine.test(l))) return;
  if (signed < 2 && /收款成功|转入成功|到账金额|收款金额|转账详情|电子回单/.test(heading)) return;
  const tails = new Set(lines.map(ownTail).filter(Boolean));
  // “全部账户”可能同时包含多张卡。卡尾只能来自该笔，不能借用另一笔的尾号。
  const mixed = /全部账户|全部账号/.test(heading) || lines.some(l => /贷记卡/.test(l));
  const fields = { currency: 'CNY', tail: !mixed && tails.size === 1 ? [...tails][0] : undefined };
  const transactions: (ScreenshotTransaction & { dayHint?: string })[] = [];
  const today = ymd();
  let period = '', date = '', previous = '', dayHint = '', monthOnly = '';
  for (const [i, raw] of lines.entries()) {
    if (transactions.length === 200) break;
    let line = raw;
    const monthHeading = line.match(/^(0?[1-9]|1[0-2])\s*月(?:\s*收支分析.*)?$/);
    if (monthHeading) {
      monthOnly = monthHeading[1];
      period = date = previous = dayHint = '';
      continue;
    }
    const full = line.match(/^(20\d{2})\s*[-/.年]\s*(\d\d?)\s*[-/.月]\s*(\d\d?)日?(?!\d)/);
    const month = line.match(/^(?:交易明细|账户明细|收支|交易流水|明细查询)?\s*(20\d{2})\s*[-/.年]\s*(\d\d?)\s*(?:月|\s|$)/);
    const short = line.match(/^(\d\d?)\s*[-/月]\s*(\d\d?)日?(?=\s|$)/);
    // 工行日期列可能和交易摘要同一行，如「29 ¥ 他行汇入」。排除金额、时间、卡号。
    const inlineWeek = line.match(/^(\d\d?)\s*日?\s*(?:周|星期)\s*([一二三四五六日天])/);
    const day = inlineWeek ?? line.match(/^(\d\d?)\s*日/) ??
      line.match(/^(\d\d?)(?=\s*(?:¥\s*)?(?:他行汇入|跨行转入|网银来账|转账收入|转入|汇入|回款|跨行汇款|消费|金融付款|$))/);
    const yearMonth = full || month;
    const header = yearMonth || short || day;
    if (header) {
      if (yearMonth) {
        period = yearMonth[1] + '-' + pad(yearMonth[2]);
        monthOnly = '';
      }
      const stamp = full ? period + '-' + pad(full[3]) : day ? period + '-' + pad(day[1])
        : short && period.endsWith('-' + pad(short[1])) ? period + '-' + pad(short[2]) : '';
      date = isValidYmd(stamp) ? stamp : '';
      if (day && monthOnly) {
        const week = inlineWeek?.[2] ?? lines[i + 1]?.match(weekday)?.[1];
        date = recentDate(today, monthOnly, day[1], week ?? '');
      }
      dayHint = !date && !period && day && Number(day[1]) >= 1 && Number(day[1]) <= 31 ? pad(day[1]) : '';
      previous = '';
      line = line.slice(header[0].length).trim();
      if (day) line = line.replace(/^¥\s*(?=[\p{Script=Han}])/u, '');
      if (!line || (month && !full)) continue;
    } else if (/^(今天|昨日|昨天|前天)/.test(line)) {
      date = '';
      dayHint = '';
      previous = '';
      continue;
    }
    const match = line.match(amountLine);
    if (!match) {
      previous = card.test(line) || counterparty.test(line) ? '' : line;
      continue;
    }
    const [, title, sign, value] = match;
    const label = title.trim() || previous;
    previous = '';
    const outgoing = sign === '-' || (!sign && /支出|转出|付款|扣款|消费/.test(label));
    const skip = both ? /余额|合计|总计|小计|累计|本月收入|本月支出|失败|处理中|待到账|待入账|未到账|已撤销|冻结/.test(label)
      || (!sign && !outgoing && !credit.test(label)) : sign === '-' || (sign !== '+' && !credit.test(label)) || ignore.test(label);
    if (skip ||
        /[+-]\s*[\d,]+\.\d\d/.test(label) || /^(?:失败|交易失败|处理中|待到账|已撤销)$/.test(lines[i + 1] ?? '')) continue;
    const amount = Number(value.replace(/,/g, ''));
    if (!(amount > 0 && amount < 21474836.48)) continue;
    const detail = statementDetail(lines, i);
    const cardTail = ownTail(detail);
    const meta = cardTail ? detail : '';
    const tail = cardTail || fields.tail;
    if (monthOnly && date) checks?.add('statement_calendar');
    if (!both) checks?.add(tail ? 'receipt_tail' : 'receipt_no_tail');
    const time = (meta || (/^\d{1,2}:\d\d(?::\d\d)?$/.test(detail) ? detail : '')).match(/\d{1,2}:\d\d(?::\d\d)?/)?.[0];
    const description = mask((label || (outgoing ? '储蓄卡支出' : '储蓄卡入账')) + (time ? ' ' + time : ''));
    transactions.push({ date, description, amount: both && !outgoing ? -amount : amount, tail, ...(dayHint ? { dayHint } : {}) });
  }
  if (mixed && transactions.length && transactions.every(t => t.tail === transactions[0].tail)) fields.tail = transactions[0].tail;
  const warning = !transactions.length ? (both ? '未识别到收支明细，请保留日期和金额正负号。' : '未识别到明确的入账，请保留日期、摘要和金额正负号。')
    : transactions.some(t => !t.date) ? '部分流水缺少年月日，请核对截图或补填日期。' : undefined;
  return { fields, transactions, warning };
}
