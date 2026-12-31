export function balanceHint(text:string) {
  const normalized=text.normalize('NFKC').replace(/[ \t]/g,'');
  if (/信用卡|贷记卡|全部账户|美元|港币|外币/.test(normalized)) return;
  const amounts=[...normalized.matchAll(/^(?:可用余额|账户余额|活期余额|人民币余额|余额)(?:\(元\))?[:：]?\n?¥?((?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})\.\d{2})元?\r?$/gm)];
  if (amounts.length===1) return Math.round(Number(amounts[0][1].replace(/,/g,''))*100);
}
