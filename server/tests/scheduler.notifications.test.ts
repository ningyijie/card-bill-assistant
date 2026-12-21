import { beforeEach, describe, expect, it, vi } from 'vitest';

const prisma = vi.hoisted(() => ({
  barkDigest: { deleteMany: vi.fn() },
  notifyLog: {
    create: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
}));
const syncAllEnabledAccounts = vi.hoisted(() => vi.fn());
const collectTodayEvents = vi.hoisted(() => vi.fn());
const collectAnnualFeeReminderEvents = vi.hoisted(() => vi.fn());
const collectCardSpendReminderEvents = vi.hoisted(() => vi.fn());
const resolveNotificationChannels = vi.hoisted(() => vi.fn());
const sendNotificationChannelBatch = vi.hoisted(() => vi.fn());
const collectOfferReminderEvents = vi.hoisted(() => vi.fn());
const collectMonthlyBenefitReminder = vi.hoisted(() => vi.fn());
const collectPointReminders = vi.hoisted(() => vi.fn());
const syncReturnBills = vi.hoisted(() => vi.fn());
const collectReturnReminders = vi.hoisted(() => vi.fn(async () => []));
vi.mock('../src/modules/returns/rules', () => ({ syncReturnBills }));
vi.mock('../src/modules/returns/ledger', () => ({ collectReturnReminders }));

vi.mock('../src/lib/prisma', () => ({ prisma }));
vi.mock('../src/modules/email/email.service', () => ({ syncAllEnabledAccounts }));
vi.mock('../src/modules/reminders/reminder.engine', () => ({
  collectTodayEvents, collectAnnualFeeReminderEvents, collectCardSpendReminderEvents,
}));
vi.mock('../src/modules/offers/reminders', () => ({ collectOfferReminderEvents }));
vi.mock('../src/modules/offers/monthly-benefits', () => ({ collectMonthlyBenefitReminder }));
vi.mock('../src/modules/offers/portfolio', () => ({ portfolioReminders: vi.fn(async () => []) }));
vi.mock('../src/modules/offers/channel-points', () => ({ collectPointReminders }));
vi.mock('../src/notify/notification.service', () => ({
  resolveNotificationChannels,
  sendNotificationChannelBatch,
}));

import { checkRewardCeilings, runDailyReminderJob, runSchedulerTick } from '../src/jobs/scheduler';

describe('runDailyReminderJob 通用通知渠道', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    syncAllEnabledAccounts.mockResolvedValue(undefined);
    collectAnnualFeeReminderEvents.mockResolvedValue([]);
    collectCardSpendReminderEvents.mockResolvedValue([]);
    collectOfferReminderEvents.mockResolvedValue([]);
    collectMonthlyBenefitReminder.mockResolvedValue([]);
    collectPointReminders.mockResolvedValue([]);
    collectTodayEvents.mockResolvedValue({
      now: new Date('2026-08-24T00:00:00.000Z'),
      cardEvents: [{ type: 'card_due', refId: -7, cardId: 7, title: '还款提醒', body: '今天还款' }],
      customEvents: [],
    });
    resolveNotificationChannels.mockResolvedValue([
      { type: 'bark', name: 'Bark', enabled: true, source: 'database', config: { url: 'https://example.test/a' } },
      { type: 'future-channel', name: '未来渠道', enabled: true, source: 'database', config: { token: 'x' } },
    ]);
    let id = 0;
    prisma.notifyLog.create.mockImplementation(async () => ({ id: ++id }));
    prisma.notifyLog.findUnique.mockResolvedValue({ id: 99 });
    prisma.notifyLog.updateMany.mockResolvedValue({ count: 1 });
    prisma.notifyLog.deleteMany.mockResolvedValue({ count: 0 });
    sendNotificationChannelBatch.mockResolvedValue({ ok: true });
  });

  it('每日同步邮件后先识别账单，再读取到期回款', async () => {
    await runDailyReminderJob();
    expect(syncAllEnabledAccounts).toHaveBeenCalledBefore(syncReturnBills);
    expect(syncReturnBills).toHaveBeenCalledBefore(collectReturnReminders);
  });

  it('渠道积分导入检查和每日任务共用 Bark 去重记录，封顶后不倒发预警', async () => {
    collectTodayEvents.mockResolvedValue({ now: new Date(), cardEvents: [], customEvents: [] });
    const event = { type: 'cap_points_abc_微信_full', refId: 0, fireDate: new Date('2026-11-30T16:00:00.000Z'),
      title: '微信积分封顶', body: '可换卡', channelType: 'bark' };
    collectPointReminders.mockResolvedValue([event]);
    await checkRewardCeilings();
    expect(prisma.notifyLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      type: event.type, refId: 0, fireDate: event.fireDate, channel: 'bark',
    }) });
    prisma.notifyLog.create.mockRejectedValueOnce({ code: 'P2002' });
    prisma.notifyLog.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await runDailyReminderJob()).toEqual({ pushed: 0, skipped: 1, failed: 0 });
    collectPointReminders.mockResolvedValue([{ ...event, type: 'cap_points_abc_微信_near' }]);
    expect(await runDailyReminderJob()).toEqual({ pushed: 0, skipped: 1, failed: 0 });
    expect(prisma.notifyLog.findUnique).toHaveBeenCalledWith({ where: { type_refId_fireDate_channel: {
      type: event.type, refId: 0, fireDate: event.fireDate, channel: 'bark',
    } } });
    expect(sendNotificationChannelBatch).toHaveBeenCalledTimes(1);
  });

  it('退款回落时已收到封顶的渠道跳过预警，其他渠道独立计算', async () => {
    collectTodayEvents.mockResolvedValue({ now: new Date(), cardEvents: [], customEvents: [] });
    const fireDate = new Date('2026-10-31T16:00:00.000Z');
    collectCardSpendReminderEvents.mockResolvedValue([{ type: 'cap_m_rule_near', refId: 2, fireDate,
      title: '接近上限', body: '核对剩余空间' }]);
    prisma.notifyLog.findUnique.mockResolvedValueOnce({ id: 99 }).mockResolvedValueOnce(null);
    expect(await runDailyReminderJob()).toEqual({ pushed: 1, skipped: 1, failed: 0 });
    expect(prisma.notifyLog.findUnique).toHaveBeenCalledWith({ where: { type_refId_fireDate_channel: {
      type: 'cap_m_rule_full', refId: 2, fireDate, channel: 'bark',
    } } });
    expect(prisma.notifyLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.notifyLog.create.mock.calls[0][0].data.channel).toBe('future-channel');
  });

  it('重要事项按手机独立选择，当天应还与领取用长铃，提前提醒和积分预警不响长铃，失败只释放对应批次', async () => {
    const now = new Date('2026-12-02T00:00:00+08:00');
    const next = new Date('2026-12-03T00:00:00+08:00');
    const base = { body: '模拟数据', fireDate: now };
    collectTodayEvents.mockResolvedValue({ now, cardEvents: [
      { ...base, type: 'card_due', title: '今日还款', refId: 1, dueDate: now },
      { ...base, type: 'card_due', title: '明天还款', refId: 2, dueDate: next },
    ], customEvents: [
      { ...base, type: 'custom', title: '今天到期', refId: 3, targetDate: now },
      { ...base, type: 'custom', title: '提前通知', refId: 4, targetDate: next },
    ] });
    collectMonthlyBenefitReminder.mockResolvedValue([
      { ...base, type: 'reward_claim_up', refId: 5, title: '兑换 UP 金', channelType: 'bark' },
    ]);
    collectPointReminders.mockResolvedValue([
      { ...base, type: 'cap_points_a_微信_near', refId: 0, title: '预警', channelType: 'bark' },
      { ...base, type: 'cap_points_b_微信_full', refId: 0, title: '封顶', channelType: 'bark' },
    ]);
    prisma.notifyLog.findUnique.mockResolvedValue(null);
    resolveNotificationChannels.mockResolvedValue([
      { type: 'bark', deliveryKey: 'one', config: { alarmEvents: ['due', 'custom', 'up', 'points'] } },
      { type: 'bark', deliveryKey: 'two', config: {} },
    ]);
    sendNotificationChannelBatch.mockResolvedValueOnce({ ok: false, error: '模拟失败' });
    expect(await runDailyReminderJob()).toEqual({ pushed: 10, failed: 4, skipped: 0 });
    const calls = sendNotificationChannelBatch.mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[0][1].map((message: { title: string }) => message.title)).toEqual(['今日还款', '今天到期', '兑换 UP 金', '封顶']);
    expect(calls[0][1].every((message: { alarm: boolean }) => message.alarm)).toBe(true);
    expect(calls[1][1].map((message: { title: string }) => message.title)).toEqual(['明天还款', '提前通知', '预警']);
    expect(calls[2][1]).toHaveLength(7);
    expect([...calls[1][1], ...calls[2][1]].some(message => message.alarm)).toBe(false);
    expect(prisma.notifyLog.deleteMany.mock.calls[0][0].where.id.in).toEqual([1, 2, 3, 4]);
  });

  it('每个已启用渠道独立去重并发送', async () => {
    const result = await runDailyReminderJob();

    expect(result).toEqual({ pushed: 2, skipped: 0, failed: 0 });
    expect(prisma.notifyLog.create).toHaveBeenCalledTimes(2);
    expect(prisma.notifyLog.create).toHaveBeenNthCalledWith(1, expect.objectContaining({
      data: expect.objectContaining({ channel: 'bark', status: 'pending' }),
    }));
    expect(prisma.notifyLog.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
      data: expect.objectContaining({ channel: 'future-channel', status: 'pending' }),
    }));
    expect(sendNotificationChannelBatch).toHaveBeenCalledTimes(2);
  });

  it('权益活动只交给 Bark，普通账单保持原有渠道', async () => {
    collectOfferReminderEvents.mockResolvedValue([{
      type: 'offer_expiry', refId: 11, title: '活动到期', body: '活动说明',
      fireDate: new Date('2026-08-25T16:00:00.000Z'), channelType: 'bark',
    }]);
    collectMonthlyBenefitReminder.mockResolvedValue([{
      type: 'monthly_benefits', refId: 1, title: '月度权益进度', body: '信用卡优惠',
      fireDate: new Date('2026-08-30T16:00:00.000Z'), channelType: 'bark',
    }]);
    expect(await runDailyReminderJob()).toEqual({ pushed: 4, skipped: 0, failed: 0 });
    const rows = prisma.notifyLog.create.mock.calls.map(([input]) => [input.data.type, input.data.channel]);
    expect(rows).toEqual([['card_due', 'bark'], ['offer_expiry', 'bark'], ['monthly_benefits', 'bark'], ['card_due', 'future-channel']]);
  });

  it('每两小时仍检查待申请年费并按固定账期日期去重', async () => {
    const fireDate = new Date('2026-07-31T16:00:00.000Z');
    collectAnnualFeeReminderEvents.mockResolvedValue([{
      type: 'annual_fee_apply', refId: 42, fireDate, title: '年费减免待处理', body: '请申请减免',
    }]);
    resolveNotificationChannels.mockResolvedValue([
      { type: 'bark', name: 'Bark', enabled: true, config: {} },
    ]);
    await runSchedulerTick(new Date(2026, 7, 24, 10, 30));
    expect(syncAllEnabledAccounts).not.toHaveBeenCalled();
    expect(collectTodayEvents).not.toHaveBeenCalled();
    expect(collectCardSpendReminderEvents).not.toHaveBeenCalled();
    expect(prisma.notifyLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'annual_fee_apply', refId: 42, fireDate }),
    });
    expect(sendNotificationChannelBatch).toHaveBeenCalledOnce();
  });

  it('月底消费提醒随每日任务走手机渠道，同月不重复下月继续发送', async () => {
    collectTodayEvents.mockResolvedValue({ now: new Date(), cardEvents: [], customEvents: [] });
    resolveNotificationChannels.mockResolvedValue([{ type: 'bark', name: 'Bark', enabled: true, config: {} }]);
    const event = { type: 'annual_fee_spend', refId: 42, fireDate: new Date('2026-10-31T16:00:00.000Z'),
      title: '11月年费减免消费进度', body: '本月账单估算还差 500 元' };
    collectCardSpendReminderEvents.mockResolvedValue([event]);
    const seen = new Set<string>();
    prisma.notifyLog.create.mockImplementation(async ({ data }) => {
      const key = [data.type, data.refId, data.fireDate.toISOString(), data.channel].join('/');
      if (seen.has(key)) throw { code: 'P2002' };
      seen.add(key);
      return { id: seen.size };
    });

    expect(await runDailyReminderJob()).toEqual({ pushed: 1, skipped: 0, failed: 0 });
    expect(sendNotificationChannelBatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'bark' }),
      [{ title: event.title, body: event.body, detail: { category: '年费达标', path: '/use?month=2026-11&cardId=42', action: '查看用卡进度' } }]);
    prisma.notifyLog.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await runDailyReminderJob()).toEqual({ pushed: 0, skipped: 1, failed: 0 });
    collectCardSpendReminderEvents.mockResolvedValue([{ ...event, fireDate: new Date('2026-11-30T16:00:00.000Z') }]);
    expect(await runDailyReminderJob()).toEqual({ pushed: 1, skipped: 0, failed: 0 });
    expect(sendNotificationChannelBatch).toHaveBeenCalledTimes(2);
  });

  it('某个渠道失败只回滚该渠道的预占日志', async () => {
    resolveNotificationChannels.mockResolvedValue([
      { type: 'bark', name: 'Bark', enabled: true, source: 'database', config: { url: 'https://example.test/a' } },
    ]);
    sendNotificationChannelBatch.mockResolvedValue({ ok: false, error: '网络不可用' });

    const result = await runDailyReminderJob();

    expect(result).toEqual({ pushed: 0, skipped: 0, failed: 1 });
    expect(prisma.notifyLog.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: [1] }, status: 'pending', sentAt: expect.any(Date) },
    });
    expect(prisma.notifyLog.updateMany).not.toHaveBeenCalled();
  });

  it('新鲜 pending 被视为其他并发任务持有，不重复发送', async () => {
    resolveNotificationChannels.mockResolvedValue([
      { type: 'bark', name: 'Bark', enabled: true, source: 'database', config: { url: 'https://example.test/a' } },
    ]);
    prisma.notifyLog.create.mockRejectedValue({ code: 'P2002' });
    prisma.notifyLog.updateMany.mockResolvedValue({ count: 0 });

    const result = await runDailyReminderJob();

    expect(result).toEqual({ pushed: 0, skipped: 1, failed: 0 });
    expect(sendNotificationChannelBatch).not.toHaveBeenCalled();
    expect(prisma.notifyLog.findUnique).not.toHaveBeenCalled();
  });

  it('过期 pending 可被原子接管并重新发送', async () => {
    resolveNotificationChannels.mockResolvedValue([
      { type: 'bark', name: 'Bark', enabled: true, source: 'database', config: { url: 'https://example.test/a' } },
    ]);
    prisma.notifyLog.create.mockRejectedValue({ code: 'P2002' });
    prisma.notifyLog.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    prisma.notifyLog.findUnique.mockResolvedValue({ id: 77 });

    const result = await runDailyReminderJob();

    expect(result).toEqual({ pushed: 1, skipped: 0, failed: 0 });
    expect(prisma.notifyLog.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        type: 'card_due',
        refId: -7,
        fireDate: new Date('2026-08-24T00:00:00.000Z'),
        channel: 'bark',
        status: 'pending',
        sentAt: { lte: expect.any(Date) },
      },
      data: { sentAt: expect.any(Date), detail: null },
    });
    expect(sendNotificationChannelBatch).toHaveBeenCalledTimes(1);
    expect(prisma.notifyLog.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: { in: [77] }, status: 'pending', sentAt: expect.any(Date) },
      data: { status: 'sent', detail: null, sentAt: expect.any(Date) },
    });
  });

  it('非唯一键数据库异常会上抛且绝不发送', async () => {
    resolveNotificationChannels.mockResolvedValue([
      { type: 'bark', name: 'Bark', enabled: true, source: 'database', config: { url: 'https://example.test/a' } },
    ]);
    const databaseError = Object.assign(new Error('连接已断开'), { code: 'P1001' });
    prisma.notifyLog.create.mockRejectedValue(databaseError);

    await expect(runDailyReminderJob()).rejects.toBe(databaseError);
    expect(prisma.notifyLog.updateMany).not.toHaveBeenCalled();
    expect(sendNotificationChannelBatch).not.toHaveBeenCalled();
  });

  it('旧 Bark 当天已发送时只跳过旧实例，新增 Bark 独立发送并可失败重试', async () => {
    resolveNotificationChannels.mockResolvedValue([
      { id: 7, type: 'bark', name: '旧手机', deliveryKey: null, enabled: true, config: {} },
      { id: 8, type: 'bark', name: '备用手机', deliveryKey: 'instance:8', enabled: true, config: {} },
    ]);
    prisma.notifyLog.create.mockImplementation(async ({ data }) => {
      if (data.channel === 'bark') throw { code: 'P2002' };
      return { id: 8 };
    });
    prisma.notifyLog.updateMany.mockResolvedValue({ count: 0 });
    sendNotificationChannelBatch.mockResolvedValueOnce({ ok: false });
    expect(await runDailyReminderJob()).toEqual({ pushed: 0, skipped: 1, failed: 1 });
    expect(prisma.notifyLog.deleteMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: { in: [8] } }) }));
    expect(await runDailyReminderJob()).toEqual({ pushed: 1, skipped: 1, failed: 0 });
    expect(sendNotificationChannelBatch.mock.calls.every(([channel]) => channel.id === 8)).toBe(true);
  });
  it('一个实例发送失败后仍继续发送同类型的另一个实例', async () => {
    resolveNotificationChannels.mockResolvedValue([
      { id: 8, type: 'bark', name: '手机甲', deliveryKey: 'instance:8', config: {} },
      { id: 9, type: 'bark', name: '手机乙', deliveryKey: 'instance:9', config: {} },
    ]);
    sendNotificationChannelBatch.mockResolvedValueOnce({ ok: false });
    expect(await runDailyReminderJob()).toEqual({ pushed: 1, failed: 1, skipped: 0 });
    expect(prisma.notifyLog.create.mock.calls.map(([arg]) => arg.data.channel)).toEqual(['instance:8', 'instance:9']);
  });

});
