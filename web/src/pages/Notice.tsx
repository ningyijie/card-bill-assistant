import { Alert, Button, Card, Flex, Spin, Tag, Typography } from 'antd';
import { useNavigate, useParams } from 'react-router';
import { Page } from '../components/Layout';
import { displayDate } from '../lib/displayDate';
import { useResource } from '../lib/useResource';

type NoticeItem = { category: string; title: string; body: string; path: string; action: string; editSpendCard?: number };
type Digest = { sentAt: string; items: NoticeItem[] };

export default function Notice() {
  const { id } = useParams();
  const navigate = useNavigate();
  const test = id === 'test';
  const { data, loading, error, refresh } = useResource<Digest>(test ? null : '/api/settings/bark-digests/' + encodeURIComponent(id ?? ''));
  return <Page title="提醒明细">
    <Flex vertical gap={12} style={{ maxWidth: 720, marginInline: 'auto', overflowWrap: 'anywhere' }}>
      {test && <Alert type="success" showIcon title="通知跳转成功"
        description="这是测试通知。正式提醒会在此显示本次推送的全部事项和查看入口。"
        action={<Button onClick={() => navigate('/settings')}>通知设置</Button>} />}
      {loading && <Spin />}
      {error && <Alert type="warning" showIcon title="暂时无法查看明细" description={error}
        action={<Button onClick={() => void refresh()}>重试</Button>} />}
      {data && <>
        <Flex wrap align="center" justify="space-between" gap={6}>
          <Typography.Text strong>本次提醒 · {data.items.length} 项</Typography.Text>
          <Typography.Text type="secondary">{displayDate(data.sentAt, { time: true })}</Typography.Text>
        </Flex>
        {data.items.map((item, i) => <Card key={i} size="small">
          <Flex vertical gap={10}>
            <Flex wrap align="center" gap={6}>
              <Tag color="blue">{item.category}</Tag>
              <Typography.Text strong>{item.title}</Typography.Text>
            </Flex>
            <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>{item.body}</div>
            <Button block onClick={() => navigate(item.path, item.editSpendCard ? { state: { editSpendCard: item.editSpendCard } } : {})}>
              {item.action}
            </Button>
          </Flex>
        </Card>)}
        <Typography.Text type="secondary">以上为推送时的记录，保留 30 天。点击各项按钮查看最新状态。</Typography.Text>
      </>}
      <Button type="link" onClick={() => navigate('/')}>返回仪表盘</Button>
    </Flex>
  </Page>;
}
