import { beforeEach, expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';
import { customTarget, extra, yue } from '../src/modules/offers/portfolio-engine';
import { upTargets, yueTargets } from '../src/modules/offers/reward-targets';
import { portfolio, portfolioReminders } from '../src/modules/offers/portfolio';
import { officialCardKey } from '../src/modules/offers/official-card-discovery';
import { rewardDrafts } from '../src/modules/offers/reward-suggestions';
import { rewardClauses } from '../src/modules/offers/official-card-terms';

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
const sample = (id: number, ...terms: string[]) => ({
  ...card('示例银行', '示例信用卡', id),
  officialProfile: { identity: officialCardKey({ bank: '示例银行', product: '示例信用卡' }),
    checkedAt: '2026-12-21T00:00:00.000Z', url: 'https://example.org', status: 'ready', rewardClauses: rewardClauses(terms) },
});

beforeEach(() => {
  db.card.findMany.mockResolvedValue([card('中信银行', '悦卡白金卡')]);
  db.appSetting.findMany.mockResolvedValue([]);
  db.billTransaction.findMany.mockResolvedValue([]);
});

it('任意官网卡按渠道净额试算，不抢先通知或推荐，确认后自动接续且不重复展示', async () => {
  const clause = '微信消费返现1%，每月返现上限100元。';
  db.card.findMany.mockResolvedValue([sample(1, clause, clause, '支付宝每月积分上限为2万分')]);
  db.billTransaction.findMany.mockResolvedValue([bill(1000), { ...bill(-100), description: '退款-财付通' },
    { ...bill(9000), description: '支付宝-商户' }]);
  const result = await portfolio('2026-12', 0, '', now);
  expect(result.lines).toHaveLength(0);
  expect(result.cards[0].suggestions).toMatchObject([
    { rule: { rate: 0.01, cap: 100, channels: ['微信'] },
      preview: { amount: 900, earned: 9, goal: { target: 10000, gap: 9100 } } },
    { rule: { cap: 20000, unit: '积分', channels: ['支付宝'] } },
  ]);
  expect(result.cards[0].suggestions[1]).not.toHaveProperty('preview');
  expect(await portfolioReminders(now)).toHaveLength(0);
  expect((await portfolio('2026-12', 100, '微信', now)).cards[0].suggestions).toHaveLength(0);
  db.appSetting.findMany.mockResolvedValue([{ key: 'nas.wallet.v1.1.extra.one:0',
    value: JSON.stringify(result.cards[0].suggestions[0].rule) }]);
  const enabled = await portfolio('2026-12', 0, '', now);
  expect(enabled.cards[0].suggestions).toHaveLength(1);
  expect(enabled.lines[0]).toMatchObject({ alert: true, earned: 9, goal: { target: 10000, gap: 9100 } });
});

it('新增卡自动按自然年试算，明确客户范围才合计本行同名持卡人，保留整数里程比例', async () => {
  db.card.findMany.mockResolvedValue([sample(1, '每消费15元累计1里程，每位客户每自然年最多累计2,000里程。'),
    sample(2, '每消费1元积2积分，每月上限10000积分'), { ...sample(3), holderName: '另一用户' }]);
  db.billTransaction.findMany.mockResolvedValue([bill(1500, 1, fromYmd('2026-01-14')), bill(300, 2), bill(1500, 3)]);
  const { cards } = await portfolio('2026-12', 0, '', now);
  expect(cards[0].suggestions[0]).toMatchObject({ rule: { per: 15, rate: 1, scope: 'owner', starts: '2026-01-01' },
    preview: { amount: 1800, earned: 120, goal: { target: 30000, gap: 28200 } } });
  expect(cards[1].suggestions[0]).toMatchObject({ preview: { amount: 300, earned: 600, goal: { target: 5000 } } });
  expect(db.billTransaction.findMany.mock.calls[0][0].where.transactionDate.gte).toEqual(fromYmd('2026-01-01'));
});

it('识别金额和笔数双门槛，区分消费限额和奖励限额', async () => {
  db.card.findMany.mockResolvedValue([sample(1, '每月累计消费满5000元且满10笔，返现1%，上限30元。')]);
  db.billTransaction.findMany.mockResolvedValue([bill(4000)]);
  const { cards } = await portfolio('2026-12', 0, '', now);
  expect(cards[0].suggestions[0]).toMatchObject({ preview: {
    earned: 0, goal: { target: 5000, gap: 1000, countLeft: 9 },
  } });
  expect(rewardDrafts(['每月消费上限100元，返现1%'], '2026-12')).toHaveLength(0);
});

it('倍率、周期或上限缺失时不预设，冲突、不同卡种、条件复杂时不自动套用', async () => {
  const terms = ['微信消费每满1元累计1积分', '每月分期返现1%，上限100元', '指定商户每月返现上限50元',
    '每月每笔返现1%，上限100元', '每消费1元积1积分，每月上限100积分，每年上限200积分',
    '每月支付宝返现上限50元', '每月支付宝返现上限80元', '每年积分上限为固定额度的2倍',
    '刷卡消费金额上限5000元，返现1%', '海外消费每月返现上限100元'];
  const drafts = rewardDrafts(terms, '2026-12');
  expect(drafts).toHaveLength(1);
  expect(drafts[0].rule.rate).toBe(1);
  expect(drafts[0].rule.cap).toBeUndefined();
  expect(drafts[0].rule.cycle).toBeUndefined();
  db.card.findMany.mockResolvedValue([{ ...sample(1, terms[0]), nickname: '另一信用卡' }]);
  expect((await portfolio('2026-12', 0, '', now)).cards[0].suggestions).toHaveLength(0);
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
