export type TransactionRewardKind = 'cashback' | 'card_credit';
const titledCardCredit = /^(\d{1,2}月[-–—]?\d+(?:\.\d{1,2})?元刷卡)(?:金(?:入账|抵扣)?|\.{2,})$/;

function rewardText(description: string) {
  return description.replace(/^\s*[\u2460-\u24ff]\s*/u, '').normalize('NFKC').replace(/\s/g, '').replace(/⋯+/gu, '...');
}

export function transactionReward(description: string, amount: number) {
  const text = rewardText(description);
  if (!amount || /年费|还款|利息|手续费|溢缴款/.test(text)) return null;
  if (amount > 0 && !/冲正|撤销|追回|收回/.test(text)) return null;

  let kind: TransactionRewardKind;
  if (/刷卡金|立减金|账单抵扣金/.test(text) || titledCardCredit.test(text)) kind = 'card_credit';
  else if (/返现|现金返还/.test(text)) kind = 'cashback';
  else return null;

  return { kind, cents: -Math.round(amount * 100) };
}

/** 同一权益在 App 收支列表会被截断，账单明细显示全称。 */
export function rewardOverlapDescription(description: string) {
  const text = rewardText(description);
  const titled = text.match(titledCardCredit);
  if (titled) return `${titled[1].replace(/[–—]/g, '-')}金`;
  if (/^天天返现[,，:：]?消费(?:返现|奖励|\.+)$/u.test(text)) return '天天返现消费';
  return text;
}
