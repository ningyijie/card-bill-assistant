import { useState } from 'react';
import { Alert, Button, Flex, Input, Modal } from 'antd';
import { api } from '../../api/client';
import { CreditCardOutlined, PlusOutlined } from '../../skins/icons';
import { normal, uniqueAccounts } from './ledger';
import './return-destinations.css';

const limit = 50;
const fullNumber = (value: string) => normal(value).replace(/\D/g, '').length >= 12;
function issue(names: string[]) {
  if (names.length > limit) return '最多保存 50 张常用收款卡';
  if (names.some(name => !normal(name))) return '请补全简称，或移除空白项';
  if (names.some(fullNumber)) return '请只填简称和尾号，不要填写完整卡号';
  if (uniqueAccounts(names).length !== names.length) return '收款卡简称重复，请用尾号区分';
  return '';
}

export function ReturnDestinations({ saved, history, close, refresh }: {
  saved: string[]; history: string[]; close: () => void; refresh: () => Promise<boolean>;
}) {
  // 保留打开时的快照，避免其他终端更新后误覆盖。
  const [previous] = useState(saved);
  const [cards, setCards] = useState(saved);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [written, setWritten] = useState(false);
  const [error, setError] = useState('');
  const names = cards.map(value => value.trim());
  const destinations = name.trim() ? [...names, name.trim()] : names;
  const validation = issue(destinations);
  const changed = previous.length !== destinations.length || previous.some((value, i) => value !== destinations[i]);
  const known = new Set(names.map(normal));
  const suggestions = uniqueAccounts(history).filter(value => !known.has(normal(value)) && !fullNumber(value));

  function update(next: string[]) {
    setError('');
    setCards(next);
  }

  function add() {
    if (!name.trim() || validation) return;
    update(destinations);
    setName('');
  }

  async function save() {
    if (busy || validation || !changed) return;
    setBusy(true);
    setError('');
    try {
      if (!written) {
        await api.put('/api/returns/destinations', { previous, destinations });
        setWritten(true);
      }
      if (await refresh()) close();
      else setError('收款卡已保存，请重新刷新列表。');
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试');
    } finally { setBusy(false); }
  }

  return <Modal open title="常用收款卡" width={480} mask={{ closable: false }}
    onCancel={() => { if (!busy) close(); }} onOk={save}
    okText={written ? '刷新列表' : '保存收款卡'} cancelText={written ? '关闭' : '取消'}
    okButtonProps={{ disabled: !!validation || !changed, loading: busy }} cancelButtonProps={{ disabled: busy }}
    styles={{ body: { maxHeight: '60dvh', overflowY: 'auto' } }}
    footer={buttons => <>
      {(error || validation) && <Alert type="error" title={error || validation} style={{ textAlign: 'left', marginBottom: 10 }} />}
      {buttons}
    </>}>
    <div className="return-form return-destinations" inert={busy || written}>
      <div className="monthly-secondary">仅填储蓄卡简称和尾号，录入消费和回款时可直接选择。</div>
      <div className="destination-line">
        <Input aria-label="新增收款卡" autoComplete="off" maxLength={80} value={name} placeholder="如 招行储蓄卡 1234"
          onChange={event => { setError(''); setName(event.target.value); }}
          onPressEnter={event => { if (!event.nativeEvent.isComposing) add(); }} />
        <Button aria-label="添加" onClick={add} disabled={!name.trim() || !!validation}>添加</Button>
      </div>
      {!!cards.length && <section>
        <strong>常用列表 · {cards.length}</strong>
        {cards.map((card, i) => <div className="destination-line" key={i}>
          <Input aria-label={`第 ${i + 1} 张收款卡简称`} prefix={<CreditCardOutlined />} maxLength={80}
            autoComplete="off" value={card} onChange={event => update(cards.map((value, j) => j === i ? event.target.value : value))} />
          <Button aria-label={`移除第 ${i + 1} 张收款卡`} type="text" danger
            onClick={() => update(cards.filter((_, j) => j !== i))}>移除</Button>
        </div>)}
        <div className="monthly-secondary">可直接改名。改名或移除不影响历史记录和已有规则。余额和扣款关联会清除。</div>
      </section>}
      {!!suggestions.length && <section>
        <strong>从历史记录和规则加入</strong>
        <Flex wrap gap={8}>
          {suggestions.map(value => <Button key={value} icon={<PlusOutlined />} aria-label={'加入 ' + value}
            disabled={cards.length >= limit} onClick={() => {
              if (normal(name) === normal(value)) setName('');
              update([...cards, value]);
            }}>{value}</Button>)}
        </Flex>
      </section>}
    </div>
  </Modal>;
}
