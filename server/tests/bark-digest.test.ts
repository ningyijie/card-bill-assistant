import { afterEach, expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';
import { barkDetail, readBarkDigest } from '../src/notify/bark-digest';
import { barkProvider } from '../src/notify/providers/bark.provider';

const db = vi.hoisted(() => ({ create: vi.fn(), findUnique: vi.fn() }));
vi.mock('../src/lib/prisma', () => ({ prisma: { barkDigest: db } }));
const settings = { url: 'https://example.test/barkKey', detailOrigin: 'https://nas.example.test:3010/' };
const fireDate = fromYmd('2027-01-10');
const detail = barkDetail({ type: 'reward_claim_tourism', refId: 6, fireDate });
const claim = { detail, title: '领取立减金', body: '上月账单估算 12 笔。', alarm: true };
const send = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"code":200}'));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); vi.restoreAllMocks(); });

it('汇总内容只在登录后的明细页完整显示，链接不带金额、推送密钥或卡号', async () => {
  vi.stubGlobal('fetch', send);
  const due = { title: '还款提醒', body: '待还 900 元', alarm: true,
    detail: barkDetail({ type: 'card_due', refId: 91, targetDate: fireDate, fireDate }) };
  await barkProvider.sendBatch(settings, [due, claim, claim, { ...claim, body: '第四条内容' }]);
  const { data } = db.create.mock.calls[0][0];
  expect(Buffer.from(data.payload).toString()).not.toContain('第四条内容');
  const post = JSON.parse(String(send.mock.calls[0][1].body));
  expect(post).toMatchObject({ title: '重要提醒（4 条）', call: '1', url: 'https://nas.example.test:3010/notice/' + data.id });
  expect(post.subtitle).toContain('点按查看明细');
  expect(post.body).toContain('另有 1 条');
  expect(post.body).not.toContain('第四条内容');
  db.findUnique.mockResolvedValue(data);
  const result = await readBarkDigest(data.id);
  expect(result.items[0].path).toBe('/transactions?billId=91');
  expect(result.items[3]).toMatchObject({ body: '第四条内容', path: '/use?month=2026-12&cardId=6' });
  db.findUnique.mockResolvedValue({ ...data, createdAt: new Date(0) });
  await expect(readBarkDigest(data.id)).rejects.toMatchObject({ status: 404 });
});

it('积分提醒保留卡片和月份，测试跳转与未填写地址均不保存明细', async () => {
  vi.stubGlobal('fetch', send);
  expect(barkDetail({ type: 'cap_points_hash_微信_full', refId: 0, cardId: 7, fireDate }).path)
    .toBe('/use?month=2027-01&cardId=7&focus=points');
  await barkProvider.sendBatch(settings, [{ ...claim, preview: true }]);
  await barkProvider.sendBatch({ url: settings.url }, [claim]);
  expect(db.create).not.toHaveBeenCalled();
  expect(JSON.parse(String(send.mock.calls[0][1].body)).url).toBe('https://nas.example.test:3010/notice/test');
  expect(JSON.parse(String(send.mock.calls[1][1].body))).not.toHaveProperty('url');
});

it('拒绝附带凭据、路径或参数的地址，明细存储故障时仍发完整提醒', async () => {
  for (const detailOrigin of ['javascript:alert(1)', 'https://test:secret@nas', 'https://nas/key', 'https://nas?key=a', 'https://nas/#test']) {
    expect(() => barkProvider.parseConfig({ ...settings, detailOrigin })).toThrow();
  }
  vi.stubGlobal('fetch', send);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db.create.mockRejectedValueOnce(new Error('offline'));
  await barkProvider.sendBatch(settings, [claim, claim, claim, { ...claim, body: '完整提醒' }]);
  const post = JSON.parse(String(send.mock.calls[0][1].body));
  expect(post.url).toBeUndefined();
  expect(post.body).toContain('完整提醒');
});
