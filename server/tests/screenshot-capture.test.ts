import { describe, expect, it, vi } from 'vitest';
import { ZipFile } from 'yazl';
import { combineScreenshotTransactions, parseScreenshotText } from '../src/modules/bills/screenshot-parser';
import { createScreenshotCapture, getScreenshotCapture, readScreenshotUpload } from '../src/modules/bills/screenshot-upload';

const recognize = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFile: recognize }));

describe('截图识别', () => {
  const sample = [
    '华夏银行信用卡 尾号 1083',
    '2026年11月账单',
    '账单日 2026年11月19日',
    '最后还款日',
    '2026-12-08',
    '本期应还金额 人民币 1,203.85',
    '最低还款额 56.80',
    '2026-11-14 超市消费 123.85',
    '11/15 商户返还 -52.10',
  ].join('\n');

  it('识别汇总和明细，保留退款金额的符号', () => {
    expect(parseScreenshotText(sample)).toEqual({
      fields: {
        tail: '1083', period: '2026-11', statementDate: '2026-11-19', dueDate: '2026-12-08',
        currency: 'CNY', amount: 1203.85, minAmount: 56.8,
      },
      transactions: [
        { date: '2026-11-14', description: '超市消费', amount: 123.85 },
        { date: '11-15', description: '商户返还', amount: -52.1 },
      ],
    });
  });

  it('字段互相矛盾时留给用户填写，不把不同币种猜成一张账单', () => {
    const result = parseScreenshotText('人民币 本期应还金额 88.01\n美元 本期应还金额 12.20\n账单日 2026-02-30');
    expect(result.fields).toMatchObject({ currency: undefined, amount: undefined, statementDate: undefined });
  });

  it('有明确账单年月时，补全截图中只写月日的跨年还款日', () => {
    const result = parseScreenshotText('2026年12月账单\n账单日 12月19日\n最后还款日 1月7日\n本期应还金额（人民币） 12.34');
    expect(result.fields).toMatchObject({ statementDate: '2026-12-19', dueDate: '2027-01-07', amount: 12.34 });
  });

  it('识别未出账 App 的两行式交易，保留每笔卡尾和负号，略过未拍全的一笔', () => {
    const result = parseScreenshotText([
      '我的账单', '未 出 账单 已 出 账单',
      '财 付 通 - 商 户 11.25', '2026–11–19 尾 号 1111',
      '财 付 通 - 商 户 −2.30', '2026-11-18 尾 号 2222',
      '2026-11-17 示例商户 5.20 尾号 2222',
      '未拍全商户 0.99',
    ].join('\n'));
    expect(result.unbilled).toBe(true);
    expect(result.fields).toMatchObject({ statementDate: undefined, dueDate: undefined, tail: undefined });
    expect(result.transactions).toEqual([
      { date: '2026-11-19', description: '财付通 - 商户', amount: 11.25, tail: '1111' },
      { date: '2026-11-18', description: '财付通 - 商户', amount: -2.30, tail: '2222' },
      { date: '2026-11-17', description: '示例商户', amount: 5.20, tail: '2222' },
    ]);
  });

  it('长商户名换行仍归属原渠道，支付和同商户部分退款分别保留且不跨卡拼接', () => {
    const result = parseScreenshotText([
      '未出账单',
      '财付通-充电桩 -2.50', '2026-12-13 尾号1111',
      '财付通-充电桩 4.00', '2026-12-13 尾号1111',
      '支付宝-示例科技有限 9,900.00', '公司', '2026-12-11 尾号1111',
      '支付宝-示例信息科技有', '限公司 2,100.00', '2026-12-04 尾号2222',
      '财付通-其他商户 12.00', '购物 22.00', '2026-12-03 尾号2222',
      '支付宝-另一家有 23.00', '限公', '2026-12-02 尾号2222',
      '银联信用卡还 -100.00', '款-0000****1111', '2026-12-02 尾号2222',
    ].join('\n'));
    expect(result.transactions).toEqual([
      { date: '2026-12-13', description: '财付通-充电桩', amount: -2.5, tail: '1111' },
      { date: '2026-12-13', description: '财付通-充电桩', amount: 4, tail: '1111' },
      { date: '2026-12-11', description: '支付宝-示例科技有限公司', amount: 9900, tail: '1111' },
      { date: '2026-12-04', description: '支付宝-示例信息科技有限公司', amount: 2100, tail: '2222' },
      { date: '2026-12-03', description: '购物', amount: 22, tail: '2222' },
      { date: '2026-12-02', description: '支付宝-另一家有限公', amount: 23, tail: '2222' },
      { date: '2026-12-02', description: '银联信用卡还款', amount: -100, tail: '2222' },
    ]);
  });

  it('千位逗号被 OCR 读成点时按完整金额识别，无法判断时不截取金额前缀', () => {
    expect(parseScreenshotText('本期应还金额 人民币 1.203.85').fields.amount).toBe(1203.85);
    expect(parseScreenshotText('本期应还金额 人民币 1.20.85').fields.amount).toBeUndefined();
  });

  it('识别按日分组的收支列表和入账符号，首段缺具体日时待人工补全', () => {
    const result = parseScreenshotText([
      '12:01', '< 收支', '2026-12 全部账户 筛选',
      '示例消费 −¥5,001.00〉', '信用卡 1111 10:08',
      '④ 天天返现，消费...', '+¥0.30〉', '信用卡 2222 09:22',
      '09日', '④11月-30元刷卡⋯.+¥30.00', '信用卡2222 19:43',
      '未拍全的消费 -¥5.00',
    ].join('\n'));
    expect(result).toMatchObject({ unbilled: true, fields: { currency: 'CNY' }, transactions: [
      { date: '', description: '示例消费', amount: 5001, tail: '1111' },
      { date: '', description: '天天返现,消费...', amount: -0.3, tail: '2222' },
      { date: '2026-12-09', description: '11月-30元刷卡⋯.', amount: -30, tail: '2222' },
    ] });
  });

  it('重叠截图不重复计数，保留同页中的相同交易和不同商户的同额交易', () => {
    const cafe = { date: '2026-11-14', description: '咖啡 店', amount: 10 };
    const store = { ...cafe, description: '便利店' };
    expect(combineScreenshotTransactions([[cafe, cafe], [{ ...cafe, description: '咖啡店' }, store]])).toEqual([cafe, cafe, store]);
  });

  it('明细与截图标注笔数不符时提示核对，保留可见行和遮挡的还款', () => {
    const rows = [
      '未出账单', '银联信用卡还 -300.00', '款-0000… …1111', '2026-12-01 尾号1111',
      '支付宝-超市 80.00', '2026-12-02 尾号2222',
    ].join('\n');
    const page = parseScreenshotText('交易笔数：3笔 总支出金额：90.00\n' + rows);
    expect(page.warning).toContain('标注交易 3 笔，本张识别 2 笔');
    expect(page.transactions[0]).toMatchObject({ description: '银联信用卡还款', amount: -300, tail: '1111' });
    expect(parseScreenshotText('交易笔数 2笔\n' + rows).warning).toBeUndefined();
  });

  it('网页多选上传保留同一个请求里的所有图片', async () => {
    const form = new FormData();
    form.append('images', new Blob(['first']), 'a.png');
    form.append('images', new Blob(['second']), 'b.jpg');
    const request = new Request('http://localhost', { method: 'POST', body: form });
    const files = await readScreenshotUpload(request.headers.get('Content-Type')!, Buffer.from(await request.arrayBuffer()));
    expect(files.map((file) => [file.name, file.data.toString()])).toEqual([['a.png', 'first'], ['b.jpg', 'second']]);
  });

  it('一次读取快捷指令 ZIP，跳过完全相同的图，个别失败不阻塞，批次按账号隔离', async () => {
    recognize.mockImplementation((_bin, _args, _options, done) => ({
      stdin: { on: () => undefined, end: () => queueMicrotask(() => done(null, sample)) },
    }));
    const pngHeader = Buffer.from('89504e470d0a1a0a0000000d494844520000000a0000000a', 'hex');
    const zip = new ZipFile();
    zip.addBuffer(pngHeader, 'overview.png');
    zip.addBuffer(pngHeader, 'duplicate.png');
    zip.addBuffer(Buffer.from('invalid'), 'damaged.png');
    const chunks: Buffer[] = [];
    zip.end();
    for await (const chunk of zip.outputStream) chunks.push(Buffer.from(chunk));
    const files = await readScreenshotUpload('application/zip', Buffer.concat(chunks));
    const id = createScreenshotCapture(7, files);
    expect(() => getScreenshotCapture(8, id)).toThrow();
    await vi.waitFor(() => expect(getScreenshotCapture(7, id).status).toBe('ready'));
    expect(getScreenshotCapture(7, id).pages).toMatchObject([
      { index: 1, fields: { amount: 1203.85 } },
      { index: 2, duplicateOf: 1 },
      { index: 3, error: '请使用 PNG 或 JPEG 截图' },
    ]);
    expect(recognize).toHaveBeenCalledTimes(1);
  });

  it('优先离线识别，两批串行处理，空白识别才回退并提示核对', async () => {
    vi.stubEnv('SCREENSHOT_OCR_PYTHON', '/opt/ocr/bin/python');
    const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000a0000000a', 'hex');
    let active = 0, peak = 0, attempts = 0;
    recognize.mockReset().mockImplementation((bin, _args, _options, done) => ({
      stdin: { on: () => undefined, end: () => {
        peak = Math.max(peak, ++active);
        setTimeout(() => {
          active--;
          done(null, bin === 'tesseract' || attempts++ === 0 ? sample : '  ');
        }, 1);
      } },
    }));
    try {
      const ids = [1, 2].map(owner => createScreenshotCapture(owner, [{ name: 'a.png', data: png }]));
      const captures = () => ids.map((id, i) => getScreenshotCapture(i + 1, id));
      await vi.waitFor(() => expect(captures().every(c => c.status === 'ready')).toBe(true));
      expect(peak).toBe(1);
      expect(recognize.mock.calls.map(call => call[0])).toEqual(['/opt/ocr/bin/python', '/opt/ocr/bin/python', 'tesseract']);
      expect(captures()[0].pages[0].warning).toBeUndefined();
      expect(captures()[1].pages[0].warning).toContain('备用识别');
      expect(captures()[1].pages[0].transactions).toHaveLength(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
