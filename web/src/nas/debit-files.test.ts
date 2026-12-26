// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { parseDebitFile } from './debit-files';

it('读取收支符号、带引号千分位、日期、摘要，屏蔽长卡号并跳过非人民币', () => {
  const file = '日期,摘要,金额,币种\r\n2026-01-01 09:12,超市,"-1,112.13",CNY\r\n2026年1月2日,转入6211111111115678,50.00,人民币\n20260101,商场,-100,USD';
  expect(parseDebitFile(strToU8(file), false)).toEqual({ drafts:[
    {date:'2026-01-01', amount:111213, description:'超市 09:12'},
    {date:'2026-01-02', amount:-5000, description:'转入尾号5678'},
  ], skipped:1 });
});
it('表格金额绝对值按借贷方向处理，拒绝把账户余额当支出', () => {
  expect(parseDebitFile(strToU8('交易日期,摘要,收/支,交易金额\n20260123,还款,支出,100'),false).drafts[0].amount).toBe(10000);
  expect(() => parseDebitFile(strToU8('交易日期,摘要,账户余额\n20260123,还款,100'),false)).toThrow();
});
it('XLSX 支持收支分列、数字日期和共享文本', () => {
  const sheet = '<worksheet><sheetData><row><c><v>日期</v></c><c><v>摘要</v></c><c><v>支出</v></c><c><v>收入</v></c></row>' +
    '<row><c><v>45658</v></c><c t="s"><v>0</v></c><c r="D2"><v>20</v></c></row></sheetData></worksheet>';
  const file = zipSync({ 'xl/worksheets/sheet1.xml':strToU8(sheet), 'xl/sharedStrings.xml':strToU8('<sst><si><t>转入</t></si></sst>') });
  expect(parseDebitFile(file,true).drafts).toEqual([{date:'2025-01-01',amount:-2000,description:'转入'}]);
});
