import { useState } from 'react';
import { Alert, App, Button, Card, Flex, Form, Input, Space, Spin, Tag, Typography } from 'antd';
import { api } from '../../api/client';
import { useResource } from '../../lib/useResource';
import { communityPlatforms } from './types';
import type { CommunityOfferLead, CommunityOfferResult } from './types';

export function CommunityOfferMatches({ merchant, onDraft, onConfigure }: {
  merchant: string; onDraft: (lead: CommunityOfferLead) => void; onConfigure: () => void;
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
        {data?.configured === false && <Button type="link" onClick={onConfigure}>配置联网搜索</Button>}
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

export function CommunityOfferSettings() {
  const { message } = App.useApp();
  const path = '/api/offers/community/settings';
  const status = useResource<{ configured: boolean }>(path);
  const [form] = Form.useForm<{ token: string }>();
  const [busy, setBusy] = useState(false);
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
    <Typography.Text>
      什么值得买的公开信用卡频道可直接查询。添加 Tavily API Key 后，也会查询两站被搜索引擎收录的公开内容。
    </Typography.Text>
    <Typography.Text type="secondary">联网搜索仅发送本次搜索词。社区内容可录为草稿，核对后再发布。</Typography.Text>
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
  </Flex>;
}
