// 保留原始 OCR 文本供核对，仅将规则关键词归一化。多档活动不自动拼接门槛和优惠。
export function screenshotDiscount(source: string) {
  const text = source.normalize('NFKC').replace(/[ \t]+/g, '')
    .replaceAll('滿', '满').replaceAll('減', '减').replaceAll('隨機', '随机');
  const matches = [...text.matchAll(/满(\d+(?:\.\d{1,2})?)元?\s*(随机)?(?:立)?减(最高)?(\d+(?:\.\d{1,2})?)(?:元|(?=$|[\s，。,:;！!]))/g)];
  if (matches.length !== 1) return {};
  const [, threshold, random, ceiling, amount] = matches[0];
  if (Boolean(random) !== Boolean(ceiling)) return {};
  return {
    threshold: Number(threshold),
    discount: random ? { type: 'random', max: Number(amount) } : { type: 'fixed', amount: Number(amount) },
  };
}
