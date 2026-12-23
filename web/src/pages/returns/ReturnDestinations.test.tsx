import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { ReturnDestinations } from './ReturnDestinations';

afterEach(() => vi.restoreAllMocks());

function setup(saved: string[], history: string[] = []) {
  const close = vi.fn();
  const refresh = vi.fn().mockResolvedValue(true);
  const put = vi.spyOn(api, 'put').mockResolvedValue({});
  render(<ReturnDestinations saved={saved} history={history} close={close} refresh={refresh} />);
  const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const save = () => fireEvent.click(screen.getByText('保存收款卡'));
  return { close, refresh, put, enter, save };
}

it('合并历史、手填、改名和移除，确认时只更新常用收款卡', async () => {
  const saved = ['旧名', '旧卡'];
  const { enter, put, save, close, refresh } = setup(saved, ['旧 名', '工行 1234', '工行１２３４']);
  expect(screen.getAllByLabelText(/^加入 /)).toHaveLength(1);
  fireEvent.click(screen.getByLabelText('加入 工行 1234'));
  enter('第 1 张收款卡简称', '新名');
  fireEvent.click(screen.getByLabelText('移除第 2 张收款卡'));
  enter('新增收款卡', ' 招行 5678 ');
  fireEvent.click(screen.getByLabelText('添加'));
  expect(put).not.toHaveBeenCalled();
  save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(put).toHaveBeenCalledWith('/api/returns/destinations', {
    previous: ['旧名', '旧卡'], destinations: ['新名', '工行 1234', '招行 5678'],
  });
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('不提交重复简称、完整卡号和空白卡', () => {
  const { enter, put, save } = setup(['卡 A']);
  enter('新增收款卡', '卡ａ');
  save();
  expect(screen.getByText(/简称重复/)).toBeTruthy();
  enter('新增收款卡', '１２３４ ５６７８-９０１２ ３４５６');
  save();
  expect(screen.getByText(/不要填写完整卡号/)).toBeTruthy();
  enter('新增收款卡', '');
  enter('第 1 张收款卡简称', '  ');
  save();
  expect(screen.getByText(/补全简称/)).toBeTruthy();
  expect(put).not.toHaveBeenCalled();
});

it('常用卡满 50 张时不允许继续添加', () => {
  const { enter, put, save } = setup(Array.from({ length: 50 }, (_, i) => '示例卡 ' + i));
  enter('新增收款卡', '新卡');
  save();
  expect(screen.getByText(/最多保存 50 张/)).toBeTruthy();
  expect(put).not.toHaveBeenCalled();
});

it('已保存但刷新失败时只重试读取，直接保存也包含新增框的内容', async () => {
  const { enter, put, save, close, refresh } = setup([]);
  refresh.mockResolvedValueOnce(false);
  enter('新增收款卡', '卡 B');
  save();
  const retry = await screen.findByText('刷新列表');
  expect(close).not.toHaveBeenCalled();
  expect(put).toHaveBeenCalledWith('/api/returns/destinations', { previous: [], destinations: ['卡 B'] });
  fireEvent.click(retry);
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(put).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(2);
});
