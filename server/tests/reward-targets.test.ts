import { beforeEach, expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';
import { customTarget, extra, yue } from '../src/modules/offers/portfolio-engine';
import { upTargets, yueTargets } from '../src/modules/offers/reward-targets';
import { portfolio, portfolioReminders } from '../src/modules/offers/portfolio';

const db = vi.hoisted(() => ({
  card: { findMany: vi.fn() }, appSetting: { findMany: vi.fn() }, billTransaction: { findMany: vi.fn() },
}));
vi.mock('../src/lib/prisma', () => ({ prisma: db }));
const base = { alert: true, warn: 90 };
const date = '2026-12-24';
const now = fromYmd(date);
const tx = (amount: number, id = 1) => ({ day: date, cents: amount * 100, id, channel: '微信' });
const card = (bankName: string, nickname: string, id = 1) => ({
  id, bankName, nickname, holderName: '示例用户', rewardProfile: {}, displayLast4: '000' + id,
});
const bill = (amount: number, cardId = 1, transactionDate = now) =>
  ({ cardId, amount, description: '财付通-商户', transactionDate });
const saved = (p: object) => ({ key: 'nas.wallet.v1.1.personal.2026-12:0', value: JSON.stringify(p) });

beforeEach(() => {
  db.card.findMany.mockResolvedValue([card('中信银行', '悦卡白金卡')]);
  db.appSetting.findMany.mockResolvedValue([]);
  db.billTransaction.findMany.mockResolvedValue([]);
});

it('悦卡六个档的参考金额与试算一致，低额度及新户按真实条件重算', () => {
  const sample = yueTargets([tx(32857)], base, '2026-12');
  expect(sample.target).toBeUndefined();
  expect(sample.scenarios?.map(s => s.target)).toEqual([32858, 28572, 71667, 66667, 207500, 200000]);
  expect(sample.scenarios?.[0]).toMatchObject({ earned: 199999, gap: 1 });
  const fresh = { ...base, birthday: 12, limit: 10000, approved: '2026-11-01' };
  expect(yueTargets([], fresh, '2026-12')).toMatchObject({ preferred: 1, target: 11429 });
  expect(yue([tx(11429)], fresh, '2026-12')?.earned).toBe(80000);
  expect(yueTargets([], fresh, '2027-02').target).toBeUndefined();
});

it('参考档不触发通知或下一笔推荐，确认后有真实目标、剩余消费及换卡提醒', async () => {
  db.billTransaction.findMany.mockResolvedValue([bill(35000)]);
  const preview = await portfolio('2026-12', 0, '', now);
  expect(preview.lines[0]).toMatchObject({ reference: true, alert: false, amount: 35000 });
  expect((await portfolioReminders(now)).some(e => e.title.includes('悦卡'))).toBe(false);
  expect((await portfolio('2026-12', 50, '微信', now)).lines.some(l => l.name.includes('悦卡'))).toBe(false);
  db.appSetting.findMany.mockResolvedValue([saved({ limit: 25000, birthday: 3, assets: 'high' })]);
  expect((await portfolio('2026-12', 0, '', now)).lines[0]).toMatchObject({ earned: 200000, goal: { target: 32858, gap: 0 } });
  expect((await portfolioReminders(now)).find(e => e.title.includes('悦卡'))?.body).toContain('其他卡');
  db.billTransaction.findMany.mockResolvedValue([bill(32000)]);
  expect((await portfolioReminders(now)).find(e => e.title.includes('悦卡'))?.body).toContain('¥858');
});

it('UP 未核等级保留两档，单卡逐笔取整，多卡按剩余空间估算，笔数单列', async () => {
  db.card.findMany.mockResolvedValue([card('华夏银行', 'UP卡')]);
  db.billTransaction.findMany.mockResolvedValue([bill(10001)]);
  const l = (await portfolio('2026-12', 0, '', now)).lines[0];
  expect(l).toMatchObject({ reference: true, goal: { countLeft: 9 } });
  expect(l.goal?.scenarios?.map(s => [s.earned, s.gap])).toEqual([[100.01, 9999], [50, 10000]]);
  expect(upTargets([{ id: 1, tier: 'gold' }, { id: 2, tier: 'white' }], [tx(21000), tx(3000, 2)]))
    .toMatchObject({ target: 20000, gap: 7000, countLeft: 8 });
});

it('浙商两卡共享分期金额目标，按渠道净额计算，次月自动恢复', async () => {
  db.card.findMany.mockResolvedValue([card('浙商银行', '文旅卡'), card('浙商银行', '红利卡', 2)]);
  db.appSetting.findMany.mockResolvedValue([saved({ installment: true })]);
  db.billTransaction.findMany.mockResolvedValue([bill(9500), bill(600, 2), { ...bill(-100), description: '退款-财付通' }]);
  const { lines } = await portfolio('2026-12', 0, '', now);
  expect(lines).toHaveLength(1);
  expect(lines[0].goal).toMatchObject({ target: 20000, gap: 10000 });
  expect((await portfolio('2027-01', 0, '', fromYmd('2027-01-02'))).lines[0].goal?.target).toBe(10000);
});

it('东航未确认渠道仅展示月目标，2027 年先扣除本年已累计里程', async () => {
  db.card.findMany.mockResolvedValue([card('浙商银行', '东航白')]);
  const asOf = fromYmd('2027-11-15');
  expect((await portfolio('2027-11', 0, '', asOf)).lines[0]).toMatchObject({ reference: true, goal: { target: 30000 } });
  db.appSetting.findMany.mockResolvedValue([saved({ milesChannel: '微信' })]);
  db.billTransaction.findMany.mockResolvedValue(Array.from({ length: 10 }, (_, i) =>
    bill(i === 9 ? 15000 : 30000, 1, fromYmd('2027-' + String(i + 1).padStart(2, '0') + '-05'))));
  expect((await portfolio('2027-11', 0, '', asOf)).lines[0]).toMatchObject({ cap: 1000, goal: { target: 15000 } });
});

it('任意卡的自定义倍率按阶梯和最低消费反推，金额够但笔数不够不算封顶', async () => {
  const rule = extra.parse({ name: '双倍', unit: '积分', rate: 1, cap: 1000, starts: '2026-01-01',
    tiers: [{ from: 500, rate: 2 }], count: 5, cycle: 'year' });
  expect(customTarget(rule)).toBe(750);
  expect(customTarget({ ...rule, minimum: 1050 })).toBe(1050);
  db.card.findMany.mockResolvedValue([card('其他银行', '联名卡')]);
  db.appSetting.findMany.mockResolvedValue([{ key: 'nas.wallet.v1.1.extra.one:0', value: JSON.stringify(rule) }]);
  db.billTransaction.findMany.mockResolvedValue([bill(850)]);
  expect((await portfolio('2026-12', 0, '', now)).lines[0])
    .toMatchObject({ earned: 0, annual: true, goal: { target: 750, gap: 0, countLeft: 4 } });
});
