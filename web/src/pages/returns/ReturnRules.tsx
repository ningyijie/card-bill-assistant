import { useState } from 'react';
import { Alert, App, AutoComplete, Button, Checkbox, Flex, Input, InputNumber, Modal, Popconfirm, Tag } from 'antd';
import { api } from '../../api/client';
import { basisLabels, defaultDays, money, normal, type Ledger, type ReturnRule } from './ledger';
import { DefaultPayment } from './PaymentFields';
import { DestinationField } from './ReturnSchedule';

const newRule = (): ReturnRule => ({ id: 0, keyword: '', days: defaultDays, destination: '', billFrom: null });
const path = '/api/returns/rules';

export function ReturnRules({ data, destinations, refresh, close }: {
  data: Ledger; destinations: string[]; refresh: () => Promise<boolean>; close: () => void;
}) {
  const { message } = App.useApp();
  const rules = data.rules ?? [];
  const [draft, setDraft] = useState<ReturnRule | null>(rules.length ? null : newRule);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = (rule: ReturnRule | null) => { setDraft(rule); setError(''); };
  const titles = [...new Set(data.plans.map(p => p.description))].filter(s => s.length <= 80);

  async function submit(action: 'save' | 'scan' | 'delete', id?: number) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      let result = '';
      if (action === 'delete') {
        await api.delete(path + '/' + id);
        result = '已删除规则，保留已登记的消费';
      } else if (action === 'scan') {
        const { created } = await api.post<{ created: number }>(path + '/scan');
        result = '账单识别完成，新增 ' + created + ' 笔消费';
      } else if (draft) {
        if (!draft.keyword.trim()) throw new Error('请填写标题关键词');
        if (draft.basis === 'custom' && !draft.customExpected) throw new Error('请填写每笔应回金额');
        if (draft.billFrom === '') throw new Error('请填写开始日期');
        const { created } = draft.id ? await api.put<{ created: number }>(path + '/' + draft.id, draft)
          : await api.post<{ created: number }>(path, draft);
        result = '规则已保存' + (draft.billFrom ? '，从账单新增 ' + created + ' 笔消费' : '');
      }
      message.success(result);
      change(null);
      if (!await refresh()) setError('保存成功，列表刷新失败，请关闭弹窗后刷新');
    } catch (e) { setError(e instanceof Error ? e.message : '操作失败，请重试'); }
    finally { setBusy(false); }
  }

  return <Modal open title={draft ? (draft.id ? '编辑回款规则' : '新增回款规则') : '回款规则'}
    width={580} mask={{ closable: false }} onCancel={() => { if (!busy) close(); }}
    styles={{ body: { maxHeight: '68dvh', overflowY: 'auto' } }}
    footer={draft ? <Flex gap={8} justify="end">
      <Button disabled={busy} onClick={() => rules.length ? change(null) : close()}>取消</Button>
      <Button type="primary" loading={busy} onClick={() => submit('save')}>{draft.billFrom ? '保存并识别账单' : '保存规则'}</Button>
    </Flex> : <Button onClick={close} disabled={busy}>完成</Button>}>
    <div className="return-form">
      {error && <Alert type="error" title={error} />}
      <div className="monthly-secondary">按交易摘要包含的关键词匹配，忽略大小写、全半角和空格。优先用最长的关键词，同长度按添加顺序。已登记的回款日保持不变。</div>
      {draft ? <div className="return-draft">
        <label className="wide">标题关键词
          <AutoComplete value={draft.keyword} maxLength={80} placeholder="填写商户名，如「星辰商场」"
            options={titles.filter(t => normal(t).includes(normal(draft.keyword))).slice(0, 20).map(value => ({ value }))}
            onChange={keyword => change({ ...draft, keyword })} />
        </label>
        <label>消费后回款天数
          <InputNumber aria-label="规则天数" min={0} max={3650} precision={0} value={draft.days}
            onChange={days => change({ ...draft, days: days ?? defaultDays })} />
        </label>
        <label>默认收款卡（可选）
          <DestinationField value={draft.destination} accounts={destinations} onChange={destination => change({ ...draft, destination })} />
        </label>
        <div className="monthly-secondary wide">同类消费自动带出这张卡，可逐笔修改或清空。无需在卡片管理中建卡，请勿填写完整卡号。</div>
        <DefaultPayment value={draft} change={next => change({ ...draft, ...next })} />
        <Checkbox className="wide" checked={draft.billFrom !== null}
          onChange={e => change({ ...draft, billFrom: e.target.checked ? data.today : null })}>从账单自动登记消费</Checkbox>
        {draft.billFrom !== null ? <>
          <label className="wide">从哪天的消费开始
            <Input type="date" value={draft.billFrom} onChange={e => change({ ...draft, billFrom: e.target.value })} />
          </label>
          <div className="monthly-secondary wide">自动登记的账单只有实付金额。除自定义金额外，均按实付登记，可在编辑时补原价。选择过去日期可能产生逾期提醒。</div>
        </> : <div className="monthly-secondary wide">仅对手动录入和回款跟踪中的消费截图生效，可逐笔修改。</div>}
      </div> : <>
        <Flex wrap gap={8}>
          <Button type="primary" disabled={busy} onClick={() => change(newRule())}>新增规则</Button>
          {rules.some(r => r.billFrom) && <Button loading={busy} onClick={() => submit('scan')}>重新识别账单</Button>}
        </Flex>
        {rules.map(rule => <div key={rule.id} className="return-draft">
          <Flex className="wide" align="center" gap={6} wrap>
            <strong style={{ overflowWrap: 'anywhere' }}>{rule.keyword}</strong>
            <Tag color="blue">{rule.days} 天回款</Tag>
            {rule.basis && <Tag>{rule.customExpected ? '每笔 ' + money(rule.customExpected) : basisLabels[rule.basis]}</Tag>}
          </Flex>
          <div className="monthly-secondary wide">{rule.destination && rule.destination + ' · '}
            {rule.billFrom ? rule.billFrom + ' 起自动登记账单' : '手填及消费截图'}</div>
          <Flex className="wide" gap={8}>
            <Button size="small" disabled={busy} onClick={() => change(rule)}>编辑</Button>
            <Popconfirm title="删除此规则？已登记的消费会保留。" onConfirm={() => submit('delete', rule.id)}>
              <Button size="small" disabled={busy} danger>删除</Button>
            </Popconfirm>
          </Flex>
        </div>)}
      </>}
    </div>
  </Modal>;
}
