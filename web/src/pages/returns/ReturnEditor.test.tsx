import { fireEvent, render, screen, within } from '@testing-library/react';
import { App } from 'antd';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { blank } from './ledger';
import { ReturnEditor } from './ReturnEditor';

afterEach(() => vi.restoreAllMocks());

it('本批设置覆盖标题规则，追加图沿用本批，单图可改回跟随，清空卡不再带入筛选卡', async () => {
  const date = '2026-12-20';
  const id = '11111111-1111-1111-1111-111111111111';
  const capture = (n: number) => ({ status: 'ready', pages: [{ index: 1, fields: {}, transactions: [
    { date, description: '订单' + n, amount: 8 }, { date, description: '商品' + n, amount: 9 },
  ] }] });
  vi.spyOn(api, 'uploadForm').mockResolvedValueOnce({ id: 'img' }).mockResolvedValueOnce({ id });
  vi.spyOn(api, 'get').mockResolvedValueOnce(capture(1)).mockResolvedValueOnce(capture(2));
  const save = vi.spyOn(api, 'post').mockResolvedValue({});
  render(<App><ReturnEditor editor={{ kind: 'plans', draft: blank(date, '筛选卡') }}
    data={{ today: date, plans: [], receipts: [], rules: [{ id: 1, keyword: '订单', days: 14, destination: '规则卡', billFrom: null }] }}
    cards={[]} destinations={['常用卡']} close={vi.fn()} saved={vi.fn()} /></App>);
  const upload = () => fireEvent.change(document.querySelector<HTMLInputElement>('input[type=file]')!, {
    target: { files: [new File(['img'], 'orders.jpg', { type: 'image/jpeg' })] },
  });
  const set = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
  const card = screen.getByRole('combobox', { name: /本批收款卡/ });
  expect(card).toHaveProperty('value', '筛选卡');
  set(card, '常用卡');
  upload();
  expect(await screen.findAllByText('2026-12-30 · 常用卡')).toHaveLength(2);
  fireEvent.click(screen.getByText('恢复默认'));
  expect(screen.getByText('2027-01-03 · 筛选卡')).toBeTruthy();
  set(card, '');
  fireEvent.click(screen.getByText('单独设置此图'));
  const group = within(screen.getByRole('region', { name: '第 1 张回款设置' }));
  set(group.getByRole('combobox'), '单图卡');
  upload();
  expect(await screen.findAllByText('2026-12-30 · 未指定收款卡')).toHaveLength(2);
  fireEvent.click(screen.getByText('指定日期'));
  expect(screen.getByRole('button', { name: /^保\s*存$/ })).toHaveProperty('disabled', true);
  set(screen.getByLabelText('本批回款日'), '2027-01-05');
  expect(screen.getAllByText('2027-01-05 · 单图卡')).toHaveLength(2);
  fireEvent.click(group.getByText('跟随本批'));
  expect(screen.getAllByText('2027-01-05 · 未指定收款卡')).toHaveLength(4);
  fireEvent.click(screen.getByText('确认保存 4 笔'));
  const payload = save.mock.calls[0][1] as object[];
  expect(payload).toHaveLength(4);
  for (const row of payload) expect(row).toMatchObject({ destination: '', due: '2027-01-05' });
  expect(payload[3]).toMatchObject({ captureRef: { id, page: 1, row: 2 } });
});

it('按截图设置回款日与收款卡，追加上传不串图，单笔例外仍保留，保存只提交业务数据', async () => {
  const date = '2026-12-20';
  const capture = (a: string, b: string) => ({ status: 'ready', pages: [{ index: 1, fields: {}, transactions: [
    { date, description: a, amount: 8 }, { date, description: b, amount: 9 },
  ] }] });
  vi.spyOn(api, 'uploadForm').mockResolvedValue({ id: 'img' });
  vi.spyOn(api, 'get').mockResolvedValueOnce(capture('消费甲', '消费乙')).mockResolvedValueOnce(capture('消费丙', '消费丁'));
  const save = vi.spyOn(api, 'post').mockResolvedValue({});
  render(<App><ReturnEditor editor={{ kind: 'plans', draft: blank(date) }}
    data={{ today: date, plans: [], receipts: [], rules: [{ id: 1, keyword: '消费乙', days: 14, destination: '规则卡', billFrom: null }] }}
    cards={[]} destinations={['常用卡']} close={vi.fn()} saved={vi.fn()} /></App>);
  const upload = () => fireEvent.change(document.querySelector<HTMLInputElement>('input[type=file]')!, {
    target: { files: [new File(['img'], 'orders.jpg', { type: 'image/jpeg' })] },
  });
  const set = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
  upload();
  const first = within(await screen.findByRole('region', { name: '第 1 张回款设置' }));
  expect(screen.getByText('2027-01-03 · 规则卡')).toBeTruthy();
  set(first.getByLabelText('预计回款日'), '2027-01-01');
  set(first.getByRole('combobox'), '常用卡');
  expect(screen.getAllByText('2027-01-01 · 常用卡')).toHaveLength(2);
  fireEvent.click(screen.getAllByText('单独调整')[1]);
  set(within(screen.getByDisplayValue('消费乙').closest('.return-draft')! as HTMLElement)
    .getByRole('combobox', { name: /收款卡/ }), '例外卡');
  set(first.getByRole('combobox'), '新卡');
  upload();
  const second = within(await screen.findByRole('region', { name: '第 2 张回款设置' }));
  expect(second.getByRole('combobox')).toHaveProperty('value', '');
  set(second.getByRole('combobox'), '卡二');
  set(second.getByLabelText('预计回款日'), '2027-01-04');
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('确认保存 4 笔'));
  expect(save).toHaveBeenCalledWith('/api/returns/plans', ['新卡', '例外卡', '卡二', '卡二'].map((destination, i) =>
    expect.objectContaining({ destination, due: i < 2 ? '2027-01-01' : '2027-01-04' })));
  for (const item of save.mock.calls[0][1] as object[]) expect(item).not.toHaveProperty('shared');
});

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

it('五笔预售订单的末笔预填后，核对前不计入合计，核对后应回与实付一致', async () => {
  const date = '2025-02-16';
  const transactions = [2970, 5940, 6930, 5940, 9900].map((amount, i) => ({
    amount, date, position: i + 1, description: '消费订单' + (i + 1),
    review: i === 4 ? '实付小数位被遮挡，请核对' : undefined,
  }));
  vi.spyOn(api, 'uploadForm').mockResolvedValue({ id: 'orders' });
  vi.spyOn(api, 'get').mockResolvedValue({ status: 'ready', pages: [{ index: 1, fields: {}, transactions }] });
  const save = vi.spyOn(api, 'post').mockResolvedValue({});
  render(<App><ReturnEditor editor={{ kind: 'plans', draft: blank(date) }}
    data={{ today: date, plans: [], receipts: [] }} cards={[]} destinations={[]}
    close={vi.fn()} saved={vi.fn()} /></App>);
  fireEvent.change(document.querySelector<HTMLInputElement>('input[type=file]')!, {
    target: { files: [new File(['test'], 'orders.jpg', { type: 'image/jpeg' })] },
  });
  expect(await screen.findByText('消费合计 ¥21,780.00')).toBeTruthy();
  expect(screen.getByText('先保存 4 笔')).toBeTruthy();
  expect(screen.getAllByDisplayValue('9900.00')).toHaveLength(2);
  fireEvent.click(screen.getByText('已核对支付状态、实付金额和消费日期'));
  expect(screen.getByText('消费合计 ¥31,680.00')).toBeTruthy();
  expect(screen.getByText('确认保存 5 笔')).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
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

it('待核对金额不计合计，先保存完整消费后保留待核对单及原图位置，提交仅含业务字段和批次引用', async () => {
  const date = '2026-12-22';
  const id = '22222222-2222-4222-8222-222222222222';
  const key = 'a'.repeat(64);
  const done = vi.fn();
  const refresh = vi.fn().mockResolvedValue(true);
  vi.spyOn(api, 'uploadForm').mockResolvedValue({ id });
  const save = vi.spyOn(api, 'post').mockResolvedValue({});
  vi.spyOn(api, 'get').mockResolvedValue({ status: 'ready', pages: [{ index: 1, fields: {}, transactions: [
    { date, description: '订单甲', amount: 9900, orderKey: key },
    { date, description: '订单乙', amount: 4951, position: 4, region: { top: .3, bottom: .4 }, review: '请确认支付状态' },
  ] }] });
  render(<App><ReturnEditor editor={{ kind: 'plans', draft: blank(date) }}
    data={{ today: date, plans: [], receipts: [] }} cards={[]} destinations={[]}
    close={vi.fn()} saved={done} refresh={refresh} /></App>);
  fireEvent.change(document.querySelector<HTMLInputElement>('input[type=file]')!, {
    target: { files: [new File(['test'], 'orders.jpg', { type: 'image/jpeg' })] },
  });
  expect(await screen.findByText('消费合计 ¥9,900.00')).toBeTruthy();
  expect(screen.getAllByText('查看原图')).toHaveLength(2);
  fireEvent.click(screen.getByText('先保存 1 笔'));
  expect(await screen.findByText('可保存 0 笔')).toBeTruthy();
  expect(done).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByDisplayValue('订单甲')).toBeNull();
  expect(screen.getByText('第 1 张 · 第 4 笔')).toBeTruthy();
  expect(save).toHaveBeenCalledWith('/api/returns/plans', [
    { amount: 990000, expected: 990000, description: '订单甲', orderKey: key, date, source: '', destination: '',
      notify: true, due: '2027-01-01', captureRef: { id, page: 1, row: 1 } },
  ]);
  expect(screen.queryByText('确认保存 1 笔')).toBeNull();
  const checkbox = screen.getByText('已核对支付状态、实付金额和消费日期');
  fireEvent.click(checkbox);
  expect(screen.getByText('确认保存 1 笔')).toBeTruthy();
  fireEvent.change(screen.getByDisplayValue('订单乙'), { target: { value: '更正摘要' } });
  expect(screen.queryByText('确认保存 1 笔')).toBeNull();
  fireEvent.click(checkbox);
  fireEvent.click(screen.getByText('确认保存 1 笔'));
  expect(save).toHaveBeenLastCalledWith('/api/returns/plans', [
    { amount: 495100, expected: 495100, description: '更正摘要', date, source: '', destination: '', notify: true,
      due: '2027-01-01', captureRef: { id, page: 1, row: 2 } },
  ]);
});

it('未指定卡的合并到账展示实际到账卡，仅在确认后提交各笔余额及原卡状态', async () => {
  const date = '2026-01-10';
  const plans = [10000, 20000].map((amount, i) => ({ ...blank('2026-01-01'), id: i + 1, amount,
    expected: amount, due: date, description: '训练包 · 订单尾号12345' + i }));
  const save = vi.spyOn(api, 'post').mockResolvedValue({});
  vi.spyOn(api, 'uploadForm').mockResolvedValue({ id:'test' });
  vi.spyOn(api, 'get').mockResolvedValue({ status: 'ready', pages: [
    { index: 1, fields: { tail: '1234' }, transactions: [{ amount: 300, description: '转入', date }] },
  ] });
  render(<App><ReturnEditor editor={{ kind: 'receipts', draft: blank(date) }}
    data={{ today: date, plans, receipts: [] }} cards={[]} destinations={['工行1234']}
    close={vi.fn()} saved={vi.fn()} /></App>);
  fireEvent.change(document.querySelector<HTMLInputElement>('input[type=file]')!, {
    target: { files: [new File(['test'], 'receipt.jpg', { type: 'image/jpeg' })] },
  });
  expect(await screen.findByText(/请核对到账卡「工行1234」/)).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('确认匹配 1 笔'));
  expect(save).toHaveBeenCalledWith('/api/returns/receipts', [
    { date, amount: 30000, destination: '工行1234', description: '转入', planIds: [1,2],
      planBalances:[10000,20000], unassignedPlanIds:[1,2], matchDays:7 },
  ]);
});

it('批量匹配先收齐已核对流水，待核对金额保留原图序号和批次，必须单独确认后才推荐', async () => {
  const date = '2026-01-10';
  const account = '工行1234';
  const id = '22222222-2222-4222-8222-222222222222';
  const plans = [10000, 20000].map((amount, i) => ({ ...blank('2026-01-01', account), id: i + 1, amount,
    expected: amount, due: date, description: '消费' + i }));
  const done = vi.fn();
  const save = vi.spyOn(api, 'post').mockResolvedValue({});
  vi.spyOn(api, 'uploadForm').mockResolvedValue({ id });
  vi.spyOn(api, 'get').mockResolvedValue({ status: 'ready', pages: [
    { index: 1, fields: { tail: '1234' }, transactions: [
      { amount: 100, description: '转入甲', date },
      { amount: 200, description: '转入乙', date, review: '需核对金额', position: 5 },
    ] },
  ] });
  render(<App><ReturnEditor editor={{ kind: 'receipts', draft: blank(date) }}
    data={{ today: date, plans, receipts: [] }} cards={[]} destinations={[account]}
    close={vi.fn()} saved={done} /></App>);
  fireEvent.change(document.querySelector<HTMLInputElement>('input[type=file]')!, {
    target: { files: [new File(['test'], 'receipt.jpg', { type: 'image/jpeg' })] },
  });
  fireEvent.click(await screen.findByText('确认匹配 1 笔'));
  const confirmation = await screen.findByText('已确认到账日期、金额和收款卡');
  expect(done).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledWith('/api/returns/receipts', [
    { date, amount: 10000, destination: account, description: '转入甲', planIds: [1], matchDays: 7, captureRef: { id, page: 1, row: 1 } },
  ]);
  expect(screen.getByText('第 1 张 · 第 5 笔')).toBeTruthy();
  fireEvent.click(confirmation);
  fireEvent.click(screen.getByText('返回匹配结果'));
  fireEvent.click(screen.getByText('确认匹配 1 笔'));
  expect(save).toHaveBeenLastCalledWith('/api/returns/receipts', [
    { date, amount: 20000, destination: account, description: '转入乙', planIds: [2], matchDays: 7, captureRef: { id, page: 1, row: 2 } },
  ]);
});
