import { useState } from 'react';
import { Button, Flex, Tag } from 'antd';
import { Link } from 'react-router';
import { cardDisplayLabel, withCardNickname } from '../../lib/cardDisplay';

export type Rule = { limit: number; rate: number; warnAt: number; notify: boolean };
export type ChannelRule = Rule & { channel: string; custom: boolean; preset: boolean };
type Channel = ChannelRule & { earned: number | null;
  amount?: number | null; gap?: number | null;
  remaining: number | null; stage: 'full' | 'near' | 'open' | null };
export type PointGroup = { bank: string; cards: { id: number; bankName: string; displayLast4: string; nickname: string | null }[];
  channels: Channel[] };

const fmt = (n: number) => n.toLocaleString('zh-CN');
export const channelTarget = (rule: Rule) => '封顶约 ¥' + fmt(Math.ceil(rule.limit * 100 / Math.round(rule.rate * 100)));
export const label = ({ bank, cards }: Pick<PointGroup, 'bank' | 'cards'>) => cards.length === 1 ? cardDisplayLabel(cards[0])
  : bank + ' · ' + cards.map((card) => withCardNickname(card.displayLast4, card.nickname)).join('、') + ' 合计';

export function ChannelPoints({ groups, channels, current, focus = false }: {
  focus?: boolean;
  groups: PointGroup[]; channels: string[]; current: boolean;
}) {
  const [expanded, setExpanded] = useState(focus);
  if (!groups.length || !channels.length) return null;
  const rows = groups.flatMap((group) => group.channels.map((row) => ({
    group, row, urgent: row.stage === 'full' || row.stage === 'near', ratio: row.earned === null ? -1 : row.earned / row.limit,
  }))).sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.ratio - a.ratio);
  const visible = expanded ? rows : rows.filter(({ row, urgent }, index) => urgent || (index < 3 && row.earned !== null));
  return <section className="monthly-panel monthly-points" aria-label="渠道积分" style={{ order: focus || (current && rows[0]?.urgent) ? -1 : 0 }}>
    <Flex wrap gap={8} justify="space-between" align="center">
      <h3>渠道积分</h3>
      <Link to={'/cards?tab=points&cardId=' + (rows[0]?.group ?? groups[0]).cards[0].id}>积分与奖励规则</Link>
    </Flex>
    {!visible.length && <span className="monthly-secondary">{rows.length
      ? '本月暂无可识别的渠道消费，可展开查看已设置的上限。' : '可按支付渠道设置每月积分上限和预警比例。'}</span>}
    {visible.map(({ group, row }) => {
      const cardId = group.cards[0].id;
      const { channel, earned, remaining, limit, stage } = row;
      return <article className="monthly-point" key={cardId + channel}>
        <Flex wrap gap={6} align="center">
          <strong>{channel}</strong>
          {stage === 'full' ? <Tag color="red">{current ? '预计封顶' : '预计已封顶'}</Tag>
            : stage === 'near' && <Tag color="orange">接近上限</Tag>}
          {!row.notify && <Tag>提醒已关</Tag>}
          <Link style={{ marginInlineStart: 'auto' }} aria-label={'调整' + label(group) + channel + '上限'}
            to={'/cards?tab=points&cardId=' + cardId + '&channel=' + encodeURIComponent(channel)}>查看规则</Link>
        </Flex>
        {current && stage === 'full' && <div>建议换其他银行或支付渠道，同组换卡不重置上限。</div>}
        <div className="monthly-secondary">{label(group)}
          {group.bank === '建设银行' && channel === '微信' && !row.custom && ' · 个人参考上限'}
          {' · ' + channelTarget(row)}
        </div>
        {row.amount != null && <div>本月渠道消费 ¥{fmt(row.amount)}
          {row.gap != null && row.gap > 0 && <strong> · 还差约 ¥{fmt(row.gap)}</strong>}</div>}
        {earned === null ? <span>暂无明细 · 上限 {fmt(limit)} 分</span> : <div className="monthly-spend" data-stage={stage}>
          <Flex wrap justify="space-between" gap={4}>
            <span>估算 {fmt(earned)} / {fmt(limit)} 分</span>
            {remaining !== null && <strong>剩余 {fmt(remaining)} 分</strong>}
          </Flex>
          <progress aria-label={group.bank + channel + '积分进度'} value={earned} max={limit} />
        </div>}
      </article>;
    })}
    {(expanded || rows.length > visible.length) && <Button size="small" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? '收起渠道' : '查看全部 ' + rows.length + ' 项上限'}
    </Button>}
    {rows.length > 0 && <div className="monthly-secondary">
      同银行、同持卡人合计，未填持卡人时按单卡计算。按自然月可识别的人民币交易估算，未计银行总上限及部分商户限制。手机提醒需启用 Bark。
    </div>}
  </section>;
}
