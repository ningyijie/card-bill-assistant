export function channelText(description: string) {
  return description.normalize('NFKC').trim().replace(/^(?:(?:退款|退货|冲正|撤销|快捷支付|网上支付|网络支付)[\s:—-]*)+/, '');
}

export function paymentChannel(description: string) {
  const text = channelText(description);
  if (/^(财付通|微信支付|微信(?:[-— (]|$))/.test(text)) return 'wechat';
  if (/^支付宝/.test(text)) return 'alipay';
  if (/^(银联)?云闪付/.test(text)) return 'unionpay';
  return null;
}
