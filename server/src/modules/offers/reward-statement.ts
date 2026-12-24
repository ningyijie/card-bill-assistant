import { isValidYmd, ymd } from '../../lib/dates';
import { prisma } from '../../lib/prisma';
import { flattenHtml } from '../../parsers/_util';
import { findCardProduct } from './card-product-sources';
import { readCardProfile } from './rules';

// 限明确的人民币固定额度。相邻金额可能是可用额度、最低还款等，禁止跨标签猜测。
export function statementConditions(parts: (string | null)[], date: string) {
  const limits = new Set<number>();
  const dates = new Set<string>();
  for (const part of parts) {
    if (!part) continue;
    const text = part.normalize('NFKC').replace(/&nbsp;|&#160;/gi, ' ').replace(/&yen;|&#165;/gi, '¥')
      .replace(/\s+/g, space => space.includes('\n') ? '\n' : ' ');
    for (const match of text.matchAll(/(?:^|[\s|;，,])(?:人民币|信用卡|本卡)?\s*(?:固定(?:信用|授信)?额度|永久信用额度)\s*(?:\((?:人民币|元|人民币元|CNY)\))?\s*[:=]?\s*(?:人民币|CNY|RMB|¥)?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?=[ ]*(?:人民币元|元|CNY|RMB)?[ ]*(?:$|\n|[|;。]|[\u4e00-\u9fa5]{2,8}额度))/gim)) {
      const prefix = text.slice(Math.max(0, match.index - 12), match.index);
      if (/(?:外币|美元|美金|欧元|港币|港元|日元|英镑|澳元|USD|EUR|HKD|JPY|GBP|AUD|[$€£])[:|(]?\s*$/i.test(prefix)) continue;
      const amount = Number(match[1].replaceAll(',', '') + '.' + (match[2] ?? '0'));
      if (amount > 0 && amount <= 100_000_000) limits.add(amount);
    }
    for (const match of text.matchAll(/(?:^|[\s|;,])(?:首次|信用卡|本卡)?核卡(?:日期|时间|日)\s*[:=]?\s*(\d{4})[-年/.](\d{1,2})[-月/.](\d{1,2})(?!\d)/g)) {
      const value = match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0');
      if (isValidYmd(value) && value <= date) dates.add(value);
    }
  }
  return {
    limit: limits.size === 1 ? [...limits][0] : undefined,
    approved: dates.size === 1 ? [...dates][0] : undefined,
    conflict: limits.size > 1 || dates.size > 1,
  };
}

// 仅在打开核对页时调用。通过本卡的正式账单定位原邮件，不存储正文，不根据首笔交易推断新户身份。
export async function rewardStatement(cardId: number) {
  const card = await prisma.card.findFirst({
    where: { id: cardId, hidden: false, status: 'active' },
    select: { bankName: true, nickname: true, rewardProfile: true },
  });
  if (!card || findCardProduct(card.bankName, readCardProfile(card.rewardProfile).product || card.nickname)?.id !== 'citic-yue')
    return { status: 'none' };
  const bill = await prisma.bill.findFirst({
    where: { cardId, currency: 'CNY', source: 'email', mailLog: { status: 'matched' } },
    orderBy: { statementDate: 'desc' },
    select: {
      statementDate: true, cards: { select: { cardId: true } },
      mailLog: { select: { accountId: true, uid: true, subject: true, mailDate: true, bills: { select: { cardId: true } } } },
    },
  });
  const log = bill?.mailLog;
  if (!bill || !log) return { status: 'none' };
  if ([...bill.cards, ...log.bills].some(c => c.cardId !== cardId)) return { status: 'multi' };
  try {
    const { fetchMailBody } = await import('../email/email.service');
    const mail = await fetchMailBody(log.accountId, log.uid);
    if (mail.subject.slice(0, 512) !== log.subject || new Date(mail.date).getTime() !== log.mailDate.getTime())
      return { status: 'unavailable' };
    const date = ymd(bill.statementDate);
    const hints = statementConditions([mail.text, mail.html && flattenHtml(mail.html), mail.pdfText, mail.attachText], date);
    return { status: 'read', date, ...hints };
  } catch {
    return { status: 'unavailable' };
  }
}
