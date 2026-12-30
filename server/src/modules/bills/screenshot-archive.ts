import { randomUUID } from 'node:crypto';
import { prisma } from '../../lib/prisma';
import type { BillEvent } from './screenshot-log';

// 只存白名单诊断。使用已有配置表，不修改上游表结构。末尾的点隔离账号 1 和 10。
const prefix = (owner: number) => 'nas.ocr.v1.' + owner + '.';
const eventKey = (key: string) => key.slice(0, key.lastIndexOf('.'));

export const billArchive = {
  async append(owner: number, event: BillEvent) {
    const base = prefix(owner);
    const id = base + event.time + '-' + randomUUID();
    // AppSetting.value 仅有 191 个字符，分段和清理在同一事务内完成。
    const parts = JSON.stringify(event).match(/[\s\S]{1,180}/gu)!;
    await prisma.$transaction(async tx => {
      await tx.appSetting.createMany({ data: parts.map((value, i) =>
        ({ key: id + '.' + String(i).padStart(3, '0'), value })) });
      const keys = await tx.appSetting.findMany({
        where: { key: { startsWith: base } }, select: { key: true }, orderBy: { key: 'desc' },
      });
      const seen = new Set<string>();
      const old = keys.filter(row => seen.add(eventKey(row.key)).size > 50);
      if (old.length) await tx.appSetting.deleteMany({ where: { key: { in: old.map(row => row.key) } } });
    });
  },
  async read(owner: number) {
    const rows = await prisma.appSetting.findMany({
      where: { key: { startsWith: prefix(owner) } }, orderBy: { key: 'asc' },
    });
    const entries = new Map<string, string>();
    for (const { key, value } of rows) {
      const id = eventKey(key);
      entries.set(id, (entries.get(id) ?? '') + value);
    }
    return [...entries.values()].reverse();
  },
};
