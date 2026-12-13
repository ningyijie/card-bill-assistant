import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { MonthlyBenefits } from './MonthlyBenefits';

afterEach(() => vi.restoreAllMocks());

const card = { id: 11, bankName: '浙商银行', displayLast4: '1111', nickname: '文旅卡', profile: {} };
const rule = { channels: [], discount: { type: 'service' } };
const basic = { card, rule, cashback: null, recommend: false };
const rows = [
  { ...basic, offerId: 1, title: '县域商户立减' },
  { ...basic, offerId: 2, title: '微信支付宝返现', progress: { goal: 10, byCount: true, bank: null, estimate: 8 }, spendPriority: true },
  { ...basic, offerId: 3, title: '其他权益' },
];

function renderMonth() {
  render(<ConfigProvider theme={{ token: { motion: false } }}>
    <MonthlyBenefits today="2026-12-15" cards={[]} offers={[]} describe={() => ''} showCardOffers={() => {}} />
  </ConfigProvider>);
}

it('置顶后跨月保持，保留隐藏月份的顺序，取消与恢复默认互不干扰', async () => {
  let progressOrder = ['1:11', '5:22', '2:11'];
  const put = vi.spyOn(api, 'put').mockImplementation(async (_url, value) => {
    progressOrder = (value as { order: string[] }).order;
    return { ok: true };
  });
  vi.spyOn(api, 'get').mockImplementation(async () => ({ rows, progressOrder, savings: [], billRewardEntries: [], cardSavings: [] }));
  renderMonth();
  const progress = () => within(screen.getByRole('region', { name: '权益进度' }));
  const first = () => progress().getAllByRole('heading', { level: 4 })[0].textContent;
  const sort = () => fireEvent.click(progress().getByRole('button', { name: '自定义排序' }));
  await screen.findByText('县域商户立减');
  expect(first()).toBe('县域商户立减');
  sort();
  fireEvent.click(screen.getByRole('button', { name: /置顶 .*微信支付宝返现/ }));
  fireEvent.click(screen.getByRole('button', { name: '保存排序' }));
  await waitFor(() => expect(first()).toBe('微信支付宝返现'));
  expect(put).toHaveBeenCalledWith('/api/offers/monthly-benefits/order', { order: ['2:11', '5:22', '1:11', '3:11'] });
  fireEvent.click(progress().getByText('可关注 1'));
  expect(progress().getAllByRole('article')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: '上个月' }));
  await screen.findByText('县域商户立减');
  expect(first()).toBe('微信支付宝返现');
  sort();
  fireEvent.click(screen.getByRole('button', { name: /下移 .*微信支付宝返现/ }));
  fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
  expect(put).toHaveBeenCalledTimes(1);
  sort();
  fireEvent.click(screen.getByRole('button', { name: '恢复默认' }));
  fireEvent.click(screen.getByRole('button', { name: '保存排序' }));
  await waitFor(() => expect(first()).toBe('县域商户立减'));
  expect(progressOrder).toEqual([]);
});

it('未绑定优惠的消费目标也有进度，银行确认优先，缺少明细提示核对', async () => {
  const base = { card, name: '用卡消费', currency: 'CNY', goal: 5000, bank: null, estimate: null, remaining: null,
    startsOn: '2026-12-01', endsOn: '2026-12-31', basis: 'calendar_month', reminder: true };
  const spendGoals = [
    { ...base, ruleId: 'a', bank: 4500, estimate: 5100, remaining: 500, priority: true },
    { ...base, ruleId: 'b', name: '当期累计消费', basis: 'statement_month', startsOn: '2026-11-20', endsOn: '2026-12-19' },
    { ...base, ruleId: 'c', name: '年费目标', annualStatus: '积分已足够抵扣' },
    { ...base, ruleId: 'd', name: '刷卡有礼', estimate: 5010, remaining: 0, reminder: false },
  ];
  vi.spyOn(api, 'get').mockResolvedValue({ rows: [], spendGoals, savings: [], billRewardEntries: [], cardSavings: [] });
  renderMonth();
  const goals = within(await screen.findByRole('region', { name: '消费达标' }));
  expect(goals.getByText('1 张卡优先用')).toBeTruthy();
  expect(goals.getByText('还差 ¥500.00')).toBeTruthy();
  expect(goals.getByText(/账单月 · 目标/)).toBeTruthy();
  expect(goals.getByText('待核对')).toBeTruthy();
  expect(goals.getByText(/积分已足够抵扣/)).toBeTruthy();
  fireEvent.click(goals.getByText('查看全部 4 项'));
  expect(goals.getByText('估算已达标')).toBeTruthy();
  expect(goals.getByText('已关闭提醒')).toBeTruthy();
});

it('银行确认优先判断领取资格，消费已封顶也不能把不足十笔显示为可领', async () => {
  const progress = { byCount: true, bank: 9, estimate: 11, goal: 10, basis: 'calendar_month' };
  const spendGoals = [{ ...progress, card, name: '消费十笔返现', ruleId: 'c', remaining: 1 }];
  const row = { ...basic, offerId: 10, title: '消费返现', linkedGoalId: 'c', progress,
    cashback: { earned: 100, rate: 1, cap: 100, headroom: 0, spend: 12000 },
    reward: { kind: 'tourism', spend: 12000, spendRemaining: 0, availableOn: '2027-01-10' } };
  vi.spyOn(api, 'get').mockResolvedValue({ rows: [row], spendGoals, savings: [], billRewardEntries: [], cardSavings: [] });
  renderMonth();
  const goals = within(await screen.findByRole('region', { name: '消费达标' }));
  expect(goals.getByText('还差 1 笔')).toBeTruthy();
  expect(goals.getByText('预计已封顶')).toBeTruthy();
  expect(goals.getByText(/满 10 笔后预计可领/)).toBeTruthy();
  expect(screen.getByText('待达标 1')).toBeTruthy();
  fireEvent.click(screen.getByText('本月实省'));
  expect(screen.queryByText(/预计可领/)).toBeNull();
});

it('未确定 UP 卡等级可查看两档，不合并成长金或把估算当余额', async () => {
  const progress = { byCount: true, bank: null, estimate: 8, goal: 10, basis: 'calendar_month' };
  const up = { ...card, bankName: '华夏银行', nickname: 'UP' };
  const spendGoals = [{ ...progress, card: up, name: 'UP 成长金兑换', ruleId: 'reward-9', automatic: true, remaining: 2 }];
  const row = { ...basic, card: up, offerId: 9, title: 'UP 成长金兑换', linkedGoalId: 'reward-9', progress,
    reward: { kind: 'up', spend: 450, availableOn: '2027-01-02', tiers: [
      { tier: '金卡', rate: 0.5, earned: 2.25, cap: 100, redeemCap: 50, spendRemaining: 19550 },
      { tier: '白金卡', rate: 1, earned: 4.5, cap: 200, redeemCap: 100, spendRemaining: 19550 },
    ] } };
  vi.spyOn(api, 'get').mockResolvedValue({ rows: [row], spendGoals, savings: [], billRewardEntries: [], cardSavings: [] });
  renderMonth();
  const goals = within(await screen.findByRole('region', { name: '消费达标' }));
  expect(goals.getByText(/两档仅供对照/)).toBeTruthy();
  expect(goals.getByText('2.25')).toBeTruthy();
  expect(goals.getByText('4.50')).toBeTruthy();
  expect(goals.getByText('还差 2 笔')).toBeTruthy();
});

it('奖励剩余空间和单笔试算不当作待达标，切换实省不带入预计收益', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ rows: [], savings: [], billRewardEntries: [], cardSavings: [],
    spendGoals: [{ card, name: '积分奖励', ruleId: 'a'.repeat(24), goal: 32857, balance: 357, remaining: 357,
      estimate: 32500, stage: 'near', basis: 'calendar_month', currency: 'CNY', label: '2026-12',
      startsOn: '2026-12-01', endsOn: '2026-12-31', ceiling: { warnAt: 90, notifyFull: true } }] });
  renderMonth();
  expect(await screen.findByText('剩余 ¥357.00')).toBeTruthy();
  expect(screen.queryByText(/还差/)).toBeNull();
  fireEvent.click(screen.getByText('试算下一笔消费'));
  fireEvent.change(screen.getByLabelText('下一笔计划消费'), { target: { value: '600' } });
  expect(await screen.findByText(/¥243.00 超过参考上限/)).toBeTruthy();
  fireEvent.click(screen.getByText('本月实省'));
  expect(screen.queryByText(/357.00|243.00|32,857/)).toBeNull();
});
