import { FundsEntry } from './Funds';
import { Alert, Button, Empty, Modal, Spin } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { AgendaItem, AgendaResult } from '../api/types';
import { AgendaRows } from '../components/AgendaList';
import { displayDate } from '../lib/displayDate';
import { useDataChanged } from '../lib/dataChanged';

export function RepaymentCalendar({ scope, close }: { scope: string; close: () => void }) {
  const [items, setItems] = useState<AgendaItem[]>();
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const id = ++generation.current;
    setFailed(false);
    const rows: AgendaItem[] = [];
    try {
      for (let page = 1; ; page++) {
        const data = await api.get<AgendaResult>('/api/agenda?view=open&kind=credit_bill&pageSize=100&page=' + page + (scope ? '&' + scope : ''));
        if (generation.current !== id) return false;
        rows.push(...data.items);
        if (!data.items.length || rows.length >= data.total) break;
      }
      setItems(rows.filter(i => i.bill && !i.completed).sort((a,b) => a.date.localeCompare(b.date)));
      return true;
    } catch {
      if (generation.current === id) setFailed(true);
      return false;
    }
  }, [scope]);
  useEffect(() => { setItems(undefined); void load(); return () => { generation.current++; }; }, [load]);
  useDataChanged(() => load());
  const groups = new Map<string, AgendaItem[]>();
  for (const row of items ?? []) {
    const date = displayDate(row.date);
    groups.set(date, [...(groups.get(date) ?? []), row]);
  }
  return <Modal open title="还款日历" onCancel={close} footer={null} width={1140}>
    <FundsEntry mode="bills"/>
    <p>按到期日列出待还信用卡账单，保留卡片和银行筛选。</p>
    {failed ? <Alert title="日历读取失败" action={<Button onClick={load}>重试</Button>} /> :
      !items ? <Spin /> : !items.length ? <Empty description="暂无待还账单" /> :
      [...groups].map(([day, rows]) => <section key={day}>
        <h3>{day} · {rows.length} 笔</h3>
        <AgendaRows items={rows} onChanged={load} />
      </section>)}
  </Modal>;
}
