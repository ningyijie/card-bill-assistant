import { useState } from 'react';
import { Alert, App, Button, Card, Collapse, Flex, Form, Input, Space, Spin, Switch, Tag, Typography } from 'antd';
import { api } from '../../api/client';
import { displayDate } from '../../lib/displayDate';
import { useResource } from '../../lib/useResource';
import { communityPlatforms } from './types';
import type { CommunityOfferLead, CommunityOfferResult } from './types';

export function CommunityOfferMatches({ merchant, onDraft, showSources }: {
  merchant: string; onDraft: (lead: CommunityOfferLead) => void; showSources: () => void;
}) {
  const { data, error, loading } = useResource<CommunityOfferResult>(
    '/api/offers/community?' + new URLSearchParams({ merchant }),
  );
  return <Card title="社区优惠线索" size="small">
    <Flex vertical gap={12}>
      {loading && <Spin size="small" />}
      {error && <Alert type="warning" title={error} />}
      <Space wrap>
        {data?.links?.map(({ platform, name, url }) => <Button key={platform} href={url} target="_blank" rel="noreferrer">
          去{name}搜索
        </Button>)}
        {data?.configured === false && <Button type="link" onClick={showSources}>查看社区同步</Button>}
      </Space>
      {!!data?.unavailable?.length && <Typography.Text type="secondary">
        {data.unavailable.join('、')}暂时无法读取，可使用站内搜索。
      </Typography.Text>}
      {data?.leads?.length === 0 && <Typography.Text type="secondary">暂未找到与「{merchant}」匹配的社区线索。</Typography.Text>}
      {data?.leads?.map((lead) => <Card key={lead.url} size="small">
        <Flex vertical gap={6}>
          <Space wrap>
            <Tag>{communityPlatforms[lead.platform]}</Tag>
            <Typography.Text strong>{lead.title}</Typography.Text>
          </Space>
          {lead.draft?.bankName && <Typography.Text type="secondary">匹配到 {lead.draft.product || lead.draft.bankName} · 待核对</Typography.Text>}
          {lead.excerpt && <Typography.Text>{lead.excerpt}</Typography.Text>}
          <Space wrap>
            <Button type="link" size="small" href={lead.url} target="_blank" rel="noreferrer">看原帖</Button>
            <Button size="small" onClick={() => onDraft(lead)}>录入活动草稿</Button>
          </Space>
        </Flex>
      </Card>)}
    </Flex>
  </Card>;
}

function ApifySettings({ onImported }: { onImported: () => void }) {
  const { message } = App.useApp();
  const path = '/api/offers/community/apify';
  const status = useResource<{ configured: boolean; drafts: number; attemptedToday: boolean; lastAttempt: string | null;
    lastSuccess: string | null; error: string | null }>(path);
  const [form] = Form.useForm<{ token: string }>();
  const [busy, setBusy] = useState<'save' | 'sync'>();
  async function saveToken(token: string | null) {
    setBusy('save');
    try {
      await api.put(path, { token });
      form.resetFields();
      await status.refresh();
      message.success(token ? '已启用小红书每日同步' : '已停用小红书每日同步');
    } catch (reason) { message.error(reason instanceof Error ? reason.message : '保存 Apify 密钥失败'); }
    finally { setBusy(undefined); }
  }
  async function sync() {
    setBusy('sync');
    try {
      const result = await api.post<{ notes: number; images: number; updated: number; duplicates: number; warning: string | null }>(path + '/refresh');
      const detail = `读取 ${result.notes} 篇笔记、${result.images} 张配图，新增 ${result.updated} 条草稿，跳过 ${result.duplicates} 条重复。`;
      if (result.warning) message.warning(detail + result.warning);
      else message.success(detail);
      await status.refresh();
      onImported();
    } catch (reason) { message.error(reason instanceof Error ? reason.message : '小红书同步失败'); }
    finally { setBusy(undefined); }
  }
  return <Flex vertical gap={8}>
    <Typography.Text type="secondary">保存密钥后每天按持有的卡搜索一次。识别正文和配图，符合的优惠去重后存为草稿。</Typography.Text>
    <Typography.Text type="secondary">每次上限 $0.10。Apify 本月用量接近 $5 或无法核验时暂停。手动同步计入当天次数。</Typography.Text>
    <Form form={form} layout="vertical" onFinish={({ token }) => void saveToken(token.trim())}>
      <Form.Item name="token" label="Apify API Token" rules={[{ required: true, whitespace: true, message: '请输入 Apify API Token' }]}
        extra={status.data?.configured ? '已配置，重新填写可更换密钥。' : undefined}>
        <Input.Password maxLength={170} autoComplete="off" />
      </Form.Item>
      <Space wrap>
        <Button htmlType="submit" loading={busy === 'save'} disabled={busy === 'sync'}>保存 Apify 密钥</Button>
        {status.data?.configured && <Button disabled={Boolean(busy)} onClick={() => void saveToken(null)}>清除 Apify 密钥</Button>}
        <Button type="link" href="https://console.apify.com/settings/integrations" target="_blank" rel="noreferrer">获取 Apify 密钥</Button>
      </Space>
    </Form>
    {status.data?.configured && <Space wrap>
      <Button loading={busy === 'sync'} disabled={busy === 'save' || status.data.attemptedToday}
        onClick={() => void sync()}>立即同步小红书</Button>
      <Typography.Text type="secondary">
        {status.data.attemptedToday ? '今日已运行 · ' : ''}小红书草稿 {status.data.drafts} 条
        {status.data.lastSuccess ? ` · 最近成功 ${displayDate(status.data.lastSuccess, { time: true })}` : ''}
      </Typography.Text>
    </Space>}
    {(status.error || status.data?.error) && <Alert type="warning" title={status.error || status.data?.error} />}
  </Flex>;
}

export function CommunityOfferSettings({ onImported, showOffers }: { onImported: () => void; showOffers: () => void }) {
  const { message } = App.useApp();
  const path = '/api/offers/community/settings';
  const status = useResource<{ configured: boolean }>(path);
  const [form] = Form.useForm<{ token: string }>();
  const [busy, setBusy] = useState(false);
  const dailyPath = '/api/offers/community/daily';
  const daily = useResource<{ enabled: boolean; lastSuccess: string | null; lastAttempt: string | null; error: string | null; drafts: number }>(dailyPath);
  const [dailyBusy, setDailyBusy] = useState<'configure' | 'sync'>();
  async function updateDaily(enabled?: boolean) {
    if (dailyBusy) return;
    setDailyBusy(enabled === undefined ? 'sync' : 'configure');
    try {
      if (enabled !== undefined) await api.put(dailyPath, { enabled });
      else {
        const result = await api.post<{ updated: number; duplicates: number; warning: string | null }>(dailyPath + '/refresh');
        const detail = `新增 ${result.updated} 条草稿，跳过 ${result.duplicates} 条重复。`;
        if (result.warning) message.warning(detail + result.warning);
        else message.success(detail);
        onImported();
      }
      await daily.refresh();
    } catch (reason) { message.error(reason instanceof Error ? reason.message : '社区同步失败'); }
    finally { setDailyBusy(undefined); }
  }
  async function save(token: string | null) {
    setBusy(true);
    try {
      await api.put(path, { token });
      form.resetFields();
      await status.refresh();
      message.success(token ? '已保存联网搜索密钥' : '已清除联网搜索密钥');
    } catch (reason) { message.error(reason instanceof Error ? reason.message : '保存失败'); }
    finally { setBusy(false); }
  }
  return <Flex vertical gap={8}>
    <Space wrap>
      <Switch aria-label="每日自动同步社区优惠" checked={daily.data?.enabled ?? true}
        loading={dailyBusy === 'configure'} disabled={!daily.data || Boolean(dailyBusy)}
        onChange={(enabled) => void updateDaily(enabled)} />
      <Typography.Text strong>每日自动同步</Typography.Text>
      <Button size="small" loading={dailyBusy === 'sync'} disabled={dailyBusy === 'configure'}
        onClick={() => void updateDaily()}>立即同步公开来源</Button>
      <Button size="small" type="link" onClick={showOffers}>查看我的卡优惠</Button>
    </Space>
    <Typography.Text type="secondary">每天随提醒任务同步公开内容，在 NAS 内匹配持有的卡片，符合的优惠存为草稿。</Typography.Text>
    {daily.data && <Typography.Text type="secondary">
      社区草稿 {daily.data.drafts} 条
      {daily.data.lastAttempt ? ` · 上次尝试 ${displayDate(daily.data.lastAttempt, { time: true })}` : ' · 尚未同步'}
    </Typography.Text>}
    {daily.data?.error && <Alert type="warning" title={daily.data.error} />}
    {daily.error && <Alert type="warning" title={daily.error} />}
    <Collapse size="small" items={[
      { key: 'apify', label: '小红书每日同步（Apify）', children: <ApifySettings onImported={onImported} /> },
      { key: 'search', label: '手动查询的联网搜索（可选）', children: <>
      <Typography.Text type="secondary">添加 Tavily API Key 后，手动「搜优惠」也可查询两个平台已被收录的公开内容。</Typography.Text>
      {status.error && <Alert type="warning" title={status.error} />}
      <Form form={form} layout="vertical" onFinish={({ token }) => void save(token.trim())}>
        <Form.Item name="token" label="Tavily API Key" rules={[{ required: true, whitespace: true, message: '请输入密钥' }]}
          extra={status.data?.configured ? '已配置，重新填写可更换密钥。' : undefined}>
          <Input.Password maxLength={109} autoComplete="off" />
        </Form.Item>
        <Space wrap>
          <Button htmlType="submit" loading={busy}>保存密钥</Button>
          {status.data?.configured && <Button disabled={busy} onClick={() => void save(null)}>清除密钥</Button>}
          <Button type="link" href="https://app.tavily.com/" target="_blank" rel="noreferrer">获取 Tavily 密钥</Button>
        </Space>
      </Form>
    </> }]} />
  </Flex>;
}
