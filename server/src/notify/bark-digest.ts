import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { decrypt, encrypt } from '../lib/crypto';
import { addDays, dayOf, formatCn, periodOf, ymd } from '../lib/dates';
import { ApiError } from '../lib/errors';
import { prisma } from '../lib/prisma';
import type { NotificationMessage } from './types';

type Event = {
  type: string; refId: number; cardId?: number; fireDate: Date; targetDate?: Date | null;
};

// 根据业务事件定位页面，绝不把账单正文、活动入口或外部链接作为跳转目标。
export function barkDetail(event: Event) {
  const { type, refId, fireDate, targetDate } = event;
  if (type === 'nas_brief') return { category: '每日简报', action: '查看今日待办', path: '/' };
  const card = event.cardId ?? Math.abs(refId);
  const use = (id: number, month = periodOf(fireDate)) => '/use?month=' + month + (id ? '&cardId=' + id : '');
  const due = targetDate && ymd(targetDate) === ymd(fireDate);
  if (type === 'return_due') return { category: due ? '今天应回款' : '回款逾期', action: '核对回款', path: '/returns?plan=' + refId };
  if (type === 'card_due' || type === 'card_statement' || type === 'annual_fee_apply') {
    const category = type === 'annual_fee_apply' ? '年费减免' : type === 'card_statement' ? '今日出账'
      : due ? '今天还款' : targetDate ? formatCn(targetDate) + '还款' : '还款';
    return refId > 0 ? { category, action: '查看账单明细', path: '/transactions?billId=' + refId }
      : { category, action: '查看待处理账单', path: '/bills?cardId=' + card };
  }
  if (type === 'custom') return { category: due ? '今天到期' : '自定义提醒', action: '查看今日提醒', path: '/bills?view=today' };
  if (type === 'card_fee') return { category: '年费出账', action: '查看卡片年费', path: '/cards', editSpendCard: card };
  if (type.startsWith('reward_claim_')) {
    return { category: '今日领取', action: '核对上月权益', path: use(card, periodOf(addDays(fireDate, -dayOf(fireDate)))) };
  }
  if (type.startsWith('offer_')) return { category: '收藏活动', action: '查看已收藏', path: '/offers?tab=saved' + (event.cardId ? '&cardId=' + card : '') };
  if (type === 'monthly_benefits') return { category: '月度权益', action: '查看本月权益', path: use(0) };
  if (type.startsWith('cap_wallet_')) return { category: '奖励进度', action: '查看奖励', path: use(card, periodOf(targetDate ?? fireDate)) + '&pane=progress&focus=wallet' };
  if (type.startsWith('cap_expiry_')) return { category: '权益到期', action: '查看权益', path: '/offers?tab=benefits&cardId=' + card };
  if (type.startsWith('cap_points_')) return { category: '渠道积分', action: '查看积分进度', path: use(card) + '&focus=points' };
  return { category: type === 'annual_fee_spend' ? '年费达标' : '消费进度', action: '查看用卡进度', path: use(card) };
}

const ttl = 30 * 24 * 60 * 60 * 1000;

export async function saveBarkDigest(messages: NotificationMessage[]) {
  const id = randomUUID();
  const payload = encrypt(config.encryptionKey, JSON.stringify({ id, items: messages.map(({ title, body, detail }) => ({ title, body, ...detail })) }));
  await prisma.barkDigest.create({ data: { id, payload, createdAt: new Date() } });
  return id;
}

export async function purgeBarkDigests() {
  await prisma.barkDigest.deleteMany({ where: { createdAt: { lte: new Date(Date.now() - ttl) } } });
}

export async function readBarkDigest(id: string) {
  const missing = new ApiError(404, '提醒不存在或已超过 30 天，请到对应页面查看最新进度。');
  const row = await prisma.barkDigest.findUnique({ where: { id } });
  if (!row || row.createdAt.getTime() <= Date.now() - ttl) throw missing;
  try {
    const data = JSON.parse(decrypt(config.encryptionKey, row.payload));
    if (data.id !== id || !Array.isArray(data.items)) throw missing;
    return { sentAt: row.createdAt, items: data.items };
  } catch {
    throw new ApiError(500, '无法读取提醒明细，请检查加密密钥。');
  }
}
