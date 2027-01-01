import { useFunds } from './Funds';
import type { Book } from './CardValue';
import type { Summary } from './SpendSummary';
import { useState } from 'react';
import { Alert, App, Button, Card, Flex, Select, Spin, Tag } from 'antd';
import { Link } from 'react-router';
import { Page } from '../components/Layout';
import NasUpdate from '../components/NasUpdate';
import { useResource } from '../lib/useResource';
import { displayDate } from '../lib/displayDate';
import { useLastMailboxSync } from '../historyGate';
import { api } from '../api/client';
import './workspace.css';

type Source = { enabled: boolean; lastSuccess: string | null; error: string | null };
const when = (time?: string | null) => time ? displayDate(time, { time: true }) : '暂无成功记录';
function summary(items?: Source[]) {
  if (!items) return '读取中';
  const active = items.filter(s => s.enabled);
  const failures = active.filter(s => s.error);
  return active.length ? active.length + ' 个启用 · ' + (failures.length ? failures.length + ' 个异常' :
    '最近成功 ' + when(active.map(s => s.lastSuccess || '').sort().at(-1))) : '未启用';
}

function Models() {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const { data, error, loading, refresh } = useResource<{ enabled: boolean; model?: string; models: string[] }>('/api/offers/models');
  async function save(model: string | null) {
    setBusy(true);
    try {
      await api.put('/api/offers/models', { model });
      await refresh();
      message.success('已更新优惠分析模型');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '保存失败');
    } finally { setBusy(false); }
  }
  return <Card size="small" title="优惠分析 · Ollama" extra={<Button size="small" loading={loading} onClick={refresh}>检查连接</Button>}>
    {error ? <Alert title={error} type="warning" /> : !data ? <Spin /> : !data.enabled ?
      <span>未配置。可在部署环境设置 OFFERS_OLLAMA_URL 和 OFFERS_OLLAMA_MODEL，内置 OCR 不受影响。</span> :
      <Flex vertical gap={10}>
        <div>仅用于优惠问答和文章整理。切换模型不影响截图识别。</div>
        <Flex wrap gap={8}>
          <Select aria-label="优惠分析模型" style={{ width: 250, maxWidth: '100%' }} value={data.model} disabled={busy}
            options={data.models.map(value => ({ value, label: value }))} onChange={save} />
          <Button disabled={busy} onClick={() => save(null)}>恢复部署默认</Button>
        </Flex>
      </Flex>}
  </Card>;
}

export default function DataCenter() {
  const funds=useFunds();
  const f=funds.info;
  const portfolio=useResource<Book>('/api/offers/portfolio');
  const summaryState=useResource<Summary>('/api/returns/spending?summary=1');
  const cards=portfolio.data?.cards??[];
  const checks:[number,string,string][]=[
    [f?.accounts.filter(a=>!a.time||Date.now()-Date.parse(a.time)>86400000).length??0,'张储蓄卡未校准或余额超过一天','/cards?tab=debit'],
    [f?.unassigned??0,'笔未来扣款未关联账户','/cards?tab=debit'],
    [f?.unknown??0,'笔金额待核对或非人民币账单','/bills'],
    [f?.noDetails??0,'笔本月账单缺明细','/bills?view=history'],
    [f?.unlinked??0,'笔到账未匹配','/returns?view=pending'],
    [f?.noAccount??0,'笔待收未标记收款卡','/returns?view=open'],
    [summaryState.data?.trend?.at(-1)?.pending??0,'笔消费待核对','/spending?filter=pending'],
    [cards.filter(c=>c.needs?.length).length,'张卡奖励条件待补充','/cards?tab=points'],
  ];
  const mail = useLastMailboxSync();
  const sites = useResource<Source[]>('/api/offers/sources');
  const wechat = useResource<{ authorized: boolean; accounts: Source[] }>('/api/offers/weread-collection');
  const community = useResource<Source>('/api/offers/community/daily');
  const red = useResource<Source & { configured: boolean; schedule: { enabled: boolean } }>('/api/offers/community/apify');
  const log = useResource<{ time: string; status: string }[]>('/api/bill-images/logs/recent');
  const last = log.data?.[0];
  const rows = [
    ['账单邮箱', when(mail), '/email'],
    ['银行官网', sites.error || summary(sites.data), '/sources'],
    ['微信读书', wechat.error || (wechat.data?.authorized === false ? '未授权' : summary(wechat.data?.accounts)), '/sources'],
    ['社区公开搜索', community.error || summary(community.data && [community.data]), '/sources?section=community'],
    ['小红书 Apify', red.error || (red.data?.configured === false ? '未配置' : summary(red.data && [{ ...red.data, enabled: red.data.schedule.enabled }])), '/sources?section=community'],
    ['截图识别', log.error || (last ? displayDate(last.time, { time: true }) : '暂无识别日志'), '/bills?diagnosis=ocr'],
  ];
  return <Page title="数据中心"><div className="nas-review">
    <Card size="small"><NasUpdate backupOnly /></Card>
    <Card size="small" title="本机与 NAS" extra={<Tag color="blue">当前使用 NAS</Tag>}>
      <Flex vertical gap={10}>
        <span>这里的修改直接保存到 NAS。需要离线记账时，可在本机账本中手动同步、备份和恢复。</span>
        <Flex wrap gap={8}><Button href="/kaxu/" type="primary">打开卡序手机版</Button><Button href="/local/">打开本机账本</Button></Flex>
        <span>iPhone 请用 Safari 通过 HTTPS 打开卡序，添加到主屏幕后再开始记账。两个入口共用同一站点内的本机账本。</span>
      </Flex>
    </Card>
    <Card size="small" title="数据核对" extra={<Button size="small" onClick={()=>[funds,portfolio,summaryState].forEach(s=>void s.refresh())}>重新核对</Button>}>
      {checks.map(([n,label,to])=>n>0&&<div className="nas-line" key={label}><span>{n} {label}</span><Link to={to}>处理 ›</Link></div>)}
      {funds.loading||portfolio.loading||summaryState.loading?<Spin/>:!f||funds.error||portfolio.error||summaryState.error?
        <span>部分数据暂不可用，请重新核对。</span>:!checks.some(([n])=>n>0)?<span>当前未发现待核对项。</span>:null}
    </Card>
    <Card size="small" title="数据来源" extra={<Button size="small" onClick={() => [sites,wechat,community,red,log].forEach(r => void r.refresh())}>刷新状态</Button>}>
      {rows.map(([name, status, url]) => <div className="nas-line" key={name}>
        <div><strong>{name}</strong><div>{status}</div></div>
        <Link to={url}>查看 ›</Link>
      </div>)}
      <Flex wrap gap={10}>
        <Link to="/parsers">邮件解析器</Link><Link to="/sources?tab=wechat-runs">公众号同步记录</Link>
        <Link to="/offers?tab=manage">审核活动草稿</Link>
        {last && ['error','review'].includes(last.status) && <Tag color="orange">最近一次识别需核对</Tag>}
      </Flex>
    </Card>
    <Models />
  </div></Page>;
}
