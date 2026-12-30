import { expect, it, vi } from 'vitest';
import { orderKey, parseReturnScreenshot } from '../src/modules/returns/screenshot';
import { paymentCard, type PaymentSaving } from '../src/modules/offers/payment-savings';
import { summarizeMonthlyBenefitSavings } from '../src/modules/offers/monthly-benefit-savings';
import type { Prisma } from '../src/generated/prisma/client';

vi.mock('../src/lib/prisma', () => ({ prisma: {} }));

const detail = `账单详情
示例商户>
-10,784.77
交易成功
订单金额 10788.00
测试银行立减 -3.23
金
支付时间 2026-12-2517:26:08
付款方式 测试银信卡(1234)>
支付奖励 立即领取20积分
推荐服务
领银行立减金 -9.00`;
it('支付详情核验三项金额，忽略推荐和积分，不把红包当作到账', () => {
  const page = parseReturnScreenshot(detail, 'plans');
  expect(page.transactions).toEqual([{ date: '2026-12-25', description: '示例商户', amount: 10784.77,
    gross: 10788, discountLabel: '测试银行立减金', tail: '1234' }]);
  expect(parseReturnScreenshot(detail, 'receipts').transactions).toEqual([]);
  const annotated = parseReturnScreenshot(detail + '\n商品说明 membership-2026122500123456P0', 'plans', [], undefined, true);
  expect(annotated.transactions[0].orderKey).toBe(orderKey('2026122500123456PO'));
  expect(parseReturnScreenshot(detail.replace('交易成功', '交易成功\n已退款'), 'plans').transactions).toEqual([]);
  const combined = detail.replace('测试银行立减 -3.23\n金', '支付红包 -¥2.00\n银行立减金 -1.23');
  expect(parseReturnScreenshot(combined, 'plans').transactions[0]).toMatchObject({ gross: 10788, discountLabel: '支付红包、银行立减金' });
});
it('差一分仍需人工核对，不能用应回差额臆测红包', () => {
  const [p] = parseReturnScreenshot(detail.replace('3.23', '3.22'), 'plans').transactions;
  expect(p.review).toContain('核平');
  expect(p.gross).toBeUndefined();
});

it('支付详情兼容银行立减漏字、金额右箭头和跨行金字，仍按分核平', () => {
  const withArrow = detail.replace('立减 -3.23', '减 -3.23 >');
  const page = parseReturnScreenshot(withArrow, 'plans', ['测试银行', '测试银行']);
  expect(page.fields.bankName).toBe('测试银行');
  expect(page.transactions).toEqual([{ date: '2026-12-25', description: '示例商户', amount: 10784.77,
    gross: 10788, discountLabel: '测试银行立减金', tail: '1234' }]);
  for (const text of [withArrow.replace('3.23', '3.24'), withArrow.replace('银行减', '银行其他')]) {
    const [row] = parseReturnScreenshot(text, 'plans').transactions;
    expect(row.review).toContain('核平');
    expect(row.gross).toBeUndefined();
  }
});

it('无优惠的支付详情沿用商户名称和订单指纹，不把商品说明或推荐服务当成消费', () => {
  const plain = detail.replace('订单金额 10788.00\n测试银行立减 -3.23\n金\n', '')
    .replace('支付奖励', '商品说明 membership-2026122500123456PO\n支付奖励');
  const page = parseReturnScreenshot(plain, 'plans', [], undefined, true);
  expect(page.transactions).toEqual([{ date: '2026-12-25', description: '示例商户', amount: 10784.77,
    tail: '1234', orderKey: orderKey('2026122500123456PO') }]);
  expect(parseReturnScreenshot(plain, 'receipts').transactions).toEqual([]);
  expect(parseReturnScreenshot(plain + '\n已退款', 'plans').transactions).toEqual([]);
  expect(parseReturnScreenshot(plain + '\n' + plain, 'plans').transactions).toEqual([]);
  const [partial] = parseReturnScreenshot(detail.replace('订单金额 10788.00\n', ''), 'plans').transactions;
  expect(partial.review).toContain('核平');
  expect(partial.gross).toBeUndefined();
});
const card = { id: 1, bankName: '测试银行', displayLast4: '1234', nickname: null };
const p: PaymentSaving = { id: 10, card, label: '银行立减金', date: '2026-12-25', description: '示例商户', cents: 323 };
const bill = { date: p.date, amount: 3.23, currency: 'CNY', description: p.label, cardId: 1, key: 'credit', cardKey: '[1,"CNY"]', kind: 'card_credit' as const };
it('同尾号多卡不猜测归属，银行卡别名修改仍能归属', () => {
  const cards = [card, { ...card, id: 2, bankName: '其他银行' }];
  expect(paymentCard('尾号1234', cards)).toBeUndefined();
  expect(paymentCard('测试银行（1234） · 旧名', cards)).toBe(card);
});
it('同日同额红包按笔与账单抵扣，不重复计入，保留第二笔', () => {
  const summary = summarizeMonthlyBenefitSavings('2026-12', [card], [], [], [bill], [p, { ...p, id: 11 }]);
  expect(summary.cardSavings[0].payments?.map(r => r.status)).toEqual(['covered', 'counted']);
  expect(summary.cardSavings[0].discount).toBe(3.23);
});
it('仅按消费月计入，手动已记录不重复，疑似重复待核对，可手动确认或排除', () => {
  const manual = { offerId: 1, cardId: 1, card, offer: { title: p.label }, amount: 3.23 as unknown as Prisma.Decimal, billRewardKeys: [] };
  expect(summarizeMonthlyBenefitSavings('2026-12', [card], [], [manual], [], [p]).total).toBe(3.23);
  expect(summarizeMonthlyBenefitSavings('2027-01', [card], [], [], [], [p]).total).toBe(0);
  const other = { ...bill, description: '刷卡金' };
  const auto = summarizeMonthlyBenefitSavings('2026-12', [card], [], [], [other], [p]);
  expect(auto.cardSavings[0].pending).toBe(3.23);
  expect(summarizeMonthlyBenefitSavings('2026-12', [card], [], [], [other], [{ ...p, saving: 'include' }]).total).toBe(3.23);
  expect(summarizeMonthlyBenefitSavings('2026-12', [card], [], [], [], [{ ...p, saving: 'exclude' }]).total).toBe(0);
});
