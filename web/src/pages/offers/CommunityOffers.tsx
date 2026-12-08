import { useEffect, useState } from 'react';
import { Alert, App, Button, Card, Collapse, Flex, Form, Input, InputNumber, Space, Spin, Switch, Tag, Typography } from 'antd';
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

type ApifySchedule = { enabled: boolean; intervalDays: number; maxNotes: number };

function ApifySettings({ onImported }: { onImported: () => void }) {
  const { message } = App.useApp();
  const path = '/api/offers/community/apify';
  const status = useResource<{ configured: boolean; schedule: ApifySchedule; drafts: number; canRun: boolean;
    nextEligibleAt: string | null; nextScheduledAt: string | null; lastAttempt: string | null;
    lastSuccess: string | null; error: string | null }>(path);
  const [form] = Form.useForm<{ token: string }>();
  const [scheduleForm] = Form.useForm<Pick<ApifySchedule, 'intervalDays' | 'maxNotes'>>();
  const [busy, setBusy] = useState<'save' | 'sync' | 'schedule'>();
  const data = status.data;
  const schedule = data?.schedule;
  useEffect(() => {
    if (schedule) scheduleForm.setFieldsValue({ intervalDays: schedule.intervalDays, maxNotes: schedule.maxNotes });
  }, [schedule, scheduleForm]);

  async function saveToken(token: string | null) {
    setBusy('save');
    try {
      await api.put(path, { token });
      form.resetFields();
      await status.refresh();
      message.success(token ? '已保存 Apify 密钥' : '已清除 Apify 密钥并暂停同步');
    } catch (reason) { message.error(reason instanceof Error ? reason.message : '保存 Apify 密钥失败'); }
    finally { setBusy(undefined); }
  }
  async function saveSchedule(value: ApifySchedule) {
    setBusy('schedule');
    try {
      await api.put(path + '/schedule', value);
      await status.refresh();
      message.success(value.enabled ? '已保存小红书同步设置' : '已暂停小红书同步');
    } catch (reason) { message.error(reason instanceof Error ? reason.message : '保存同步设置失败'); }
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
    <Typography.Text type="secondary">按持有的卡搜索，识别正文和配图，符合的优惠去重后存为草稿。</Typography.Text>
    {schedule && <>
      <Space wrap>
        <Switch aria-label="启用小红书同步" checked={schedule.enabled} disabled={Boolean(busy)}
          onChange={(enabled) => void saveSchedule({ ...schedule, enabled })} />
        <Typography.Text>{!schedule.enabled ? '同步已暂停' : data.configured ? '同步已启用' : '待配置 Apify 密钥'}</Typography.Text>
      </Space>
      <Form form={scheduleForm} layout="vertical" onFinish={(values) => void saveSchedule({ ...schedule, ...values })}>
        <Space wrap align="start">
          <Form.Item name="intervalDays" label="同步间隔（天）" rules={[{ required: true, type: 'integer', min: 1, max: 30 }]}>
            <InputNumber min={1} max={30} precision={0} />
          </Form.Item>
          <Form.Item name="maxNotes" label="单次最多笔记数" rules={[{ required: true, type: 'integer', min: 5, max: 20 }]}>
            <InputNumber min={5} max={20} precision={0} />
          </Form.Item>
        </Space>
        <Button htmlType="submit" loading={busy === 'schedule'} disabled={Boolean(busy)}>保存同步设置</Button>
      </Form>
    </>}
    <Typography.Text type="secondary">自动和手动同步共用间隔，失败也计入间隔。每次上限 $0.10，本月用量接近 $5 或无法核验时停止搜索。</Typography.Text>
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
    {data?.configured && <Space wrap>
      <Button loading={busy === 'sync'} disabled={Boolean(busy) || !data.canRun}
        onClick={() => void sync()}>立即同步小红书</Button>
      <Button type="link" size="small" disabled={Boolean(busy)} onClick={() => void status.refresh()}>刷新状态</Button>
      <Typography.Text type="secondary">
        小红书草稿 {data.drafts} 条
        {data.lastAttempt ? ` · 上次尝试 ${displayDate(data.lastAttempt, { time: true })}` : ''}
        {data.lastSuccess ? ` · 最近成功 ${displayDate(data.lastSuccess, { time: true })}` : ''}
        {data.nextEligibleAt ? ` · 最早可手动同步 ${displayDate(data.nextEligibleAt, { time: true })}` : ''}
        {data.nextScheduledAt ? ` · 下次自动同步 ${displayDate(data.nextScheduledAt, { time: true })}` : ''}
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
      { key: 'apify', label: '小红书同步（Apify）', children: <ApifySettings onImported={onImported} /> },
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
