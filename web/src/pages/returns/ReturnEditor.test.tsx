import { fireEvent, render, screen } from '@testing-library/react';
import { App } from 'antd';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { blank } from './ledger';
import { ReturnEditor } from './ReturnEditor';

afterEach(() => vi.restoreAllMocks());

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
