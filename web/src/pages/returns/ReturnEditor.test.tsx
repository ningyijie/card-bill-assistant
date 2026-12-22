import { fireEvent, render, screen } from '@testing-library/react';
import { App } from 'antd';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { blank } from './ledger';
import { ReturnEditor } from './ReturnEditor';

afterEach(() => vi.restoreAllMocks());

it('被遮挡的末单单价需要主动确认，未确认不计合计或保存，核对后应回金额随实付更新', async () => {
  const date = '2026-01-01';
  vi.spyOn(api, 'uploadForm').mockResolvedValue({ id: 'orders' });
  const save = vi.spyOn(api, 'post').mockResolvedValue({});
  vi.spyOn(api, 'get').mockResolvedValue({ status: 'ready', pages: [{ index: 1, fields: {}, transactions: [
    { date, description: '商品甲', amount: 30 },
    { date, description: '商品乙', amount: 0, unitPrice: 11880 },
  ] }] });
  render(<App><ReturnEditor editor={{ kind: 'plans', draft: blank(date) }}
    data={{ today: date, plans: [], receipts: [] }} cards={[]} destinations={[]}
    close={vi.fn()} saved={vi.fn()} /></App>);
  fireEvent.change(document.querySelector<HTMLInputElement>('input[type=file]')!, {
    target: { files: [new File(['test'], 'orders.jpg', { type: 'image/jpeg' })] },
  });
  expect(await screen.findByText('核对第 2 笔实付')).toBeTruthy();
  expect(screen.getByText('消费合计 ¥30.00')).toBeTruthy();
  expect(screen.queryByText('确认保存 2 笔')).toBeNull();
  fireEvent.click(screen.getByText('核对后填入 ¥11,880.00'));
  expect(screen.getByText('消费合计 ¥11,910.00')).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('确认保存 2 笔'));
  expect(save).toHaveBeenCalledWith('/api/returns/plans', [
    expect.objectContaining({ amount: 3000 }), expect.objectContaining({ amount: 1188000, expected: 1188000 }),
  ]);
});

it('消费截图识别为空时在底部提示，重新上传后展示笔数和实付合计，确认前不写入', async () => {
  const date = '2026-01-01';
  const upload = vi.spyOn(api, 'uploadForm').mockResolvedValue({ id: 'test' });
  const save = vi.spyOn(api, 'post').mockResolvedValue({});
  const page = { index: 1, fields: {}, transactions: [] };
  vi.spyOn(api, 'get')
    .mockResolvedValueOnce({ status: 'ready', pages: [{ ...page, warning: '请保留实付款' }] })
    .mockResolvedValueOnce({ status: 'ready', pages: [{ ...page, transactions:
      [15, 21, 7].map(amount => ({ amount, date, description: '测试订单' })) }] });
  render(<App><ReturnEditor editor={{ kind: 'plans', draft: blank(date) }}
    data={{ today: date, plans: [], receipts: [] }} cards={[]} destinations={[]}
    close={vi.fn()} saved={vi.fn()} /></App>);
  const picker = document.querySelector<HTMLInputElement>('input[type=file]')!;
  const select = () => fireEvent.change(picker, { target: { files: [new File(['test'], 'a.jpg', { type: 'image/jpeg' })] } });
  select();
  expect((await screen.findByText(/本次未识别到消费.*请保留实付款/)).closest('.ant-modal-footer')).toBeTruthy();
  expect(screen.queryByText('确认保存 1 笔')).toBeNull();
  expect(upload.mock.calls[0][0]).toBe('/api/bill-images?purpose=plans');
  select();
  expect(await screen.findByText('确认保存 3 笔')).toBeTruthy();
  expect(screen.getByText('消费合计 ¥43.00')).toBeTruthy();
  expect(screen.queryByText(/本次未识别到消费/)).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it('批量上传储蓄卡截图，重叠和无关流水不提交，确认前不写入', async () => {
  const date = '2026-01-10';
  const account = '招行1234';
  const plan = { ...blank('2026-01-01', account), id: 2, amount: 25000, expected: 25000, due: date, description: '消费乙' };
  const save = vi.spyOn(api, 'post').mockResolvedValue({});
  vi.spyOn(api, 'uploadForm').mockResolvedValue({ id: 'bank' });
  const pay = { date, amount: 250, description: '测试转入' };
  vi.spyOn(api, 'get').mockResolvedValue({ status: 'ready', pages: [
    { index: 1, fields: { tail: '1234' }, transactions: [pay] },
    { index: 2, fields: { tail: '1234' }, transactions: [pay, { ...pay, amount: 15, description: '无关记录' }] },
  ] });
  render(<App><ReturnEditor editor={{ kind: 'receipts', draft: blank(date) }}
    data={{ today: date, plans: [plan], receipts: [] }} cards={[]} destinations={[account]}
    close={vi.fn()} saved={vi.fn()} /></App>);
  fireEvent.click(screen.getByText('匹配储蓄卡流水'));
  fireEvent.change(document.querySelector<HTMLInputElement>('input[type=file]')!, {
    target: { files: ['a', 'b'].map(s => new File([s], s + '.jpg', { type: 'image/jpeg' })) },
  });
  expect(await screen.findByText(/跳过重复 1 笔，未匹配 1 笔/)).toBeTruthy();
  expect(screen.queryByText('无关记录')).toBeNull();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('核对全部入账'));
  const dates = document.querySelectorAll<HTMLInputElement>('input[type=date]');
  expect(dates).toHaveLength(3);
  fireEvent.change(dates[2], { target: { value: '2026-01-09' } });
  fireEvent.click(screen.getByText('返回匹配结果'));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('清空选择'));
  expect(screen.getByText('确认匹配 0 笔').closest('button')?.disabled).toBe(true);
  fireEvent.click(screen.getByText('仅选推荐'));
  fireEvent.click(screen.getByText('确认匹配 1 笔'));
  expect(save).toHaveBeenCalledWith('/api/returns/receipts', [
    { ...pay, destination: account, amount: 25000, planIds: [2], matchDays: 7 },
  ]);
});
