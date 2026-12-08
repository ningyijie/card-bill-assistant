import { z } from 'zod';
import { config } from '../../config';
import { decrypt, encrypt } from '../../lib/crypto';
import { addDays, shanghaiMidnight, ymd } from '../../lib/dates';
import { prisma } from '../../lib/prisma';
import { withTransactionRetry } from '../../parsers/pipeline';
import { recognizeOfferScreenshot } from '../bills/screenshot-upload';
import { findCardProduct } from './card-product-sources';
import { articleAddress } from './community-offers';
import type { RewardCard } from './compare';
import { commonOfferMerchants } from './intent';
import { knownOfferMerchants, rewardCards, saveOfferInTransaction } from './service';
import { boundedOfferBytes, boundedOfferDocument } from './sources';
import { noteDate, xiaohongshuDrafts } from './xiaohongshu-offers';

const sourceKey = 'apify-xiaohongshu';
const tokenKey = 'offerApifyToken';
const scheduleKey = 'offerApifySchedule';
const draftPrefix = 'apify-xhs:';
const apiOrigin = 'https://api.apify.com';
const actorPath = '/v2/acts/hyperbach~xiaohongshu-scraper/run-sync-get-dataset-items';
const freeMonthlyUsd = 5;
const runMaxUsd = 0.10;
const notesPerKeyword = 2;

const usageSchema = z.object({ data: z.object({ totalUsageCreditsUsdAfterVolumeDiscount: z.number().nonnegative() }) });
const noteSchema = z.object({
  record_type: z.literal('note'), status: z.literal('ok'),
  title: z.string().nullish(), description: z.string().nullish(), url: z.string().nullish(),
  publishedAt: z.string().nullish(), publishedTimestamp: z.number().nullish(),
  images: z.array(z.object({ url: z.string().nullish() })).nullish(),
});
type Note = z.infer<typeof noteSchema>;

export const apifySettings = z.object({ token: z.string().trim()
  .regex(/^apify_api_[a-zA-Z0-9_-]{10,160}$/, '请输入 Apify API Token').nullable() });
export const apifySchedule = z.strictObject({
  enabled: z.boolean(),
  intervalDays: z.number().int().min(1).max(30),
  maxNotes: z.number().int().min(5).max(20),
});
type ApifySchedule = z.infer<typeof apifySchedule>;
const defaultSchedule: ApifySchedule = { enabled: true, intervalDays: 3, maxNotes: 10 };

const credential = () => prisma.appSetting.findUnique({ where: { key: tokenKey } });
const scheduleRecord = (db: Pick<typeof prisma, 'appSetting'> = prisma) =>
  db.appSetting.findUnique({ where: { key: scheduleKey } });

function readSchedule(record: { value: string } | null): ApifySchedule {
  if (!record) return defaultSchedule;
  try {
    return apifySchedule.parse(JSON.parse(record.value));
  } catch {
    return { ...defaultSchedule, enabled: false };
  }
}

export async function hasApifySource() {
  const [token, schedule] = await Promise.all([credential(), scheduleRecord()]);
  return Boolean(token?.value || schedule);
}

export async function saveApifySchedule(schedule: ApifySchedule) {
  const value = JSON.stringify(schedule);
  await prisma.appSetting.upsert({ where: { key: scheduleKey }, create: { key: scheduleKey, value }, update: { value } });
}

function nextEligible(lastAttempt: Date | null | undefined, schedule: ApifySchedule) {
  return lastAttempt ? addDays(lastAttempt, schedule.intervalDays) : null;
}

function nextScheduled(now: Date, eligible: Date | null) {
  const earliest = eligible && eligible > now ? eligible : now;
  const slot = new Date(shanghaiMidnight(earliest).getTime() + config.reminderHour * 3_600_000);
  return slot < earliest ? addDays(slot, 1) : slot;
}

export async function apifyStatus(now = new Date()) {
  const [token, record, state, drafts] = await Promise.all([
    credential(), scheduleRecord(), prisma.rewardSource.findUnique({ where: { key: sourceKey } }),
    prisma.rewardOffer.count({ where: { review: 'draft', sourceKey: { startsWith: draftPrefix } } }),
  ]);
  const configured = Boolean(token?.value);
  const schedule = readSchedule(record);
  const eligible = nextEligible(state?.lastAttempt, schedule);
  const waiting = eligible !== null && eligible > now;
  return { configured, schedule, drafts, lastAttempt: state?.lastAttempt ?? null, lastSuccess: state?.lastSuccess ?? null,
    canRun: configured && schedule.enabled && !waiting, nextEligibleAt: schedule.enabled && waiting ? eligible : null,
    nextScheduledAt: configured && schedule.enabled ? nextScheduled(now, eligible) : null, error: state?.error ?? null };
}

export async function setApifyToken({ token }: z.infer<typeof apifySettings>) {
  if (token === null) {
    await saveApifySchedule({ ...readSchedule(await scheduleRecord()), enabled: false });
    await prisma.appSetting.deleteMany({ where: { key: tokenKey } });
    return;
  }
  const value = Buffer.from(encrypt(config.encryptionKey, token)).toString('base64');
  await prisma.appSetting.upsert({ where: { key: tokenKey }, create: { key: tokenKey, value }, update: { value } });
}

export function apifyKeywords(cards: RewardCard[], today: string, schedule: Pick<ApifySchedule, 'intervalDays' | 'maxNotes'>) {
  const names = cards.flatMap(({ bankName, profile }) => {
    if (!/^[\p{Script=Han}]{2,24}银行$/u.test(bankName)) return [];
    const product = findCardProduct(bankName, profile.product)?.name;
    return [
      ...(product ? [product + ' 权益 优惠'] : []),
      bankName === '中信银行' ? '中信精彩365 信用卡 优惠' : bankName + '信用卡 优惠',
    ];
  });
  const all = [...new Set(names)].sort();
  const size = Math.ceil(schedule.maxNotes / notesPerKeyword);
  if (all.length <= size) return all;
  const offset = Math.floor(Date.parse(today) / (schedule.intervalDays * 86_400_000)) * size % all.length;
  return [...all.slice(offset), ...all.slice(0, offset)].slice(0, size);
}

async function requestApify(path: string, token: string, input?: Record<string, unknown>) {
  const response = await fetch(apiOrigin + path, {
    method: input ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(input ? 110_000 : 8_000),
    body: input && JSON.stringify(input),
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', ...(input && { 'Content-Type': 'application/json' }) },
  });
  if (!response.ok) {
    await response.body?.cancel();
    if ([401, 403].includes(response.status)) throw new ApifySyncError('Apify 密钥不可用，请确认它具有读取本月用量和运行 Actor 的权限。');
    if (response.status === 402) throw new ApifySyncError('Apify 的额度或计费限制阻止了运行。');
    if (response.status === 429) throw new ApifySyncError('Apify 请求频率受限，下次同步前将继续等待设定间隔。');
    throw new ApifySyncError(input ? 'Apify 未返回本次搜索结果。' : '无法核验 Apify 本月用量，已暂停搜索。');
  }
  return JSON.parse(await boundedOfferDocument(response, input ? 4_000_000 : 500_000)) as unknown;
}

class ApifySyncError extends Error {}

async function checkBudget(token: string) {
  const data = await requestApify('/v2/users/me/usage/monthly', token).catch((error: unknown) => {
    if (error instanceof ApifySyncError) throw error;
    throw new ApifySyncError('无法核验 Apify 本月用量，已暂停搜索。');
  });
  const usage = usageSchema.safeParse(data);
  if (!usage.success) throw new ApifySyncError('无法核验 Apify 本月用量，已暂停搜索。');
  if (usage.data.data.totalUsageCreditsUsdAfterVolumeDiscount + runMaxUsd > freeMonthlyUsd - 0.10) {
    throw new ApifySyncError('Apify 本月免费额度即将耗尽，已暂停搜索。');
  }
}

async function getNotes(token: string, keywords: string[], maxNotes: number) {
  const input = { channels: [], keywords, maxResults: notesPerKeyword, maxItems: maxNotes,
    enrichNoteDetails: true, includeComments: false };
  const query = new URLSearchParams({ maxTotalChargeUsd: runMaxUsd.toFixed(2), timeout: '90' });
  const result = await requestApify(actorPath + '?' + query, token, input);
  if (!Array.isArray(result)) throw new ApifySyncError('Apify 返回的数据格式不正确。');
  const notes: Note[] = [];
  const seen = new Set<string>();
  for (const value of result.slice(0, 64)) {
    const parsed = noteSchema.safeParse(value);
    if (!parsed.success) continue;
    const note = parsed.data;
    const identity = JSON.stringify([note.title, note.description, note.publishedTimestamp,
      note.images?.[0]?.url?.split('/').at(-1)]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    notes.push(note);
  }
  return notes.slice(0, maxNotes);
}

export function apifyImageUrl(raw: string) {
  if (!URL.canParse(raw) || raw.length > 1200) return;
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname.endsWith('.xhscdn.com')
    || url.username || url.password || url.port) return;
  url.protocol = 'https:';
  url.hash = '';
  return url.href;
}

async function imageText(url: string) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8_000),
    headers: { Accept: 'image/jpeg, image/png' } });
  if (!response.ok || !/^image\/(?:jpeg|png)(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    throw new Error('小红书配图暂不可读。');
  }
  return recognizeOfferScreenshot(await boundedOfferBytes(response, 5_000_000));
}

async function collectDrafts(notes: Note[], cards: RewardCard[], merchants: string[], today: string) {
  const imagesPerRun = Math.min(24, notes.length * 2);
  const images = notes.map((note) => [...new Set((note.images ?? []).slice(0, 6)
    .flatMap(({ url }) => url ? apifyImageUrl(url) ?? [] : []))].slice(0, 3));
  const texts = notes.map((): string[] => []);
  const cache = new Map<string, string>();
  let errors = 0;
  // 先处理每篇的首图，再补后续图片。OCR 串行运行，控制 NAS 的资源消耗。
  for (let index = 0; index < 3 && cache.size < imagesPerRun; index++) {
    for (const [noteIndex, group] of images.entries()) {
      const url = group[index];
      if (!url || cache.size >= imagesPerRun) continue;
      if (!cache.has(url)) {
        let text = '';
        try { text = (await imageText(url)).trim().slice(0, 3_500); } catch { /* 正文仍可用 */ }
        if (!text) errors++;
        cache.set(url, text);
      }
      const text = cache.get(url);
      if (text) texts[noteIndex].push(text);
    }
  }
  const drafts = notes.flatMap((note, index) => xiaohongshuDrafts({
    url: note.url ? articleAddress('xiaohongshu', note.url)?.url.href : undefined,
    title: note.title?.trim().slice(0, 120) || '小红书笔记',
    text: [note.description?.trim().slice(0, 5_000), ...texts[index]].filter(Boolean).join('\n'),
    postedOn: noteDate(note.publishedAt, note.publishedTimestamp),
  }, cards, merchants, today));
  return { drafts: [...new Map(drafts.map((draft) => [draft.fingerprint, draft])).values()], images: cache.size, errors };
}

type SyncResult = { notes: number; images: number; updated: number; duplicates: number; warning: string | null };
const empty = { notes: 0, images: 0, updated: 0, duplicates: 0, warning: null };

let running: Promise<SyncResult> | undefined;
export function refreshApifyXiaohongshu(manual = false, now = new Date()) {
  running ??= runOnce(manual, now).finally(() => { running = undefined; });
  return running;
}

async function runOnce(manual: boolean, now: Date): Promise<SyncResult> {
  const [stored, record, state] = await Promise.all([
    credential(), scheduleRecord(), prisma.rewardSource.findUnique({ where: { key: sourceKey } }),
  ]);
  if (!stored?.value) return { ...empty, warning: manual ? '请先保存 Apify API Token。' : null };
  const schedule = readSchedule(record);
  const paused = { ...empty, warning: manual ? '小红书同步已暂停。' : null };
  const waiting = (eligible: Date | null) => eligible !== null && eligible > now;
  const waitResult = { ...empty, warning: manual ? '还未到下次同步时间，手动和自动同步共用间隔。' : null };
  if (!schedule.enabled) return paused;
  if (waiting(nextEligible(state?.lastAttempt, schedule))) return waitResult;
  const cards = await rewardCards();
  const today = ymd(now);
  const keywords = apifyKeywords(cards, today, schedule);
  if (!keywords.length) return { ...empty, warning: manual ? '暂无可搜索的启用信用卡。' : null };
  try {
    const token = decrypt(config.encryptionKey, Buffer.from(stored.value, 'base64'));
    const started = await withTransactionRetry(() => prisma.$transaction(async (tx) => {
      const [latest, current] = await Promise.all([
        tx.rewardSource.findUnique({ where: { key: sourceKey } }), scheduleRecord(tx),
      ]);
      const effective = readSchedule(current);
      if (!effective.enabled) return 'paused';
      if (current?.value !== record?.value || waiting(nextEligible(latest?.lastAttempt, effective))) return 'wait';
      await tx.rewardSource.upsert({ where: { key: sourceKey }, create: { key: sourceKey, enabled: true, lastAttempt: now },
        update: { lastAttempt: now } });
      return 'started';
    }, { isolationLevel: 'Serializable' }));
    if (started === 'paused') return paused;
    if (started === 'wait') return waitResult;
    await checkBudget(token);
    const current = await scheduleRecord();
    if (!readSchedule(current).enabled) return paused;
    if (current?.value !== record?.value) return waitResult;
    const notes = await getNotes(token, keywords, schedule.maxNotes);
    const merchants = [...new Set([...await knownOfferMerchants(), ...commonOfferMerchants])];
    const { drafts, images, errors } = await collectDrafts(notes, cards, merchants, today);
    let updated = 0;
    let duplicates = 0;
    for (const { rule, fingerprint } of drafts) {
      const key = draftPrefix + fingerprint;
      const created = await withTransactionRetry(() => prisma.$transaction(async (tx) => {
        if (await tx.rewardOffer.findUnique({ where: { sourceKey: key }, select: { id: true } })) return false;
        await saveOfferInTransaction(tx, rule, 'draft', undefined, { sourceKey: key, fingerprint });
        return true;
      }, { isolationLevel: 'Serializable' }));
      if (created) updated++;
      else duplicates++;
    }
    const warning = errors ? errors + ' 张配图未能识别，已处理可读内容。' : null;
    await prisma.rewardSource.update({ where: { key: sourceKey }, data: { lastSuccess: now, error: warning } });
    return { notes: notes.length, images, updated, duplicates, warning };
  } catch (error) {
    const warning = error instanceof ApifySyncError ? error.message : '小红书同步未完成，请检查 Apify 密钥和网络。';
    await prisma.rewardSource.upsert({ where: { key: sourceKey }, create: { key: sourceKey, enabled: true, error: warning },
      update: { error: warning } });
    return { ...empty, warning };
  }
}
