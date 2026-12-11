const bankNames = new Map<string, string[]>([
  ['华夏银行', ['华夏']],
  ['兴业银行', ['兴业']],
  ['工商银行', ['工行', '工银', '工商']],
  ['农业银行', ['农行', '农业']],
  ['建设银行', ['建行', '建设']],
  ['中信银行', ['中信']],
  ['广发银行', ['广发']],
  ['招商银行', ['招行', '招商']],
  ['浙商银行', ['浙商']],
  ['中国银行', ['中行']],
  ['邮政储蓄银行', ['邮储银行', '邮储']],
  ['民生银行', ['民生']],
]);

export function normalizedCardText(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s®]/gu, '');
}

export function cardIssuerKey(value: string) {
  const name = normalizedCardText(value);
  const localName = name.replace(/^中国(?=.+银行$)/u, '');
  for (const [issuer, aliases] of bankNames) {
    if (name === issuer || localName === issuer || aliases.includes(name)) return issuer;
  }
  return localName;
}

export function cardProductNameKey(issuer: string, value: string) {
  const name = normalizedCardText(value);
  const bank = cardIssuerKey(issuer);
  const prefixes = [bank, ...(bankNames.get(bank) ?? [])];
  if (bank && !bank.startsWith('中国')) prefixes.push(`中国${bank}`);
  const prefix = prefixes.sort((left, right) => right.length - left.length).find((item) => item && name.startsWith(item));
  const withoutBank = prefix ? name.slice(prefix.length).replace(/^信用卡中心/u, '') : name;
  const withoutLabel = withoutBank.replace(/(?:信用卡中心|(?:卡)?产品介绍|详情)$/u, '').replace(/信用卡/gu, '')
    .replace(/(白金|铂金|钛金|金|钻石|无限|普)卡/gu, '$1');
  // 保留「悦卡」这样的短卡名，也保留会区分产品的白金、银联版、精粹版等字样。
  return withoutLabel.length > 2 ? withoutLabel.replace(/卡$/u, '') : withoutLabel;
}
