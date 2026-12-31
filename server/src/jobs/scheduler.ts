import cron from 'node-cron';
import type { ScheduledTask } from 'node-cron';
import { prisma } from '../lib/prisma';
import { config } from '../config';
import { today } from '../lib/dates';
import { collectAnnualFeeReminderEvents, collectCardSpendReminderEvents, collectTodayEvents } from '../modules/reminders/reminder.engine';
import { syncAllEnabledAccounts } from '../modules/email/email.service';
import { resolveNotificationChannels, sendNotificationChannelBatch } from '../notify/notification.service';
import { getUpgradeRuntimeState, isUpgradeBusinessBlocked } from '../modules/upgrades/upgrade.runtime';
import { runUpgradeReminderCheck } from '../modules/upgrades/upgrade-reminder';
import { collectOfferReminderEvents } from '../modules/offers/reminders';
import { collectMonthlyBenefitReminder } from '../modules/offers/monthly-benefits';
import { collectPointReminders } from '../modules/offers/channel-points';
import { collectReturnReminders } from '../modules/returns/ledger';
import { dailyBrief } from '../modules/returns/brief';
import { syncReturnBills } from '../modules/returns/rules';
import { barkBatches } from '../notify/bark-alarms';
import { barkDetail, purgeBarkDigests } from '../notify/bark-digest';
import type { NotificationMessage } from '../notify/types';
import { portfolioReminders } from '../modules/offers/portfolio';
import { initializeHeldSources, refreshEnabledOfferSources } from '../modules/offers/sources';
import { refreshOfficialCards } from '../modules/offers/official-card-sync';
import { refreshCommunityDaily } from '../modules/offers/community-daily';
import { refreshApifyXiaohongshu } from '../modules/offers/apify-xiaohongshu';
import { refreshWechatFeed } from '../modules/offers/wechat-source';
import { refreshWereadCollection } from '../modules/offers/wechat-weread-collection';
import { runOccurrenceJob, waitForOccurrenceJob } from './occurrence-job';

/** pending 发送预占的租约；进程中断后超过该时长可由下一次任务原子接管。 */
const NOTIFY_PENDING_LEASE_MS = 15 * 60 * 1000;
let scheduledTask: ScheduledTask | null = null;
const activeScheduledRuns = new Set<Promise<unknown>>();

function trackScheduledRun(run: () => Promise<unknown>): void {
  const promise = run();
  activeScheduledRuns.add(promise);
  void promise.then(() => activeScheduledRuns.delete(promise), () => activeScheduledRuns.delete(promise));
}

function isUniqueConstraintError(error: unknown): error is { code: 'P2002' } {
  return typeof error === 'object' && error != null && 'code' in error && error.code === 'P2002';
}

/**
 * 每日提醒任务：
 * 1. 先同步所有启用邮箱（保证账单最新）
 * 2. 计算今日应提醒事件
 * 3. 对每个已启用通知渠道，按 NotifyLog(type, refId, fireDate, channel) 独立去重并发送
 */
export async function runDailyReminderJob(): Promise<{ pushed: number; skipped: number; failed: number }> {
  if (isUpgradeBusinessBlocked()) return { pushed: 0, skipped: 0, failed: 0 };
  await syncAllEnabledAccounts().catch((err) => {
    console.error('[job] 提醒前邮箱同步失败（继续用已有数据计算提醒）:', err);
  });
  if (isUpgradeBusinessBlocked()) return { pushed: 0, skipped: 0, failed: 0 };

  await runOccurrenceJob(new Date(), { force: true });
  if (isUpgradeBusinessBlocked()) return { pushed: 0, skipped: 0, failed: 0 };
  await syncReturnBills();
  if (isUpgradeBusinessBlocked()) return { pushed: 0, skipped: 0, failed: 0 };
  const [{ now, cardEvents, customEvents }, annualFeeEvents, spendEvents, offerEvents, monthlyBenefitEvents, pointEvents, returnDue] = await Promise.all([
    collectTodayEvents(),
    collectAnnualFeeReminderEvents(),
    collectCardSpendReminderEvents().catch(() => {
      console.error('[job] 本次消费达标提醒读取失败');
      return [];
    }),
    collectOfferReminderEvents().catch(() => {
      console.error('[job] 本次活动提醒读取失败');
      return [];
    }),
    collectMonthlyBenefitReminder().catch(() => {
      console.error('[job] 本次月度权益提醒读取失败');
      return [];
    }),
    pointReminders(),
    collectReturnReminders().catch(() => {
      console.error('[job] 本次回款提醒读取失败');
      return [];
    }),
  ]);
  const brief = await dailyBrief(now).catch(() => { console.error('[job] 简报暂不可用，继续原提醒'); return []; });
  if (isUpgradeBusinessBlocked()) return { pushed: 0, skipped: 0, failed: 0 };
  const result = await sendReminderEvents([
    ...brief,
    ...cardEvents.map((e) => ({
      type: e.type,
      refId: e.refId,
      cardId: e.cardId,
      bark: e.barkBody ? { title: e.bankName + '（' + e.cardLast4 + '） · ' + e.title, body: e.barkBody } : undefined,
      title: e.title,
      body: e.body,
      fireDate: now,
      targetDate: e.dueDate,
    })),
    ...customEvents.map((e) => ({ type: e.type, refId: e.refId, title: e.title, body: e.body, fireDate: now, targetDate: e.targetDate })),
    ...annualFeeEvents,
    ...spendEvents,
    ...offerEvents,
    ...monthlyBenefitEvents,
    ...pointEvents,
    ...returnDue,
  ]);
  if (!isUpgradeBusinessBlocked()) {
    await purgeBarkDigests().catch(() => console.error('[job] 清理过期提醒明细失败'));
  }
  return result;
}

async function pointReminders() {
  const wallet = await portfolioReminders().catch(() => {
    console.error('[job] 持卡权益提醒计算失败');
    return [];
  });
  const points = await collectPointReminders().catch(() => {
    console.error('[job] 渠道积分提醒计算失败');
    return [];
  });
  return [...points, ...wallet];
}

// 手动同步、确认截图及核对后按需执行，不增加定时轮询。升级期间由下一轮日常提醒补查。
export async function checkRewardCeilings() {
  if (isUpgradeBusinessBlocked()) return;
  const [spend, points] = await Promise.all([collectCardSpendReminderEvents(today(), true), pointReminders()]);
  const events = [...spend, ...points];
  if (events.length && !isUpgradeBusinessBlocked()) await sendReminderEvents(events);
}

interface ReminderDelivery {
  type: string;
  refId: number;
  cardId?: number;
  bark?: Pick<NotificationMessage, 'title' | 'body'>;
  title: string;
  body: string;
  fireDate: Date;
  targetDate?: Date | null;
  channelType?: string;
}

async function sendReminderEvents(all: ReminderDelivery[]): Promise<{ pushed: number; skipped: number; failed: number }> {
  const result = { pushed: 0, skipped: 0, failed: 0 };
  if (all.length === 0) {
    console.log('[job] 今日无待提醒事项');
    return result;
  }

  const channels = await resolveNotificationChannels();
  if (channels.length === 0) {
    result.skipped = all.length;
    console.log('[job] 未配置已启用的通知渠道，今日提醒已跳过');
    return result;
  }

  const batches = channels.flatMap(channel => {
    const events = all.filter(event => !event.channelType || event.channelType === channel.type);
    const parts = channel.type === 'bark' ? barkBatches(events, channel.config?.alarmEvents) : [{ events, alarm: false }];
    return parts.map(part => ({ ...part, channel }));
  });
  for (const { channel, events, alarm } of batches) {
    const deliveryKey = channel.deliveryKey ?? channel.type;
    const leaseAt = new Date();
    const staleBefore = new Date(leaseAt.getTime() - NOTIFY_PENDING_LEASE_MS);
    const toSend: NotificationMessage[] = [];
    const enqueue = (event: ReminderDelivery) => {
      const message = { title: event.title, body: event.body };
      toSend.push(channel.type === 'bark' ? { ...(event.bark ?? message), detail: barkDetail(event) } : message);
    };
    const pendingLogIds: number[] = [];
    for (const event of events) {
      try {
        // 首次同步直接越过两条线只发到顶，退款回落后也不补发过期的预警。
        if (event.type.startsWith('cap_') && event.type.endsWith('_near')) {
          const full = await prisma.notifyLog.findUnique({ where: { type_refId_fireDate_channel: {
            type: event.type.replace(/_near$/, '_full'), refId: event.refId, fireDate: event.fireDate, channel: deliveryKey,
          } } });
          if (full) { result.skipped++; continue; }
        }
        const log = await prisma.notifyLog.create({
          data: {
            type: event.type,
            refId: event.refId,
            fireDate: event.fireDate,
            channel: deliveryKey,
            status: 'pending',
            sentAt: leaseAt,
          },
        });
        pendingLogIds.push(log.id);
        enqueue(event);
      } catch (error) {
        // 只有 P2002 才表示同一事件已被其他任务预占；其余数据库异常必须上抛，不能误报为已发送。
        if (!isUniqueConstraintError(error)) throw error;

        // pending 超出租约说明上次进程可能在发送前中断。带旧时间条件原子接管，避免正常并发重复发送。
        const reclaimed = await prisma.notifyLog.updateMany({
          where: {
            type: event.type,
            refId: event.refId,
            fireDate: event.fireDate,
            channel: deliveryKey,
            status: 'pending',
            sentAt: { lte: staleBefore },
          },
          data: { sentAt: leaseAt, detail: null },
        });
        if (reclaimed.count === 0) {
          result.skipped++;
          continue;
        }

        const log = await prisma.notifyLog.findUnique({
          where: {
            type_refId_fireDate_channel: {
              type: event.type,
              refId: event.refId,
              fireDate: event.fireDate,
              channel: deliveryKey,
            },
          },
          select: { id: true },
        });
        if (!log) throw new Error('通知发送预占记录在接管后不存在');
        pendingLogIds.push(log.id);
        enqueue(event);
      }
    }

    if (toSend.length === 0) continue;
    const sent = await sendNotificationChannelBatch(channel, alarm ? toSend.map(message => ({ ...message, alarm: true })) : toSend);
    if (sent.ok) {
      await prisma.notifyLog.updateMany({
        where: { id: { in: pendingLogIds }, status: 'pending', sentAt: leaseAt },
        data: { status: 'sent', detail: null, sentAt: new Date() },
      });
      result.pushed += toSend.length;
      console.log(`[job] 已通过 ${channel.name} 发送 ${toSend.length} 条提醒`);
    } else {
      // 发送失败即移除本轮预占日志，让下一次任务能够重试。
      await prisma.notifyLog.deleteMany({
        where: { id: { in: pendingLogIds }, status: 'pending', sentAt: leaseAt },
      });
      result.failed += toSend.length;
      console.error(`[job] 通知渠道 ${channel.name} 发送失败:`, sent.error);
    }
  }
  return result;
}

/** 统一调度入口：定时器一直运行，升级分支处理完即返回，不进入日常业务。 */
export async function runSchedulerTick(now: Date = new Date()): Promise<void> {
  const { mode } = getUpgradeRuntimeState();
  if (isUpgradeBusinessBlocked()) {
    if (mode === 'required_wait') await runUpgradeReminderCheck();
    return;
  }

  // 邮箱每天随整点提醒同步一次。年费检查保留原来的两小时频率。
  if (now.getMinutes() === 0) {
    const weread = refreshWereadCollection(false, now).catch(() => console.error('[job] 本次微信读书同步失败'));
    if (now.getHours() !== config.reminderHour) {
      await weread;
      return;
    }
    await Promise.all([
      runDailyReminderJob(),
      import('../routes/nas-update.routes').then(m => m.checkNasDaily()).catch(() => console.error('[job] NAS 版本检查未完成')),
      refreshEnabledOfferSources().catch(() => console.error('[job] 本次活动来源同步失败')),
      refreshOfficialCards().catch(() => console.error('[job] 本次卡片官网资料同步失败')),
      refreshCommunityDaily(false, now).catch(() => console.error('[job] 本次社区优惠同步失败')),
      refreshApifyXiaohongshu(false, now).catch(() => console.error('[job] 本次小红书同步失败')),
      refreshWechatFeed().catch(() => console.error('[job] 本次 WeRSS 同步失败')),
      weread,
    ]);
  } else if (now.getMinutes() === 30 && now.getHours() % 2 === 0) {
    const annualFeeEvents = await collectAnnualFeeReminderEvents();
    if (annualFeeEvents.length > 0) await sendReminderEvents(annualFeeEvents);
  }
}

/** 每十分钟对齐钟表检查。上一轮拉信仍在进行时，期次任务也能按自己的时刻运行。 */
export function startScheduler(): void {
  if (scheduledTask) return;
  setTimeout(() => {
    if (!scheduledTask || isUpgradeBusinessBlocked()) return;
    trackScheduledRun(async () => {
      await initializeHeldSources().catch(() => console.error('[job] 首次持卡权益补全失败'));
      if (!isUpgradeBusinessBlocked()) await refreshOfficialCards().catch(() => console.error('[job] 官网补全失败'));
    });
  }, 30000).unref();
  scheduledTask = cron.schedule('*/10 * * * *', () => {
    void runOccurrenceJob();
    if (activeScheduledRuns.size > 0) return;
    trackScheduledRun(() => runSchedulerTick().catch(() => console.error('[cron] 调度检查失败，将在后续调度中重试')));
  }, { timezone: 'Asia/Shanghai' });
  console.log(`[cron] 调度器已启动：每十分钟检查，零点生成期次，每日 ${config.reminderHour}:00 邮箱同步和提醒推送，每 2 小时检查年费`);
}

/** 先切换升级状态阻止新业务，再等待已进入的同步/推送收尾，保留定时器运行。 */
export async function waitForScheduledJobs(): Promise<void> {
  await Promise.allSettled([...activeScheduledRuns, waitForOccurrenceJob()]);
}

/** 仅在进程退出时释放定时器。 */
export async function stopScheduler(): Promise<void> {
  if (scheduledTask) await scheduledTask.destroy();
  scheduledTask = null;
  await waitForScheduledJobs();
}

export function isSchedulerStarted(): boolean {
  return scheduledTask !== null;
}

/** 手动触发一次今日提醒（管理接口用，幂等） */
export async function triggerDailyReminderNow() {
  return runDailyReminderJob();
}

export function todayAnchor(): Date {
  return today();
}
