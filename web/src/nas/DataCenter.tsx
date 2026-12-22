import { useState } from 'react';
import { Alert, App, Button, Card, Flex, Select, Spin, Tag } from 'antd';
import { Link } from 'react-router';
import { Page } from '../components/Layout';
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
