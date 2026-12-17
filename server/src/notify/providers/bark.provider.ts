import { z } from 'zod';
import { alarmChoices, barkAlarms } from '../bark-alarms';
import { fetchNotification, httpFailure, httpUrlSchema, optionalTrimmedString, readJsonObject } from '../provider-utils';
import type {
  NotificationChannelConfig,
  NotificationMessage,
  NotificationProvider,
  NotificationSendResult,
} from '../types';

const barkConfigSchema = z.object({
  url: httpUrlSchema('推送地址格式错误，应形如 https://api.day.app/YourKey', 500),
  detailOrigin: optionalTrimmedString(300).transform((value, ctx) => {
    if (!value) return undefined;
    try {
      const url = new URL(value);
      if (/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value) && !url.username && !url.password) return url.origin;
    } catch { /* 按字段返回错误，不回显输入。 */ }
    ctx.addIssue({ code: 'custom', message: '请只填写小管家访问地址，例如 https://nas.example.com，不含路径、账号或参数' });
    return z.NEVER;
  }),
  group: optionalTrimmedString(100),
  sound: optionalTrimmedString(100),
  alarmEvents: barkAlarms.optional(),
  level: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.enum(['active', 'timeSensitive', 'passive', 'critical'], {
      error: '通知级别无效',
    }).optional(),
  ),
  icon: optionalTrimmedString(1_000).refine((value) => {
    if (!value) return true;
    try {
      return ['http:', 'https:'].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, '通知图标地址格式错误'),
});

interface BarkConfig extends NotificationChannelConfig {
  url: string;
  detailOrigin?: string;
  group?: string;
  sound?: string;
  level?: 'active' | 'timeSensitive' | 'passive' | 'critical';
  icon?: string;
}

const DEFAULT_BARK_ICON = 'https://assets.bark.day.app/card.png';

// Bark 官方 Sounds 目录的内置名称；离线部署也能选择，不在设置页面临时请求外网。
// https://github.com/Finb/Bark/tree/master/Sounds
export const BARK_SOUNDS = [
  ['alarm', '闹钟'], ['anticipate', '期待'], ['bell', '铃铛'], ['birdsong', '鸟鸣'],
  ['bloom', '绽放'], ['calypso', '卡利普索'], ['chime', '钟声'], ['choo', '汽笛'],
  ['descent', '下降'], ['electronic', '电子音'], ['fanfare', '号角齐鸣'], ['glass', '玻璃'],
  ['gotosleep', '入睡'], ['healthnotification', '健康提醒'], ['horn', '喇叭'], ['ladder', '阶梯'],
  ['mailsent', '邮件发出'], ['minuet', '小步舞曲'], ['multiwayinvitation', '多人邀请'], ['newmail', '新邮件'],
  ['newsflash', '快讯'], ['noir', '黑色电影'], ['paymentsuccess', '支付成功'], ['shake', '摇动'],
  ['sherwoodforest', '舍伍德森林'], ['silence', '无声'], ['spell', '咒语'], ['suspense', '悬念'],
  ['telegraph', '电报'], ['tiptoes', '轻步'], ['typewriters', '打字机'], ['update', '更新'],
].map(([value, label]) => ({ value, label: label + ' · ' + value }));

function shorten(text: string, length: number) {
  const chars = Array.from(text);
  return chars.length > length ? chars.slice(0, length - 1).join('') + '…' : text;
}

function formatBark(messages: NotificationMessage[], alarm: boolean, url?: string) {
  const first = messages[0];
  const single = messages.length === 1;
  const title = single ? first.title : (alarm ? '重要提醒' : '今日提醒') + '（' + messages.length + ' 条）';
  const counts = new Map<string, number>();
  for (const { detail } of messages) {
    if (detail) counts.set(detail.category, (counts.get(detail.category) ?? 0) + 1);
  }
  const categories = Array.from(counts, ([name, count]) => count === 1 ? name : name + ' ' + count + ' 项');
  const summary = categories.slice(0, 3).join(' · ') + (categories.length > 3 ? ' 等' : '');
  const subtitle = [summary, url && '点按查看明细'].filter(Boolean).join('  ·  ');
  const lines = (url ? messages.slice(0, 3) : messages).map(({ title, body }, i) => {
    if (single) return url ? shorten(body, 160) : body;
    return (i + 1) + '. ' + (url ? shorten(title, 36) : title) + '\n' +
      (url ? shorten(body.replace(/\s+/g, ' '), 54) : body);
  });
  if (url && messages.length > lines.length) lines.push('另有 ' + (messages.length - lines.length) + ' 条提醒');
  return { title: url ? shorten(title, 80) : title, ...(subtitle ? { subtitle } : {}), body: lines.join('\n\n'), ...(url ? { url } : {}) };
}

async function sendBark(
  config: BarkConfig,
  content: ReturnType<typeof formatBark>,
  group: string,
  alarm: boolean,
): Promise<NotificationSendResult> {
  try {
    const response = await fetchNotification(config.url.replace(/\/+$/, ''), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        ...content,
        group: config.group || group,
        icon: config.icon || DEFAULT_BARK_ICON,
        ...(config.sound ? { sound: config.sound } : {}),
        ...(config.level ? { level: config.level } : {}),
        ...(alarm ? { level: 'critical', sound: 'alarm', call: '1' } : {}),
      }),
    });
    if (!response.ok) return httpFailure(response);
    const result = await readJsonObject(response);
    if (result?.code !== 200) return { ok: false, error: 'Bark 未接受通知，请检查推送地址' };
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: '无法连接通知服务，请检查推送地址或稍后重试',
    };
  }
}

export const barkProvider: NotificationProvider = {
  definition: {
    type: 'bark',
    name: 'Bark',
    description: '向 iPhone 或 iPad 上的 Bark 应用发送系统通知。',
    fields: [
      {
        key: 'url',
        label: '推送地址',
        type: 'url',
        placeholder: 'https://api.day.app/YourKey',
        required: true,
      },
      {
        key: 'detailOrigin',
        label: '小管家访问地址（可选）',
        type: 'text',
        placeholder: 'https://nas.example.com',
        required: false,
      },
      {
        key: 'alarmEvents',
        label: '重要事项响铃',
        type: 'bark-alarms',
        options: [...alarmChoices],
        required: false,
      },
      {
        key: 'group',
        label: '推送分组',
        type: 'text',
        placeholder: '还款提醒',
        required: false,
        advanced: true,
      },
      {
        key: 'sound',
        label: '通知铃声',
        type: 'bark-sound',
        placeholder: '默认铃声',
        options: BARK_SOUNDS,
        required: false,
        advanced: true,
      },
      {
        key: 'level',
        label: '通知级别',
        type: 'select',
        placeholder: '普通通知',
        required: false,
        advanced: true,
        options: [
          { value: 'active', label: '普通通知' },
          { value: 'timeSensitive', label: '时效性通知' },
          { value: 'passive', label: '仅通知列表' },
          { value: 'critical', label: '重要警报' },
        ],
      },
      {
        key: 'icon',
        label: '通知图标',
        type: 'url',
        placeholder: DEFAULT_BARK_ICON,
        description: '填写可公开访问的图片地址，留空使用默认图标。',
        required: false,
        advanced: true,
      },
    ],
  },
  parseConfig(input: unknown): NotificationChannelConfig {
    return barkConfigSchema.parse(input);
  },
  async sendBatch(config, messages, group = '还款提醒') {
    if (messages.length === 0) return { ok: true };
    const parsed = barkConfigSchema.parse(config) as BarkConfig;
    const alarm = messages.every(message => message.alarm === true);
    let url: string | undefined;
    if (parsed.detailOrigin) {
      if (messages[0].preview) url = parsed.detailOrigin + '/notice/test';
      else if (messages.length === 1 && messages[0].detail?.path === '/settings?section=about') url = parsed.detailOrigin + '/settings?section=about';
      else if (messages.every(message => message.detail)) {
        try {
          const { saveBarkDigest } = await import('../bark-digest');
          url = parsed.detailOrigin + '/notice/' + await saveBarkDigest(messages);
        } catch {
          console.error('[Bark] 明细保存失败，继续发送完整提醒');
        }
      }
    }
    return sendBark(parsed, formatBark(messages, alarm, url), group, alarm);
  },
};
