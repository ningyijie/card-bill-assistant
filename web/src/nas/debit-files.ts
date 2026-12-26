import { unzipSync, strFromU8 } from 'fflate';

export type DebitDraft = { date: string; description: string; amount: number; tail?: string };
function xml(bytes: Uint8Array) {
  const text = strFromU8(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('不支持此工作簿格式');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Excel 文件无法读取');
  return doc;
}
function excel(bytes: Uint8Array) {
  let total = 0;
  const files = unzipSync(bytes, { filter: file => {
    if (!/^xl\/(sharedStrings|worksheets\/sheet1|workbook)\.xml$/.test(file.name)) return false;
    total += file.originalSize;
    if (total > 12_000_000) throw new Error('工作表过大，请分月导出');
    return true;
  } });
  if (!files['xl/worksheets/sheet1.xml']) throw new Error('请将流水放在第一个工作表');
  if (files['xl/workbook.xml'] && /^(1|true)$/.test(xml(files['xl/workbook.xml']).querySelector('workbookPr')?.getAttribute('date1904') ?? ''))
    throw new Error('请另存为 CSV 后导入，以免日期偏移');
  const strings = files['xl/sharedStrings.xml'] ? Array.from(xml(files['xl/sharedStrings.xml']).querySelectorAll('si'), n => n.textContent ?? '') : [];
  return Array.from(xml(files['xl/worksheets/sheet1.xml']).querySelectorAll('row'), row => {
    const out: string[] = [];
    for (const cell of row.querySelectorAll('c')) {
      const column = cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0];
      const index = column ? [...column].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : out.length;
      if (index > 255) continue;
      const raw = cell.querySelector('v, is')?.textContent ?? '';
      out[index] = cell.getAttribute('t') === 's' ? strings[Number(raw)] ?? '' : raw;
    }
    return out;
  });
}

function csv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  const delimiter = text.split('\n').some(l => l.includes('\t') && /日期|交易时间/.test(l)) ? '\t' : ',';
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n';
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (ch === delimiter || ch === '\n')) {
      row.push(field.trim()); field = '';
      if (ch === '\n') { rows.push(row); row = []; }
    } else field += ch;
  }
  if (quoted) throw new Error('CSV 引号未闭合，请检查文件');
  return rows;
}
function dateOf(raw: string) {
  if (/^\d{5}(\.\d+)?$/.test(raw)) return new Date((Math.floor(Number(raw)) - 25569) * 86400000).toISOString().slice(0, 10);
  const m = raw.match(/^(20\d\d)[年./-]?(\d\d?)[月./-]?(\d\d?)/);
  return m ? m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0') : '';
}
export function parseDebitFile(bytes: Uint8Array, xlsx: boolean) {
  if (bytes.byteLength > 5_000_000) throw new Error('单个表格请控制在 5 MB 以内');
  const utf = xlsx ? '' : new TextDecoder().decode(bytes);
  const rows = xlsx ? excel(bytes) : csv(utf.includes('�') ? new TextDecoder('gb18030').decode(bytes) : utf);
  const index = rows.findIndex(r => r.some(s => /日期|交易时间|记账时间|入账时间/.test(s)) && r.some(s => /金额|收入|支出|发生额/.test(s)));
  if (index < 0) throw new Error('未找到日期和金额表头，请检查首张工作表');
  const head = rows[index].map(s => s.normalize('NFKC').replace(/\s|\(.*?\)/g, ''));
  const col = (re: RegExp) => head.findIndex(s => !!s && re.test(s));
  const day = col(/日期|交易时间|记账时间|入账时间/);
  const title = col(/摘要|交易描述|交易说明|商户名称|交易对方|交易类型|用途|对方户名|备注/);
  const merchant = col(/商户名称|交易对方|对方户名/);
  const clock = col(/^(交易时间|时间)$/);
  const out = col(/^(支出|借方|付出|支取)(金额|发生额)?$/);
  const inc = col(/^(收入|贷方|存入)(金额|发生额)?$/);
  const sign = col(/^(收支方向|收支|收\/支|借贷标志|借贷方向|方向|交易方向)$/);
  const value = col(/^(交易金额|金额|发生额|交易额|人民币金额|收支金额|交易发生额)$/);
  const currency = col(/币种|货币/);
  if (title < 0 || (value < 0 && out < 0 && inc < 0)) throw new Error('需要摘要、交易金额或收支分列，请检查表头');
  const drafts: DebitDraft[] = [];
  let skipped = 0;
  for (const row of rows.slice(index + 1)) {
    const get = (n: number) => row[n]?.normalize('NFKC').trim() || '';
    if (!row.some(Boolean) || /合计|总计|小计/.test(get(day))) continue;
    const number = (n: number) => {
      const raw = get(n).replace(/[¥,\s元]/g, '').replace(/−/g, '-');
      return /^[+-]?\d+(\.\d{1,2})?$/.test(raw) ? Math.round(Number(raw) * 100) : 0;
    };
    const expense = Math.abs(number(out)), income = Math.abs(number(inc));
    const dir = get(sign);
    const amount = expense || -income || (/收入|入账|贷|转入/.test(dir) ? -Math.abs(number(value))
      : /支出|借|转出/.test(dir) ? Math.abs(number(value)) : -number(value));
    const date = dateOf(get(day));
    if ((expense && income) || !amount || !date || (get(currency) && !/^(人民币|CNY|RMB|156)$/i.test(get(currency)))) { skipped++; continue; }
    const time = (get(day) + ' ' + get(clock)).match(/\d{1,2}:\d\d(:\d\d)?/)?.[0] ?? '';
    const summary = [...new Set([get(title),get(merchant)].filter(Boolean))].join(' ')
      .replace(/(?:\d[ -]?){12,}/g, s => '尾号' + s.replace(/\D/g, '').slice(-4)).replace(/[\p{Cc}\\"]/gu,' ');
    const description = summary && (summary.slice(0, time ? 79 - time.length : 80) + ' ' + time).trim();
    drafts.push({ date, amount, description });
  }
  if (!drafts.length) throw new Error('未找到可导入的人民币流水，请检查日期、金额和币种');
  return { drafts, skipped };
}
