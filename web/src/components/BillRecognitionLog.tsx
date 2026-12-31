import { useState } from 'react';
import { Alert, Button, Card, Checkbox, Empty, Flex, Input, Modal, Segmented, Spin, Tag, Typography } from 'antd';
import { useResource } from '../lib/useResource';

const purposes = { statement: '账单', plans: '消费', receipts: '到账', debit: '储蓄卡' };
type Purpose = keyof typeof purposes;
interface Entry {
  version?: string; checks?: string[];
  time: string; batch: string; page?: number; status: string; purpose?: Purpose;
  width?: number; height?: number; bytes?: number; format?: string;
  engine?: string; model?: string; elapsedMs?: number; reason?: string;
  expected?: number; first?: number; retry?: number; accepted?: boolean;
  unmatched?: number; preview?: number; submitted?: number; added?: number; duplicates?: number;
  regions?: number; reviewCount?: number; corrected?: number; issues?: string[];
}

const labels: Record<string, string> = {
  ok: '识别完成', review: '请核对', duplicate: '重复图片', error: '识别失败',
  created: '新建账单', merged: '合并账单', official: '已有正式账单', unbilled: '保存未出账交易', saved: '已保存',
};
const issues: Record<string, string> = {
  missing_amount: '缺少金额', missing_date: '缺少日期', missing_id: '缺少订单编号', missing_status: '订单状态不清',
  missing_unit_price: '未读清商品单价', missing_paid_read: '未能核实实付款',
  partial_paid_review: '实付小数位不清，已按单价预填', unclear_paid_label: '无法定位唯一实付款',
  settlement_adjustment: '发现优惠或费用信息，需核实实付',
  missing_shipping: '运费未读清', missing_due: '待付款未读清', amount_conflict: '金额冲突', date_conflict: '日期冲突',
  status_conflict: '状态冲突', low_confidence: '部分字段不清晰', count_mismatch: '笔数与截图不符', unmatched: '有金额未配对',
  incomplete: '信息不全', excluded: '已跳过不符合条件的记录', empty: '未提取到记录',
  retry_failed: '复读失败', fallback: '已使用备用识别', manual_review: '需手动核对',
};

const checks: Record<string, string> = {
  payment_detail: '支付详情', merchant_header: '标题取自扣款上方的商户', merchant_missing: '商户未读清，使用默认标题',
  paid_read: '已读实付', paid_missing: '未读清实付', gross_read: '已读订单原价', gross_unclear: '订单原价未读清',
  gross_absent: '未见订单金额行，按实付预填', discount_normalized: '已修正银行立减标签漏字',
  discount_read: '已读优惠', discount_missing: '原价高于实付，未识别出优惠项',
  payment_balanced: '实付与优惠合计等于订单原价', payment_unbalanced: '金额未核平，请核对原价、实付和优惠',
  tail_read: '已读消费卡尾号', tail_missing: '未读到消费卡尾号',
  payment_fallback: '未匹配支付详情格式，已尝试通用解析', day_only: '仅识别到日号，请核对实际到账年月',
  statement_calendar: '按截图月份、日号和星期核对后推算年份',
  receipt_tail: '已读收款卡尾号', receipt_no_tail: '部分入账未读到收款卡尾号',
};

function diagnostic(row: Entry) {
  return row.checks?.map(code => checks[code]).filter(Boolean).join(' · ');
}

function describe(row: Entry) {
  if (row.submitted !== undefined) return [
    '提交 ' + row.submitted + ' 笔',
    row.added !== undefined && '新增 ' + row.added + ' 笔',
    row.duplicates !== undefined && '重复 ' + row.duplicates + ' 笔',
    row.corrected !== undefined && '人工更正 ' + row.corrected + ' 笔',
  ].filter(Boolean).join(' · ');
  return [
    row.version && `v${row.version}`, row.format && [row.format, row.width && row.height && `${row.width} × ${row.height}`, row.bytes && `${row.bytes} 字节`].filter(Boolean).join(' '),
    row.engine, row.model, row.elapsedMs !== undefined && '含排队 ' + (row.elapsedMs / 1000).toFixed(1) + ' 秒',
    row.expected !== undefined && '截图标注 ' + row.expected + ' 笔',
    row.first !== undefined && '首轮 ' + row.first + ' 笔',
    !!row.regions && '局部复读 ' + row.regions + ' 处',
    row.retry !== undefined && `复读 ${row.retry} 笔（${row.accepted ? '已采用' : '保留首轮'}）`,
    row.preview !== undefined && '预览 ' + row.preview + ' 笔',
    !!row.reviewCount && '待核对 ' + row.reviewCount + ' 笔',
    !!row.unmatched && '未配对金额 ' + row.unmatched + ' 处',
  ].filter(Boolean).join(' · ');
}

function needsAttention(row: Entry) {
  return row.status === 'error' || row.status === 'review' || !!row.reason || !!row.reviewCount;
}

export default function BillRecognitionLog({ onClose }: { onClose: () => void }) {
  const { data, loading, error, refresh } = useResource<Entry[]>('/api/bill-images/logs/recent');
  const [purpose, setPurpose] = useState('all');
  const [attention, setAttention] = useState(false);
  const [batch, setBatch] = useState('');
  const rows = data?.filter(row => (purpose === 'all' || (row.purpose ?? 'statement') === purpose) &&
    row.batch.toLowerCase().includes(batch.trim().toLowerCase()) && (!attention || needsAttention(row)));
  return <Modal open title="截图识别日志" width={620} onCancel={onClose} footer={null}>
    <Flex vertical gap={10}>
      <Segmented block aria-label="识别用途" value={purpose} onChange={setPurpose} options={[
        { label: '全部', value: 'all' }, ...Object.entries(purposes).map(([value, label]) => ({ label, value })),
      ]} />
      <Flex align="center" justify="space-between" wrap gap={8}>
        <Input aria-label="按批次查找" placeholder="批次号" maxLength={8} allowClear value={batch}
          style={{ width: 128 }} onChange={e => setBatch(e.target.value)} />
        <Checkbox checked={attention} onChange={e => setAttention(e.target.checked)}>仅看需核对或失败</Checkbox>
        <Button onClick={() => void refresh()} loading={loading}>刷新</Button>
      </Flex>
      <Typography.Text type="secondary">同一账号跨设备查看最近 50 条，重启后保留。仅记录识别步骤和结果，不保存原图、原文、卡号、商户名或金额。</Typography.Text>
      {error && <Alert type="error" title={error} />}
      {loading && !data && <Spin />}
      {rows?.length === 0 && <Empty description={data?.length ? '当前筛选下暂无记录' : '暂无记录，上传截图后可在这里查看'} />}
      <Flex vertical gap={10} style={{ maxHeight: '53dvh', overflowY: 'auto' }}>
        {rows?.map((row, index) => {
          const title = [new Date(row.time).toLocaleString('zh-CN'), '批次 ' + row.batch,
            row.page && '第 ' + row.page + ' 张'].filter(Boolean).join(' · ');
          const kind = purposes[row.purpose ?? 'statement'];
          const label = labels[row.status] ?? row.status;
          const detail = describe(row);
          const steps = diagnostic(row);
          const reason = [row.reason, ...row.issues?.map(code => issues[code]) ?? []].filter(Boolean).join(' · ');
          return <Card size="small" key={row.time + index}>
            <Flex vertical gap={4}>
              <Flex align="center" wrap gap={4}>
                <Tag>{kind}</Tag>
                <Tag color={row.status === 'error' ? 'error' : needsAttention(row) ? 'warning' : 'default'}>{label}</Tag>
                <Typography.Text copyable={{ text: [kind + ' · ' + label, title, detail, steps, reason].filter(Boolean).join('\n') }}>{title}</Typography.Text>
              </Flex>
              {steps && <div><strong>识别详情</strong> · {steps}</div>}
              {reason && <Typography.Text type="warning">{reason}</Typography.Text>}
              <Typography.Text type="secondary">{detail}</Typography.Text>
            </Flex>
          </Card>;
        })}
      </Flex>
    </Flex>
  </Modal>;
}
