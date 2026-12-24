import { expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';
import { holderKey, rewardConditions } from '../src/modules/offers/reward-conditions';
import { rewardStatement, statementConditions } from '../src/modules/offers/reward-statement';
import { portfolio } from '../src/modules/offers/portfolio';
import { updateBook } from '../src/modules/offers/portfolio-store';

const db = vi.hoisted(() => ({
  card: { findFirst: vi.fn(), findMany: vi.fn() }, bill: { findFirst: vi.fn() },
  billTransaction: { findMany: vi.fn() }, appSetting: { findMany: vi.fn() }, $transaction: vi.fn(),
}));
const fetchMailBody = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/prisma', () => ({ prisma: db }));
vi.mock('../src/modules/email/email.service', () => ({ fetchMailBody }));

const base = { alert: true, warn: 90 };
const card = { id: 1, nickname: '中信银行悦卡白金卡', holderName: '甲 乙', bankName: '中信银行', rewardProfile: {}, displayLast4: '0123' };
const date = '2026-12-23';

it('固定额度和核卡日必须有明确且唯一的标签，忽略临额、美元、余额、普通信用额度和畸形数值', () => {
  expect(statementConditions(['固定信用额度（人民币）：￥ 32,857.00 元\n临时额度 80000\n核卡日期：2026年1月2日'], date))
    .toEqual({ limit: 32857, approved: '2026-01-02', conflict: false });
  for (const s of ['可用额度 6000', '信用额度 80000', '固定额度 30,00', '固定额度 5 万元', '固定额度 123.456',
    '临时额度：¥9000', '固定额度\n应还金额 8900', '固定额度 1020 USD', '固定额度 0', '美元固定额度 2890',
    '美元 固定额度 8000', 'USD\n固定额度 7000', '核卡日 2026-12-24', '核卡日期 2026-02-30', '账单日 2026-01-10'])
    expect(statementConditions([s], date)).toEqual({ limit: undefined, approved: undefined, conflict: false });
  expect(statementConditions(['固定额度 6,500', '固定额度 8500'], date)).toMatchObject({ limit: undefined, conflict: true });
});

it('按卡读取匹配邮件，不带出原文、合账或错误 UID 的信息', async () => {
  db.card.findFirst.mockResolvedValue(card);
  const mailDate = fromYmd(date);
  const bill = { statementDate: mailDate, cards: [], mailLog: { uid: 12, accountId: 7, mailDate, subject: '中信账单', bills: [card].map(c => ({ cardId: c.id })) } };
  db.bill.findFirst.mockResolvedValue(bill);
  fetchMailBody.mockResolvedValue({ date: mailDate.toISOString(), subject: '中信账单',
    html: '<table><tr><td>固定额度</td><td>&yen;55,000</td></tr></table>', pdfText: '其他私密信息' });
  expect(await rewardStatement(1)).toEqual({ status: 'read', date, limit: 55000, approved: undefined, conflict: false });
  expect(fetchMailBody).toHaveBeenCalledWith(7, 12);
  fetchMailBody.mockResolvedValueOnce({ date: mailDate.toISOString(), subject: '另一封邮件', text: '固定额度 50000' });
  expect(await rewardStatement(1)).toEqual({ status: 'unavailable' });
  db.bill.findFirst.mockResolvedValueOnce({ ...bill, cards: [{ cardId: 2 }] });
  expect(await rewardStatement(1)).toEqual({ status: 'multi' });
  expect(fetchMailBody).toHaveBeenCalledTimes(2);
});

it('同一持卡人跨行仅共享生日，同银行复用资产。未具名、冲突和仅属于本卡的资料不借用', () => {
  const row = { id: 1, holder: holderKey('甲 乙'), bank: '中信', saved: '', p: base };
  const peer = { ...row, id: 2, holder: holderKey('甲乙'), saved: '2026-11', p: {
    ...base, birthday: 3, assets: 'mid' as const, approved: date, alert: false, warn: 70, limit: 8888,
  } };
  expect(rewardConditions(row, [peer]).p).toEqual({ ...base, birthday: 3, assets: 'mid' });
  expect(rewardConditions({ ...row, bank: '华夏' }, [peer]).p).toEqual({ ...base, birthday: 3 });
  expect(rewardConditions({ ...row, holder: 'other' }, [peer]).p).toEqual(base);
  for (const name of [null, '', '甲*乙', '未知', '张●三', 'XX', '1234']) {
    const holder = holderKey(name);
    expect(rewardConditions({ ...row, holder }, [{ ...peer, holder }]).p).toEqual(base);
  }
  const conflict = { ...peer, id: 3, p: { ...peer.p, birthday: 6 } };
  expect(rewardConditions(row, [peer, conflict])).toMatchObject({ conflicts: ['birthday'], p: { assets: 'mid' } });
  expect(rewardConditions(row, [peer, { ...conflict, saved: '2026-12' }]).p.birthday).toBe(6);
  expect(rewardConditions(row, [], 'hxb-up', ['UP白金卡']).p.tier).toBe('white');
  expect(rewardConditions(row, [], 'hxb-up', ['UP白金卡', 'UP金卡']).p.tier).toBeUndefined();
});

it('保存后老卡、新增卡复用，不使用未来信息，不覆盖 UP 手工等级，不把持卡人传回前端', async () => {
  const rows: { key: string; value: string }[] = [];
  db.card.findMany.mockResolvedValue([card, { ...card, id: 2, nickname: '其他' },
    { ...card, id: 3, bankName: '华夏银行', nickname: 'UP卡白金卡' }]);
  db.billTransaction.findMany.mockResolvedValue([]);
  db.appSetting.findMany.mockImplementation(async () => rows);
  db.$transaction.mockImplementation((fn) => fn({
    card: { findFirst: async () => card }, appSetting: {
      findMany: async () => rows, deleteMany: async () => undefined,
      createMany: async ({ data }: { data: typeof rows }) => rows.push(...data),
    },
  }));
  vi.useFakeTimers();
  try {
    vi.setSystemTime(fromYmd(date));
    await updateBook(2, { action: 'personal', value: { birthday: 8, assets: 'high' } });
    const now = await portfolio('2026-12', 0, '', fromYmd(date));
    expect(now.cards[0].p).toMatchObject({ birthday: 8, assets: 'high' });
    expect(now.cards[0].needs).toEqual(['待核对 · 固定额度']);
    expect(now.cards[2].p).toMatchObject({ tier: 'white', birthday: 8 });
    expect(now.cards[2].p.assets).toBeUndefined();
    expect((await portfolio('2026-11')).cards[0].p.birthday).toBeUndefined();
    await updateBook(1, { action: 'personal', value: { birthday: 8, assets: 'high', limit: 25000 } });
    await updateBook(3, { action: 'personal', value: { birthday: 8, tier: 'gold' } });
    const next = await portfolio('2027-01', 0, '', fromYmd('2027-01-03'));
    expect(next.cards[0].needs).toEqual([]);
    expect(next.lines.some(l => l.name === '悦卡奖励积分')).toBe(true);
    expect(next.cards[2].p.tier).toBe('gold');
    expect(JSON.stringify(next)).not.toContain('甲 乙');
    db.card.findMany.mockResolvedValueOnce([{ ...card, holderName: '乙丙' }]);
    const reassigned = await portfolio('2027-01', 0, '', fromYmd('2027-01-03'));
    expect(reassigned.cards[0].p).toEqual({ ...base, installment: false });
    expect(reassigned.lines.find(l => l.name === '悦卡奖励积分')).toMatchObject({ reference: true, alert: false });
    db.card.findMany.mockResolvedValueOnce([{ ...card, holderName: '张*三' }, { ...card, id: 2, holderName: '张*三' }]);
    const masked = await portfolio('2026-12', 0, '', fromYmd(date));
    expect(masked.lines.filter(l => l.name.startsWith('精彩365')).map(l => l.ids)).toEqual([[1], [2]]);
  } finally {
    vi.useRealTimers();
  }
});
