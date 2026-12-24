import { useState } from 'react';
import { Tag } from 'antd';

type Scenario = {
  label: string; rate: string; target: number; gap: number; earned: number; cap: number;
};
export type RewardProgress = {
  name: string; amount: number; cap: number; earned: number; unit: string; unknown: boolean;
  reference?: boolean; reviewId?: number; annual?: boolean;
  goal?: {
    target?: number; gap?: number; note?: string; countLeft?: number; switchHint?: string; basis?: string;
    scenarios?: Scenario[]; preferred?: number;
  };
};
const fmt = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const money = (n: number) => '¥' + fmt(n);

export function RewardTarget({ line, rules, current }: { line: RewardProgress; rules: boolean; current: boolean }) {
  const { goal, reference, unknown, amount, unit } = line;
  const [choice, choose] = useState<number>();
  const examples = goal?.scenarios ?? [];
  const index = choice ?? goal?.preferred ?? 0;
  const sample = reference ? examples[index] : undefined;
  const { cap, earned } = sample ?? line;
  const target = sample?.target ?? goal?.target;
  const gap = sample?.gap ?? goal?.gap;
  const exhausted = !reference && cap === 0 && target === 0;
  const full = !reference && !unknown && earned >= cap;
  const hasCount = !!goal?.countLeft;
  const byMonth = !!goal?.basis;
  const cell = (item: Scenario, i: number) => {
    const title = item.label + (byMonth ? i % 2 ? '生日月' : '普通月' : '');
    const content = <><b>{money(item.target)}</b><small>{item.rate}{byMonth && ' 倍'}</small></>;
    return reference ? <button key={i} type="button" aria-label={title + ' ' + money(item.target)}
      aria-pressed={index === i} onClick={() => choose(i)}>{content}</button> : <span key={i}>{content}</span>;
  };
  const table = examples.length > 0 && <div className="wl-scenarios" data-month={byMonth}>
    {byMonth && <div><small>月日均资产</small><small>普通月</small><small>生日月</small></div>}
    {examples.map((v, i) => byMonth && i % 2 ? null :
      <div key={v.label}><span>{v.label}</span>{cell(v, i)}{byMonth && cell(examples[i + 1], i + 1)}</div>)}
  </div>;
  return <>
    {reference && <small><Tag color="blue">参考试算</Tag>{sample
      ? sample.label + (byMonth ? index % 2 ? ' · 生日月' : ' · 普通月' : '') + ' · 可切换'
      : '待确认渠道'} · 不触发提醒</small>}
    {reference && goal?.basis && <small>{goal.basis}</small>}
    {exhausted ? <strong>预计年度额度已用完，本月无剩余额度</strong> :
      target != null && <div className="wl-target">
        <div><small>{line.annual ? '本年' : '本月'}封顶消费参考</small><b>{money(target)}</b></div>
        {!unknown && gap != null && <div>
          <small>{gap > 0 ? '距封顶约' : '金额进度'}</small>
          <b>{gap > 0 ? money(gap) : hasCount ? '金额已够' : reference ? '按此档已够' : '已达到'}</b>
        </div>}
      </div>}
    {!exhausted && !(reference && !sample) && <>
      <div className="wl-numbers">
        {unknown ? <span>暂无消费明细</span> : <span>消费 {money(amount)}</span>}
        <b>{unknown ? '上限 ' : '预计 ' + fmt(earned) + ' / '}{fmt(cap)} {unit}</b>
        {full && <Tag>已封顶</Tag>}
      </div>
      {!unknown && <progress aria-label={line.name + '进度'} max={cap || 1} value={earned} />}
    </>}
    {full && current && <strong>{goal?.switchHint ?? '此项奖励已封顶，后续消费可考虑换卡。'}</strong>}
    {hasCount && !unknown && <strong>笔数还差 {goal?.countLeft} 笔</strong>}
    {goal?.note && (examples.length > 0 && (!reference || !rules)
      ? <details><summary>查看各档封顶参考</summary>{table}<small>{goal.note}</small></details>
      : <>{table}<small>{goal.note}</small></>)}
  </>;
}
