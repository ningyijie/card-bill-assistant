import { prisma } from '../../lib/prisma';
import { funds } from './funds';
import { dayPlan } from '../offers/day-plan';

// 默认关闭。使用现有管理员的 Bark 渠道与每日去重，不向其他渠道广播账户信息。
export async function dailyBrief(now:Date) {
  const enabled=await prisma.appSetting.findFirst({where:{key:{startsWith:'nas.funds.v1.',endsWith:'.brief'},value:'1'}});
  const id=Number(enabled?.key.split('.')[3]);
  if (!id || !Number.isSafeInteger(id)) return [];
  const [f,plan]=await Promise.all([funds(id,now),dayPlan(now).catch(()=>null)]);
  const week=f.days.slice(0,7);
  const money=(n:number)=>'¥'+(n/100).toFixed(2);
  const low=week.find(d=>d.base!==null && d.base<0);
  const short=f.accounts.filter(a=>a.days.slice(0,7).some(d=>d.base!==null&&d.base<0)).length;
  const detail=[
    '7 天内待还 '+money(week.reduce((n,d)=>n+d.out,0))+' · 今日预计回款 '+money(week[0].incoming),
    low && '不含预计回款，按已填余额 '+low.date+' 可能不足，请核对',
    short && short+' 张扣款卡可能不足，请核对快照余额',
    f.unknown && '30 天内另有 '+f.unknown+' 笔未知金额或其他币种',
    f.overdue && '逾期待收 '+money(f.overdue), f.unlinked && f.unlinked+' 笔到账待匹配',
    plan?.claims.length && plan.claims.length+' 项领取待核对',
    plan?.full && plan.full+' 项渠道积分预计封顶',
  ].filter(Boolean);
  return [{type:'nas_brief',refId:id,channelType:'bark',title:low||short?'今日简报 · 留意资金缺口':'今日简报 · 资金与待办',
    body:detail.join('\n'),fireDate:now}];
}
