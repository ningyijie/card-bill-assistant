import { z } from 'zod';
import { ymd } from '../lib/dates';

export const alarmChoices = [
  { value: 'due', label: '信用卡还款日当天' },
  { value: 'returns', label: '消费回款到期及逾期' },
  { value: 'custom', label: '自定义账单与提醒到期当天' },
  { value: 'up', label: '华夏 UP 金兑换' },
  { value: 'tourism', label: '浙商文旅卡领取返现' },
  { value: 'annual', label: '年费出账与减免申请' },
  { value: 'points', label: '渠道积分封顶' },
  { value: 'ceiling', label: '消费奖励封顶' },
  { value: 'offers', label: '收藏活动领取与到期提醒' },
] as const;
type Alarm = typeof alarmChoices[number]['value'];
export const barkAlarms = z.array(z.enum(alarmChoices.map(({ value }) => value))).max(alarmChoices.length);

type Event = { type: string; fireDate: Date; targetDate?: Date | null };

function alarmCategory(event: Event): Alarm | undefined {
  switch (event.type) {
    case 'return_due': return 'returns';
    case 'card_due':
    case 'custom':
      if (!event.targetDate || ymd(event.targetDate) !== ymd(event.fireDate)) return;
      return event.type === 'card_due' ? 'due' : 'custom';
    case 'reward_claim_up': return 'up';
    case 'reward_claim_tourism': return 'tourism';
    case 'annual_fee_apply':
    case 'card_fee': return 'annual';
    case 'offer_claim':
    case 'offer_expiry': return 'offers';
    default:
      if (event.type.startsWith('cap_') && event.type.endsWith('_full')) {
        return event.type.startsWith('cap_points_') ? 'points' : 'ceiling';
      }
  }
}

// 同一台手机的普通通知和长铃分别汇总、预占和重试，沿用原始提醒的去重键。
export function barkBatches<T extends Event>(events: T[], selected: unknown) {
  const alarms = barkAlarms.safeParse(selected).data;
  if (!alarms?.length) return [{ events, alarm: false }];
  const loud: T[] = [];
  const regular: T[] = [];
  for (const event of events) {
    const category = alarmCategory(event);
    if (category && alarms.includes(category)) loud.push(event);
    else regular.push(event);
  }
  return [{ events: loud, alarm: true }, { events: regular, alarm: false }].filter(batch => batch.events.length);
}
