import { createHash } from 'node:crypto';
import { prisma } from '../../lib/prisma';
import { addDays, daysBetween, fromYmd, lastDayOfMonth, periodOf, today, ymd } from '../../lib/dates';
import { unbilledScreenshotFilter } from '../bills/screenshot-reconcile';
import { estimatedCents } from '../bills/card-spend-tracking';
import { pointChannel, loadChannelPoints } from './channel-points';
import { readCardProfile } from './rules';
import { cardIssuerKey } from './card-product-name';
import { findCardProduct } from './card-product-sources';
import { visibleOfficialProfile } from './official-card-sync';
import { previewDraft, rewardDrafts } from './reward-suggestions';
import { customReward, customTarget, inNewCustomerPeriod, upGroup, yue, type Tx } from './portfolio-engine';
import { spendTarget, upTargets, yueTargets, type Goal } from './reward-targets';
import { holderKey, rewardConditions } from './reward-conditions';
import { emptyBook, lastPersonalMonth, loadBooks, parameters, services } from './portfolio-store';

const guides: Record<string, string> = {
  'citic-yue': '按自然月分段计分。奖励次月底前补入，封顶后仍有基础分。',
  'hxb-up':
    '微信、支付宝、云闪付线上合格消费累计成长金。名下 UP 卡合计满 10 笔，次月 2 日起兑换，到账起 6 个自然月内有效。请核对实际余额。',
  'hxb-youxiang':
    '核对年费版本。官网列有 5 万积分抵扣或连续 6 个账单月每期计积分消费满 5,000 元、第 7 期返还。请检查原有自然月设置。',
  'hxb-safari':
    '华彩生活 → 高端专区 → Safari 卡预约。机场和高铁共享额度。核对首年优惠、积分抵扣期限及境外返现报名状态。',
  'czb-tourism': '笔数和返现金额分别统计，微信、支付宝合格消费累计 1%，次月 10 日核对领取。与红利卡共用上限。',
  'czb-ces': '2026 年 9 月起指定渠道 15 元积 1 里程，月限 2,000。2026 年限 40,000，2027 年起年限 20,000。请核对计里程渠道。',
  'abc-airline': '请在掌银核实航司、卡等级和快捷支付报名状态。每月 5 日、20 日核对里程自动转换及余分。',
  'abc-zunran': '主卡积分抵年费根据卡组织区分，银联、Visa、万事达与美国运通不同，请在掌银核对。',
  'cib-travel': '指定时间进件核发的 900 元层级主卡，核卡月起 12 个自然月内线上消费满 8 万元可减免年费，需核对资格。',
};
guides['cib-health'] = guides['cib-travel'];
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 18);
type Line = {
  key: string;
  ids: number[];
  name: string;
  unit: string;
  earned: number;
  cap: number;
  detail: string;
  amount: number;
  delta: number;
  trialIds?: number[];
  worth?: number;
  date?: string;
  url?: string;
  note?: string;
  alert: boolean;
  warn: number;
  unknown: boolean;
  annual?: boolean;
  goal?: Goal;
  reference?: boolean;
  reviewId?: number;
};
const money = (n: number) => Math.round(n * 100) / 100;
const sum = (rs: Tx[]) =>
  Math.max(
    0,
    rs.reduce((n, r) => n + r.cents, 0),
  ) / 100;
export async function portfolio(month: string, plan = 0, channel = '', now = today(), selected?: number, activity = false) {
  const last = month + '-' + lastDayOfMonth(+month.slice(0, 4), +month.slice(5));
  const date = last < ymd(now) ? last : ymd(now);
  const next = periodOf(addDays(fromYmd(last), 1));
  const [cards, books, groups] = await Promise.all([
    prisma.card.findMany({
      where: { hidden: false, status: 'active' },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        bankName: true,
        businessRole: true,
        holderName: true,
        nickname: true,
        displayLast4: true,
        rewardProfile: true,
        officialProfile: true,
      },
    }),
    loadBooks(),
    plan ? loadChannelPoints(month, now) : [],
  ]);
  const records = cards.map((c) => {
    const profile = readCardProfile(c.rewardProfile),
      raw = profile.product || c.nickname || '';
    const product = findCardProduct(c.bankName, raw);
    const bank = cardIssuerKey(c.bankName);
    const book = books.get(c.id) ?? emptyBook();
    const last = lastPersonalMonth(book, month);
    const checked = last && book.checked[last];
    const holder = holderKey(c.holderName);
    const changed = checked && checked.holder !== holder;
    const p = changed ? parameters(emptyBook(), month) : parameters(book, month, last);
    return {
      id: c.id,
      bank,
      role: c.businessRole,
      owner: hash(JSON.stringify([bank, holder || c.id])),
      raw,
      profile,
      product,
      book,
      p,
      holder,
      saved: (last ?? '') + ':' + (checked ? checked.at : 0),
      names: [profile.product || '', c.nickname || ''],
      label: bank + ' · ' + (c.nickname || profile.product || '待补卡种') + ' ' + c.displayLast4,
      official: visibleOfficialProfile(c),
    };
  });
  const held = records.map(c => {
    const conditions = rewardConditions(c, records, c.product?.id, c.names);
    const profile = c.official;
    const drafts = !plan && (profile.status === 'ready' || profile.status === 'needs_review')
      ? rewardDrafts(profile.rewardClauses ?? [], month) : [];
    return { ...c, ...conditions, tier: conditions.p.tier, drafts };
  });
  const annual = held.some(
    (c) => Object.values(c.book.extra).some((x) => x.cycle === 'year') || c.product?.id === 'czb-ces' ||
      c.drafts.some(d => d.rule.cycle === 'year'),
  );
  const jan = month.slice(0,4)+'-01-01';
  const since = ymd(addDays(fromYmd(date),-89));
  const rows = held.length
    ? await prisma.billTransaction.findMany({
        where: {
          cardId: { in: held.map((c) => c.id) },
          currency: 'CNY',
          screenshotExcluded: false,
          transactionDate: {
            gte: activity ? fromYmd(since<jan?since:jan) : fromYmd((annual ? month.slice(0, 4) + '-01' : month) + '-01'),
            lt: addDays(fromYmd(date), 1),
          },
          OR: [{ billId: { not: null } }, { statementMailLog: { bills: { some: {} } } }, unbilledScreenshotFilter],
        },
        select: { cardId: true, description: true, amount: true, transactionDate: true },
      })
    : [];
  const history: Tx[] = rows.flatMap((r) => {
    const cents = estimatedCents({ description: r.description, amount: Number(r.amount) });
    return cents && r.cardId && r.transactionDate
      ? [{ id: r.cardId, day: ymd(r.transactionDate), channel: pointChannel(r.description), cents }]
      : [];
  });
  const all = activity ? history.filter(t=>t.day>=jan) : history;
  const monthly = all.filter((t) => t.day.startsWith(month));
  const lines: Line[] = [];
  const seen = new Set<string>();
  const people = held.map((c) => {
    const { book, product, p, profile, id, bank, official, raw } = c;
    const own = monthly.filter((t) => t.id === id);
    const family = held.filter((h) => h.owner === c.owner);
    const planned = { id, cents: Math.round(plan * 100), channel, day: date };
    const needs: string[] = [];
    function add(
      key: string,
      members: typeof held,
      tx: Tx[],
      line: Omit<Line, 'key' | 'ids' | 'alert' | 'warn' | 'unknown'>,
    ) {
      const uid = hash(key + ':' + members.map((m) => m.id).join(','));
      if (seen.has(uid)) return;
      seen.add(uid);
      lines.push({
        ...line,
        key: uid,
        ids: members.map((m) => m.id),
        alert: !line.reference && p.alert,
        warn: p.warn,
        unknown: !tx.some((t) => t.cents > 0),
      });
    }
    if (product?.id === 'citic-yue') {
      const members = family.filter((m) => m.product?.id === 'citic-yue');
      const tx = monthly.filter((t) => members.some((m) => m.id === t.id));
      const settings = members.filter(m => m.p.limit && m.p.birthday && (m.p.assets || inNewCustomerPeriod(m.p, month)))
        .sort((a, b) => b.saved.localeCompare(a.saved))[0]?.p ?? p;
      const a = yue(tx, settings, month),
        b = yue([...tx, planned], settings, month);
      if (!a || !b) {
        const missing = [!p.limit && '固定额度', !p.birthday && '生日月',
          !p.assets && !inNewCustomerPeriod(p, month) && '日均资产档'].filter(Boolean);
        needs.push('待核对 · ' + missing.join('、'));
        if (!plan) {
          const sample = members.find(m => m.p.limit) ?? c;
          add('yue', members, tx, {
            name: '悦卡奖励积分', unit: '分', amount: sum(tx), earned: 0, delta: 0, cap: 0,
            reference: true, goal: yueTargets(tx, sample.p, month), reviewId: sample.id,
            url: 'https://creditcard.ecitic.com/h5/info/220510/index.html',
            detail: '按计积分交易估算，封顶后仍有基础分。',
          });
        }
      } else
        add('yue', members, tx, {
          name: '悦卡奖励积分',
          goal: yueTargets(tx, settings, month),
          unit: '分',
          earned: a.earned,
          cap: a.cap,
          amount: a.amount,
          delta: b.total - a.total,
          worth: profile.valuePer1000Points,
          url: 'https://creditcard.ecitic.com/h5/info/220510/index.html',
          detail:
            (a.birthday ? '生日月 · ' : '') +
            '当前 ' +
            a.rate +
            ' 倍 · 基础 ' +
            a.base +
            ' 分 · 合计 ' +
            a.total +
            ' 分' + (a.gap ? '' : ' · 后续仅享基础 1 倍'),
        });
    }
    if (bank === '中信银行' && month >= '2026-06' && month <= '2026-12') {
      const members = family.filter((h) => h.role !== 'supplementary' && !/公务卡|蓝卡/.test(h.raw));
      const tx = monthly.filter((t) => members.some((m) => m.id === t.id));
      const n = (v: number) => [1999, 3999, 9999].filter((k) => v >= k).length;
      const value = sum(tx),
        earned = n(value);
      if (members.some((m) => m.id === id))
        add('365', members, tx, {
          name: '精彩365 · 主卡客户合计',
          goal: spendTarget(9999, value),
          unit: '档',
          earned,
          cap: 3,
          amount: value,
          delta: n(value + plan) - earned,
          date: next + '-05',
          url: 'https://creditcard.ecitic.com/jieshao/jieshao09.html',
          detail:
            '1,999 / 3,999 / 9,999 元各 1 次 · ' +
            (earned < 3 ? '距下一档 ¥' + money([1999, 3999, 9999][earned] - value) : '三档均已达到') +
            ' · 次月 5 日到期，核对主附卡及交易资格',
        });
    }
    if (product?.id === 'hxb-up') {
      const members = family.filter((h) => h.product?.id === 'hxb-up');
      const tx = monthly.filter((t) => members.some((m) => m.id === t.id));
      const pending = members.find(m => !m.tier);
      if (pending) {
        needs.push('待核对 UP 等级 · ' + members.filter(m => !m.tier).map(m => m.label).join('、'));
        if (!plan) add('up', members, tx, {
          name: 'UP 成长金', unit: 'UP金', earned: 0, cap: 0, delta: 0, reference: true, reviewId: pending.id,
          amount: sum(tx.filter(t => ['微信', '支付宝', '云闪付'].includes(t.channel ?? ''))),
          goal: upTargets(members, tx), url: product.url,
          detail: '合计 ' + tx.filter(t => t.cents > 0).length + '/10 笔 · 满 10 笔后次月可兑换',
        });
      } else {
        const tiers = members.map((m) => ({ id: m.id, white: m.tier === 'white' }));
        const a = upGroup(tiers, tx);
        const best = members
          .filter((m) => !selected || !members.some((h) => h.id === selected) || m.id === selected)
          .map((m) => ({ id: m.id, delta: upGroup(tiers, [...tx, { ...planned, id: m.id }]).earned - a.earned }))
          .sort((x, y) => y.delta - x.delta)[0];
        add('up', members, tx, {
          name: 'UP 成长金',
          goal: upTargets(members, tx),
          unit: 'UP金',
          earned: a.earned,
          cap: a.cap,
          amount: a.amount,
          delta: money(best.delta),
          trialIds: [best.id],
          worth: profile.valuePer1000UpGold,
          date: next + '-02',
          url: product.url,
          detail:
            '合计 ' +
            a.count +
            '/10 笔 · ' +
            (a.count < 10 ? '还差 ' + (10 - a.count) + ' 笔' : '次月 2 日可核对兑换') +
            ' · 月兑上限 ' +
            a.redeem +
            '，以余额为准' +
            (plan && members.length > 1 ? ' · 试算按 ' + members.find((m) => m.id === best.id)?.label : ''),
        });
      }
    }
    if (bank === '浙商银行' && (product?.id === 'czb-tourism' || /^(浙商银行|浙商)?红利(信用)?卡$/.test(raw))) {
      const members = family.filter(
        (h) => h.product?.id === 'czb-tourism' || /^(浙商银行|浙商)?红利(信用)?卡$/.test(h.raw),
      );
      const tx = monthly.filter((t) => members.some((m) => m.id === t.id));
      const spend = sum(tx.filter((t) => ['微信', '支付宝'].includes(t.channel ?? '')));
      const cap = members.some((m) => m.p.installment) ? 200 : 100;
      const earned = Math.min(cap, money(spend / 100));
      add('tourism', members, tx, {
        name: '文旅 / 红利立减金',
        goal: { ...spendTarget(cap * 100, spend), note: '每月共享 100 元上限，分期达标当月 200 元。对应渠道消费约 10,000 / 20,000 元。',
          switchHint: '立减金已达共享上限，核对各卡兑换笔数后可换卡。' },
        unit: '元',
        amount: spend,
        earned,
        cap,
        date: next + '-10',
        delta: ['微信', '支付宝'].includes(channel) ? money(Math.min(cap, money((spend + plan) / 100)) - earned) : 0,
        url: 'https://www.czbank.com/cn/pub_info/important_notice/202511/t20251114_128066.shtml',
        detail:
          '微信、支付宝 1% · 兑换资格逐卡核对（激活首月例外）' +
          members
            .map(
              (m) => ' ' + m.label.slice(-4) + ' ' + tx.filter((t) => t.id === m.id && t.cents > 0).length + '/10 笔',
            )
            .join(''),
      });
    }
    if (product?.id === 'czb-ces' && month >= '2026-09') {
      const yearCap = month.startsWith('2026') ? 40000 : 20000;
      if (!p.milesChannel) {
        needs.push('请确认东航里程适用的支付渠道');
        if (!plan) add('miles', [c], [], {
          name: '东方万里行', unit: '里程', earned: 0, cap: 2000, amount: 0, delta: 0,
          reference: true, reviewId: id, url: product.url, goal: { target: 30000 },
          detail: '指定渠道 15 元积 1 里程，月限 2,000，年限 ' + yearCap + '。确认渠道后按年度剩余额度试算。',
        });
      } else {
        const members = family.filter((m) => m.product?.id === product.id && m.p.milesChannel);
        const tx = all.filter((t) => members.some((m) => m.id === t.id && t.channel === m.p.milesChannel));
        const miles = (v: number) => Math.min(2000, Math.floor(v / 15));
        const prior = Array.from({ length: +month.slice(5) - 1 }, (_, i) => {
          const m = month.slice(0, 5) + String(i + 1).padStart(2, '0');
          const amount = sum(tx.filter((t) => t.day.startsWith(m)));
          return m < '2026-09' ? Math.min(4000, Math.floor(amount / 12)) : miles(amount);
        }).reduce((a, b) => a + b, 0);
        const current = tx.filter((t) => t.day.startsWith(month)),
          amount = sum(current);
        const cap = Math.max(0, Math.min(2000, yearCap - prior));
        const earned = Math.min(cap, miles(amount));
        add('miles', members, current, {
          name: '东方万里行',
          goal: { ...spendTarget(cap * 15, amount), switchHint: '里程已达上限，可换用其他卡。' },
          amount,
          earned,
          cap,
          unit: '里程',
          trialIds: members.filter(m=>m.p.milesChannel===channel).map(m=>m.id),
          url: product.url,
          delta: members.some((m) => (!selected || m.id === selected) && m.p.milesChannel === channel)
            ? Math.min(cap, miles(amount + plan)) - earned
            : 0,
          detail:
            '指定渠道 15:1 · 仅按已确认渠道估算 · 年内约 ' +
            (prior + earned) +
            ' / ' + yearCap,
        });
      }
    }
    for (const [key, r] of Object.entries(book.extra)) {
      const members = r.scope === 'owner' ? family : [c];
      const year = r.cycle === 'year';
      if (r.starts > date || (r.ends && r.ends < (year ? month.slice(0, 4) + '-01' : month) + '-01')) continue;
      const tx = (year ? all : monthly).filter((t) => members.some((m) => m.id === t.id));
      const a = customReward(tx, r),
        b = customReward([...tx, planned], r);
      const target = customTarget(r);
      add('extra' + key, members, tx, {
        name: r.name,
        goal: { ...(target != null ? spendTarget(target, a.earned >= r.cap ? target : a.amount) : {}),
          countLeft: Math.max(0, r.count - a.count),
          note: '自定义 · 每' + (r.per ?? 1) + '元 ' + r.rate + r.unit + r.tiers.map(s => '，超过 ' + s.from + ' 元部分每元 ' + s.rate + r.unit).join('') },
        amount: a.amount,
        earned: a.earned,
        cap: r.cap,
        unit: r.unit,
        delta: money(b.earned - a.earned),
        worth: r.value,
        annual: year,
        detail:
          (year ? '本年' : '本月') +
          ' · ' +
          (r.channels.join(' / ') || '全部渠道') +
          ' · ' +
          a.count +
          ' 笔 · ' +
          (a.qualified ? '已满足门槛' : '最低消费 ' + r.minimum + ' 元，至少 ' + r.count + ' 笔'),
      });
    }
    if (
      !product &&
      raw &&
      !('rewardClauses' in official && official.rewardClauses?.length) &&
      !Object.keys(book.extra).length
    )
      needs.push('尚未核实专属奖励，请补充官网链接或添加规则');
    if (!product && !raw) needs.push('编辑卡片，填写卡产品名称');
    const info = 'url' in official ? official : undefined;
    const suggestions = c.drafts.flatMap(draft => {
      const { rule } = draft;
      if ((product?.id === 'citic-yue' && rule.unit === '积分') ||
          (product?.id === 'czb-ces' && rule.unit === '里程') ||
          ((product?.id === 'czb-tourism' || (bank === '浙商银行' && raw.includes('红利'))) && rule.unit === '元')) return [];
      const saved = family.some(m => Object.values(m.book.extra).some(r =>
        (m.id === id || r.scope === 'owner') && (!r.ends || r.ends >= month + '-01') &&
        (r.name === rule.name || (r.unit === rule.unit && (!rule.cycle || r.cycle === rule.cycle) &&
          r.channels.length === rule.channels.length && r.channels.every(ch => rule.channels.includes(ch))))));
      if (saved) return [];
      const tx = (rule.cycle === 'year' ? all : monthly).filter(t =>
        rule.scope === 'owner' ? family.some(m => m.id === t.id) : t.id === id);
      return [previewDraft(draft, tx)];
    });
    return {
      id,
      ...(activity ? {
        purchases90:history.filter(t=>t.id===id && t.day>=since && t.cents>0).length,
        spendYtd:all.filter(t=>t.id===id).reduce((sum,t)=>sum+t.cents,0),
      }:{}),
      label: c.label,
      code: product?.id,
      title: info?.title || product?.name || raw,
      url: info?.url || product?.url,
      clauses: info?.rewardClauses ?? [],
      suggestions,
      guide: guides[product?.id ?? ''],
      p,
      sources: c.sources,
      conflicts: c.conflicts,
      canShare: !!c.holder,
      needs,
      status: official.status,
      message: official.message,
      fee: info?.annualFeeDetail,
      points: profile.points,
      upGold: profile.upGold,
      services: services(book, product?.id, date),
      assets: book.asset,
      rules: book.extra,
      references:
        product?.offers
          .filter((x) => (!x.endsOn || x.endsOn >= date) && (!x.startsOn || x.startsOn <= date))
          .map((x) => ({ title: x.title, entry: x.entry })) ?? [],
    };
  });
  for (const group of groups)
    for (const r of group.channels) {
      if (channel !== r.channel) continue;
      const ids = group.cards.map((c) => c.id);
      const earned = r.earned ?? 0;
      lines.push({
        key: hash(group.key + channel),
        ids,
        name: group.bank + ' · ' + channel + '渠道积分',
        amount: sum(monthly.filter((t) => ids.includes(t.id) && t.channel === channel)),
        earned,
        cap: r.limit,
        goal: { target: Math.ceil(r.limit * 100 / Math.round(r.rate * 100)), gap: r.gap ?? undefined,
          switchHint: '该渠道积分已达上限，可换用其他银行或渠道。' },
        unit: '分',
        delta: Math.min(
          r.limit - earned,
          group.bank === '建设银行' ? Math.round(plan * r.rate) : Math.floor(plan * r.rate),
        ),
        unknown: r.earned === null,
        detail: '按渠道规则估算，同组换卡不重置上限',
        warn: r.warnAt,
        alert: false,
      });
    }
  return { cards: people, lines, date };
}

export async function portfolioReminders(now = today()) {
  const month = periodOf(now);
  const { cards, lines } = await portfolio(month, 0, '', now);
  const events = lines.flatMap((l) => {
    if (l.reference || !l.alert || l.unknown || !l.cap || l.earned * 100 < l.warn * l.cap) return [];
    const full = l.earned >= l.cap;
    return [
      {
        type: 'cap_wallet_' + l.key + (full ? '_full' : '_near'),
        refId: 0,
        cardId: l.ids[0],
        targetDate: now,
        fireDate: fromYmd((l.annual ? month.slice(0, 4) + '-01' : month) + '-01'),
        channelType: 'bark' as const,
        title: l.name + (full ? ' · 预计已封顶' : ' · 接近上限'),
        body:
          cards
            .filter((c) => l.ids.includes(c.id))
            .map((c) => c.label)
            .join('、') +
          '\n估算 ' +
          l.earned +
          ' / ' +
          l.cap +
          l.unit +
          ' · ' +
          l.detail +
          (full ? '\n' + (l.goal?.switchHint ?? '此项奖励已封顶，后续消费可考虑换卡。')
            : l.goal?.gap != null ? '\n距封顶约 ¥' + l.goal.gap : ''),
      },
    ];
  });
  for (const c of cards) {
    if (!c.p.alert) continue;
    for (const [key, a] of [
      ...Object.entries(c.assets),
      ...c.services
        .filter((q) => q.active)
        .map((q) => [q.key, { expires: q.end, balance: q.remaining, name: q.name }] as const),
    ]) {
      if (!a.expires || a.balance <= 0) continue;
      const fireDate = fromYmd(a.expires);
      const days = daysBetween(now, fireDate);
      if (days >= 0 && days <= 3)
        events.push({
          type: 'cap_expiry_' + hash(c.id + key),
          cardId: c.id,
          refId: 0,
          fireDate,
          targetDate: fireDate,
          channelType: 'bark',
          title: c.label + ' · ' + a.name + '即将到期',
          body: a.expires + ' 到期，剩余 ' + a.balance + '，请核对使用。',
        });
    }
  }
  return events;
}
