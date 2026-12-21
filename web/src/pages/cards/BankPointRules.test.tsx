import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { ChannelPoints } from '../offers/ChannelPoints';
import { BankPointRules } from './BankPointRules';

afterEach(() => vi.restoreAllMocks());

it('用卡封顶跳转对应共享规则，保存一次应用到整组', async () => {
  const cards = [1, 2].map(id => ({ id, displayLast4: '000' + id, nickname: null, bankName: '华夏银行' }));
  const row = { channel: '支付宝', limit: 20000, rate: 1, notify: true, warnAt: 90, preset: true, custom: false,
    earned: 20000, remaining: 0, stage: 'full' as const };
  const group = { bank: '华夏银行', cards, channels: [row] };
  const channels = ['微信', '支付宝'];
  vi.spyOn(api, 'get').mockResolvedValue({ groups: [group], channels });
  const put = vi.spyOn(api, 'put').mockResolvedValue({ ok: true });
  render(<MemoryRouter initialEntries={['/use']}><Routes>
    <Route path="/use" element={<ChannelPoints groups={[group]} channels={channels} current />} />
    <Route path="/cards" element={<BankPointRules />} />
  </Routes></MemoryRouter>);
  expect(screen.getByText(/同组换卡不重置/)).toBeTruthy();
  fireEvent.click(screen.getByText('查看规则'));
  expect(await screen.findByText('华夏银行 · 支付宝积分')).toBeTruthy();
  expect(screen.getByText(/2 张卡共享/)).toBeTruthy();
  expect(screen.getByText('共享上限 · 0001、0002')).toBeTruthy();
  fireEvent.change(await screen.findByLabelText('预警比例'), { target: { value: '80' } });
  expect(await screen.findByText(/16,000 分预警/)).toBeTruthy();
  fireEvent.click(screen.getByText('保存上限'));
  await waitFor(() => expect(put).toHaveBeenCalledWith('/api/offers/channel-points', {
    cardId: 1, channel: '支付宝', rule: { limit: 20000, rate: 1, notify: true, warnAt: 80 },
  }));
});
