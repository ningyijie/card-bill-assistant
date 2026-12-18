import { Alert, Button, Card, Empty, Flex, Modal, Spin, Tag, Typography } from 'antd';
import { useResource } from '../lib/useResource';

interface Entry {
  time: string; batch: string; page?: number; status: string;
  width?: number; height?: number; bytes?: number; format?: string;
  engine?: string; elapsedMs?: number; reason?: string;
  expected?: number; first?: number; retry?: number; accepted?: boolean;
  unmatched?: number; preview?: number; submitted?: number; added?: number; duplicates?: number;
}

const labels: Record<string, string> = {
  ok: '识别完成', review: '请核对', duplicate: '重复图片', error: '识别失败',
  created: '新建账单', merged: '合并账单', official: '已有正式账单', unbilled: '保存未出账交易',
};

function describe(row: Entry) {
  if (row.submitted !== undefined) return [
    '提交 ' + row.submitted + ' 笔',
    row.added !== undefined && '新增 ' + row.added + ' 笔',
    row.duplicates !== undefined && '重复 ' + row.duplicates + ' 笔',
  ].filter(Boolean).join(' · ');
  return [
    row.format && `${row.format} ${row.width} × ${row.height}（${row.bytes} 字节）`,
    row.engine, row.elapsedMs !== undefined && '含排队 ' + (row.elapsedMs / 1000).toFixed(1) + ' 秒',
    row.expected !== undefined && '截图标注 ' + row.expected + ' 笔',
    row.first !== undefined && '首轮 ' + row.first + ' 笔',
    row.retry !== undefined && `复读 ${row.retry} 笔（${row.accepted ? '已采用' : '保留首轮'}）`,
    row.first !== undefined && '预览 ' + row.preview + ' 笔',
    !!row.unmatched && '未配对金额 ' + row.unmatched + ' 处',
  ].filter(Boolean).join(' · ');
}

export default function BillRecognitionLog({ onClose }: { onClose: () => void }) {
  const { data, loading, error, refresh } = useResource<Entry[]>('/api/bill-images/logs/recent');
  return <Modal open title="账单截图识别日志" onCancel={onClose} footer={null}>
    <Flex vertical gap={10} style={{ maxHeight: '70dvh', overflowY: 'auto' }}>
      <Flex align="center" gap={8}>
        <Typography.Text type="secondary">仅显示当前账号最近 50 条，服务重启后清空。</Typography.Text>
        <Button onClick={() => void refresh()} loading={loading}>刷新</Button>
      </Flex>
      {error && <Alert type="error" title={error} />}
      {loading && !data && <Spin />}
      {data?.length === 0 && <Empty description="暂无记录，上传账单截图后可在这里查看" />}
      {data?.map((row, index) => {
        const title = [new Date(row.time).toLocaleString('zh-CN'), '批次 ' + row.batch,
          row.page && '第 ' + row.page + ' 张'].filter(Boolean).join(' · ');
        const label = labels[row.status] ?? row.status;
        const detail = describe(row);
        return <Card size="small" key={row.time + index}>
          <Tag color={row.status === 'error' ? 'error' : row.reason || row.status === 'review' ? 'warning' : 'default'}>{label}</Tag>
          <Typography.Text copyable={{ text: [title, label, detail, row.reason].filter(Boolean).join('\n') }}>{title}</Typography.Text>
          <div>{detail}</div>
          {row.reason && <Typography.Text type="warning">{row.reason}</Typography.Text>}
        </Card>;
      })}
    </Flex>
  </Modal>;
}
