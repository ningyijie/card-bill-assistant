import { expect, it } from 'vitest';
import { screenshotDiscount } from '../src/modules/offers/screenshot-discount';

it('满减金额允许 OCR 异体字及省略元，多档、积分和折扣不误当单个满减', () => {
  expect(screenshotDiscount('超市满100減20\n微信支付')).toEqual({ threshold: 100, discount: { type: 'fixed', amount: 20 } });
  expect(screenshotDiscount('滿 200 元\n隨機立減最高 88 元')).toEqual({ threshold: 200, discount: { type: 'random', max: 88 } });
  expect(screenshotDiscount('满100减20元 满200减50元')).toEqual({});
  expect(screenshotDiscount('满100减20积分')).toEqual({});
  expect(screenshotDiscount('满100减20%')).toEqual({});
});
