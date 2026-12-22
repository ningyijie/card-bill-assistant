import { reviewShipment, parseReturnScreenshot } from '../src/modules/returns/screenshot';
import { recentBillEvents } from '../src/modules/bills/screenshot-log';
import { describe, expect, it, vi } from 'vitest';
import { ZipFile } from 'yazl';
import { needsStatementRetry, retryStatementDates, unmatchedChannelAmounts, combineScreenshotTransactions, parseScreenshotText, retryScreenshotRows } from '../src/modules/bills/screenshot-parser';
import { createScreenshotCapture, getScreenshotCapture, readScreenshotUpload, recordReturnSave } from '../src/modules/bills/screenshot-upload';

const recognize = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFile: recognize }));

describe('截图识别', () => {
  it('中信已出账按下行日期配对，跨年、同额与负数保留，缺失日期留空', () => {
    const page = parseScreenshotText([
      '中信银行悦卡（1234）', '2026-01账单', '本期账单金额(元)', '￥1,234.56',
      '商家 ￥59.00', '01-02 10:00:00 消费', '商家 ￥59.00', '01-02 10:00:01 消费',
      '退货 ￥-5.00', '12-31123345', '超市14208.50', '12-00 13:00:01',
    ].join('\n'));
    expect(page.fields).toMatchObject({ tail: '1234', period: '2026-01', amount: 1234.56 });
    expect(page.transactions.map(t => [t.date,t.amount])).toEqual([
      ['2026-01-02', 59], ['2026-01-02', 59], ['2025-12-31', -5], ['', 14208.50],
    ]);
    expect(page.warning).toContain('1 笔缺少');
  });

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

  it('金额、日期、尾号独立分行和反序时恢复长商户与大额交易，不跨卡借用字段', () => {
    const page = parseScreenshotText([
      '未出账单', '交易笔数：5笔',
      '财付通-测试商户', '9,327.21 〉', '2026-12-14', '尾号1111',
      '财付通-充电桩 -2.50', '尾号1111 2026-12-13',
      '支付宝-示例网络科技有限 9,900.00', '公司', '尾号1111', '2026-12-11',
      '银联信用卡还', '-3,000.00', '款-0000****1111', '尾号2222', '2026-12-03',
      '财付通-残缺消费 123.45', '2026-12-02', '支付宝-另一笔 5.00', '2026-12-01 尾号2222',
    ].join('\n'));
    expect(page.transactions).toEqual([
      { date: '2026-12-14', description: '财付通-测试商户', amount: 9327.21, tail: '1111' },
      { date: '2026-12-13', description: '财付通-充电桩', amount: -2.5, tail: '1111' },
      { date: '2026-12-11', description: '支付宝-示例网络科技有限公司', amount: 9900, tail: '1111' },
      { date: '2026-12-03', description: '银联信用卡还款', amount: -3000, tail: '2222' },
      { date: '2026-12-01', description: '支付宝-另一笔', amount: 5, tail: '2222' },
    ]);
  });

  it('公司与尾号同排或金额独立换行时保留支付宝交易，卡尾不清时只提示金额', () => {
    const header = '未出账单\n交易笔数：1笔\n支付宝-示例科技有限';
    for (const layout of [' 9,900.00\n公司 尾号1111\n2026-12-11', '\n公司\n9,900.00\n2026-12-11 尾号1111']) {
      expect(parseScreenshotText(header + layout).transactions).toEqual([
        { date: '2026-12-11', description: '支付宝-示例科技有限公司', amount: 9900, tail: '1111' },
      ]);
    }
    const unclear = header + ' 9,900.00\n公司\n2026~12-11 陶号1111';
    const page = parseScreenshotText(unclear);
    expect(page.transactions).toEqual([]);
    expect(unmatchedChannelAmounts(unclear, page.transactions)).toEqual([9900]);
  });

  it('按截图各卡正向支出核对差额，不把退款、还款或待还款当作总支出', () => {
    const header = '未出账单\n当前总欠款 100.50\n交易笔数：5笔 总支出金额（元）：103.00\n';
    const partial = header + '财付通-示例 20.10\n2026-12-13 尾号1111\n财付通-示例 -2.50\n2026-12-13 尾号1111\n';
    const more = partial + '支付宝-测试 29.90\n2026-12-12 尾号2222\n银联信用卡还款 -800.00\n2026-12-11 尾号2222';
    const first = parseScreenshotText(partial);
    const next = parseScreenshotText(more);
    expect(next.warning).toContain('少 53.00 元');
    expect(retryScreenshotRows(first, next)?.warning).toContain('少 53.00 元');
    expect(retryScreenshotRows(first, parseScreenshotText(more.replace('103.00', '104.00')))).toBeNull();
    const extra = more + '\n财付通-测试 53.01\n2026-12-10 尾号1111';
    expect(parseScreenshotText(extra).warning).toContain('多 0.01 元');
    expect(retryScreenshotRows(first, parseScreenshotText(extra))).toBeNull();
    expect(parseScreenshotText(extra.replace('53.01', '53.00')).warning).toBeUndefined();
  });

  it('离线二次识别只补漏，保留第一轮商户与同额笔数，卡尾、方向和笔数矛盾不合并', () => {
    const header = '未出账单\n交易笔数：4笔\n';
    const common = '财付通-测试商户 4.00\n2026-12-13 尾号1111\n'.repeat(2);
    const first = parseScreenshotText(header + common);
    const more = header + '财付通-超市 20.00\n2026-12-14 尾号1111\n' + common.replaceAll('商户', '商店');
    const result = retryScreenshotRows(first, parseScreenshotText(more));
    expect(result?.transactions).toEqual([expect.objectContaining({ amount: 20 }), ...first.transactions]);
    for (const bad of [more.replace('4.00', '-4.00'), more.replaceAll('1111', '2222'), more.replace('4笔', '3笔')]) {
      expect(retryScreenshotRows(first, parseScreenshotText(bad))).toBeNull();
    }
  });

  it('待出库仅复读缺失零值，核对订单、日期与两处金额，拒绝未付、退款和冲突', async () => {
    vi.stubEnv('SCREENSHOT_OCR_PYTHON', '/opt/ocr/bin/python');
    const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000a0000000a', 'hex');
    const detail = '订单详情\n编号：JD-20261222-123 待出库\n旅行礼品券5000元\n商品总额 ￥4951\n运费 +￥0\n总金额：￥4951\n待付款：￥0\n下单时间：2026-12-22 12:26:45';
    const blank = detail.replace(' +￥0', '');
    const missingBoth = blank.replace('待付款：￥0', '待付款：');
    recognize.mockReset().mockImplementation((_bin, args, _opts, done) => ({
      stdin: { on: () => undefined, end: () => queueMicrotask(() => done(null,
        args.includes('--compact') ? detail : JSON.stringify({ text: missingBoth }))) },
    }));
    try {
      const id = createScreenshotCapture(3, [{ name: 'detail.png', data: png }], 'plans');
      await vi.waitFor(() => expect(getScreenshotCapture(3, id).status).toBe('ready'));
      expect(getScreenshotCapture(3, id).pages[0].transactions).toMatchObject([{ amount: 4951, date: '2026-12-22' }]);
      expect(recognize).toHaveBeenCalledTimes(2);
      const edited = { captureRef: { id, page: 1, row: 1 }, description: '用户更正的商品', amount: 495100, date: '2026-12-22' };
      recordReturnSave(42,'plans',[edited]);
      expect(recentBillEvents(42).find(e=>e.batch===id.slice(0,8))).toBeUndefined();
      recordReturnSave(3,'plans',[edited]);
      const saved = recentBillEvents(3)[0];
      expect(saved).toMatchObject({purpose:'plans', submitted:1, corrected:1, status:'saved'});
      expect(JSON.stringify(saved)).not.toContain('用户更正的商品');
      expect(parseReturnScreenshot(blank, 'plans').warning).toContain('未读到运费');
      expect(parseReturnScreenshot(missingBoth, 'plans').transactions).toEqual([]);
      const read = vi.fn(async () => detail);
      for (const bad of [detail.replace('123', '456'), detail.replaceAll('4951', '5000'),
        detail.replace('￥0\n下单', '￥1\n下单'), detail + '\n已退款']) {
        expect((await reviewShipment(blank, async () => bad))?.transactions).toEqual([]);
        await reviewShipment(bad, read);
      }
      expect(read).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });

  it('未出账长截图明显缺行时仅串行补读一次，并显示补读后的笔数', async () => {
    vi.stubEnv('SCREENSHOT_OCR_PYTHON', '/opt/ocr/bin/python');
    const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000a0000000a', 'hex');
    const header = '未出账单\n交易笔数：3笔\n';
    const common = '财付通-超市 12.00\n2026-12-13 尾号1111\n';
    recognize.mockReset().mockImplementation((_bin, args, _opts, done) => ({
      stdin: { on: () => undefined, end: () => queueMicrotask(() => done(null,
        header + (args.includes('--compact') ? '支付宝-商户 9,900.00\n尾号1111\n2026-12-14\n' : '') + common)) },
    }));
    try {
      const log = vi.spyOn(console, 'info').mockImplementation(() => {});
      const id = createScreenshotCapture(3, [{ name: 'statement.png', data: png }]);
      await vi.waitFor(() => expect(getScreenshotCapture(3, id).status).toBe('ready'));
      expect(recognize).toHaveBeenCalledTimes(2);
      const page = getScreenshotCapture(3, id).pages[0];
      expect(page.transactions.map(t => t.amount)).toEqual([9900, 12]);
      expect(page.diagnostic).toMatchObject({ first: 1, retry: 2, accepted: true, unmatched: [] });
      expect(log).toHaveBeenCalledWith('[bill-ocr]', expect.stringContaining(id.slice(0, 8)));
      expect(JSON.stringify(log.mock.calls).replaceAll(id.slice(0, 8), '')).not.toMatch(/statement.png|支付宝|9900|9,900|尾号|1111|超市/);
      log.mockRestore();
      expect(page.warning).toContain('标注交易 3 笔，本张识别 2 笔');
    } finally { vi.unstubAllEnvs(); }
  });

  it('长图首轮超时先切换内置缩小复读，不依赖交易总笔数，也不重复复读', async () => {
    vi.stubEnv('SCREENSHOT_OCR_PYTHON', '/opt/ocr/bin/python');
    const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000000000000', 'hex');
    png.writeUInt32BE(884, 16);
    png.writeUInt32BE(4479, 20);
    recognize.mockReset().mockImplementation((_bin, args, _opts, done) => ({
      stdin: { on: () => undefined, end: () => queueMicrotask(() => args.includes('--small-bill')
        ? done(null, '未出账单\n支付宝-示例科技有限 9,900.00\n公司\n2026-12-11 尾号1111')
        : done({ killed: true, signal: 'SIGKILL' })) },
    }));
    try {
      const id = createScreenshotCapture(41, [{ name: 'large.png', data: png }]);
      await vi.waitFor(() => expect(getScreenshotCapture(41, id).status).toBe('ready'));
      expect(recognize.mock.calls.map(c => c[0])).toEqual(['/opt/ocr/bin/python', '/opt/ocr/bin/python']);
      expect(recognize.mock.calls[0][1]).toContain('--long-bill');
      expect(recognize.mock.calls[1][1]).toContain('--small-bill');
      expect(recognize.mock.calls[0][2].timeout).toBe(60_000);
      expect(getScreenshotCapture(41, id).pages[0].transactions[0]).toMatchObject({ amount: 9900, date: '2026-12-11' });
      expect(recentBillEvents(41)[0]).toMatchObject({ engine: '内置 OCR（缩小复读）', reason: '识别超过 60 秒' });
    } finally { vi.unstubAllEnvs(); }
  });

  it('内置识别超时时按账号展示图片尺寸和降级原因，不记录原文或子进程输出', async () => {
    vi.stubEnv('SCREENSHOT_OCR_PYTHON', '/opt/ocr/bin/python');
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    recognize.mockReset().mockImplementation((bin, _args, _options, done) => ({
      stdin: { on: () => undefined, end: () => queueMicrotask(() => bin === 'tesseract'
        ? done(null, sample) : done({ killed: true, signal: 'SIGKILL', message: 'private' })) },
    }));
    try {
      const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000a00000014', 'hex');
      const id = createScreenshotCapture(42, [{ name: 'private.png', data: png }]);
      await vi.waitFor(() => expect(getScreenshotCapture(42, id).status).toBe('ready'));
      const rows = recentBillEvents(42);
      expect(rows[0]).toMatchObject({ batch: id.slice(0, 8), width: 10, height: 20, bytes: png.length,
        engine: 'Tesseract', reason: '识别超过 30 秒', status: 'review' });
      expect(JSON.stringify(rows)).not.toMatch(/private|超市|华夏银行/);
      expect(recentBillEvents(43)).toEqual([]);
    } finally { vi.unstubAllEnvs(); log.mockRestore(); }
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

it('中信局部复读须同卡同笔、金额和方向一致，缺失日期不能跨越相邻日期', () => {
  const raw = '中信银行悦卡（1234）\n2026-12账单\n商店 9.90\n12-13 11:11\n商店 -2.50\n12-00 11:00\n商店 9.90\n12-12 10:10';
  const first = parseScreenshotText(raw);
  const repaired = raw.replace('12-00', '12-13');
  expect(retryStatementDates(first, parseScreenshotText(repaired))?.transactions[1]).toMatchObject({
    date: '2026-12-13', amount: -2.5,
  });
  for (const bad of [raw.replace('12-00', '12-14'), repaired.replace('-2.50', '2.50'), repaired.replace('1234', '4321')]) {
    expect(retryStatementDates(first, parseScreenshotText(bad))).toBeNull();
  }
});

it('只少一笔或笔数相同金额不符仍复查，差额不能当成新交易', () => {
  const raw = '未出账单\n交易笔数：2笔 总支出金额：105.00\n支付宝-商店 52.00\n2026-12-14 尾号1111';
  const page = parseScreenshotText(raw);
  expect(needsStatementRetry(page, raw)).toBe(true);
  expect(needsStatementRetry({ ...page, expectedCount: 1 }, raw)).toBe(true);
  expect(retryScreenshotRows(page, page)).toBeNull();
  expect(page.transactions).toHaveLength(1);
});
