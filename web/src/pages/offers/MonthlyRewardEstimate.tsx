import { Flex } from 'antd';
import { displayDate } from '../../lib/displayDate';
import { formatMoney } from '../../lib/money';
import type { Benefit } from './MonthlyProgress';

type UpTier = {
  tier: '金卡' | '白金卡'; rate: number; cap: number; redeemCap: number; earned: number; spendRemaining: number;
};
export type MonthlyReward = { spend: number | null; availableOn: string } & (
  | { kind: 'tourism'; spendRemaining: number | null }
  | { kind: 'up'; tiers: UpTier[] }
);

export function MonthlyRewardEstimate({ benefit, current }: { benefit: Benefit; current: boolean }) {
  const { reward, progress, cashback } = benefit;
  if (!reward || !progress) return null;
  const count = progress.bank ?? progress.estimate;
  const met = count != null && count >= progress.goal;
  const date = displayDate(reward.availableOn);
  const channels = reward.kind === 'up' ? '微信、支付宝、云闪付' : '微信、支付宝';
  const gap = current ? '距封顶还差' : '距封顶差';
  const missed = !current && !met && count != null;
  const unknownTier = reward.kind === 'up' && reward.tiers.length > 1 &&
    <span className="monthly-secondary">卡等级未指定，两档仅供对照。请在卡产品名称填写「华夏 UP 金卡」或「华夏 UP 白金卡」。</span>;
  if (reward.spend == null) return <div className="monthly-reward monthly-secondary">
    暂无可识别的{channels}消费，无法估算{reward.kind === 'up' ? ' UP 金' : '返现'}。
    {unknownTier}
  </div>;

  if (reward.kind === 'tourism' && cashback && cashback.cap != null && reward.spendRemaining != null) {
    const target = cashback.cap * 100 / cashback.rate;
    return <div className="monthly-reward">
      <Flex wrap gap={6} align="center" justify="space-between">
        <span>{channels}消费 {formatMoney(reward.spend)} / {formatMoney(target)}</span>
        {reward.spendRemaining > 0 ? <strong>{gap} {formatMoney(reward.spendRemaining)}</strong>
          : <strong className="monthly-met">预计已封顶</strong>}
      </Flex>
      <progress aria-label="返现封顶消费进度" value={Math.min(reward.spend, target)} max={target} />
      <Flex wrap gap={6} align="center" justify="space-between">
        <span>{met ? '预计可领' : missed ? '笔数不足，按金额估算' : '满 10 笔后预计可领'} <strong>{formatMoney(cashback.earned)}</strong></span>
        <span className="monthly-secondary">{cashback.rate}% · 不分期上限 {formatMoney(cashback.cap)}{!missed && ` · ${date}起领取`}</span>
      </Flex>
    </div>;
  }
  if (reward.kind !== 'up') return null;
  return <div className="monthly-reward">
    <span>{channels}消费 {formatMoney(reward.spend)}</span>
    {reward.tiers.map(({ tier, rate, earned, cap, redeemCap, spendRemaining }) => <div key={tier}>
      <Flex wrap gap={6} align="center" justify="space-between">
        <span>{tier} {rate}% · 预计累计 <strong>{earned.toFixed(2)}</strong> / {cap} UP 金</span>
        {spendRemaining > 0 ? <strong>{gap}约 {formatMoney(spendRemaining)} 消费</strong>
          : <strong className="monthly-met">预计已封顶</strong>}
      </Flex>
      <progress aria-label={tier + ' UP 金累计进度'} value={earned} max={cap} />
      <span className="monthly-secondary">{missed ? '本卡笔数不足，请核实兑换资格' : `${met ? '预计' : '满 10 笔后，'}${date}起可兑换`} · 月上限 {redeemCap} UP 金，以可用余额为准</span>
    </div>)}
    {unknownTier}
  </div>;
}
