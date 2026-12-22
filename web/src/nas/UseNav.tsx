import { Segmented } from 'antd';
import { useLocation, useNavigate } from 'react-router';

export function UseNav({ value }: { value: 'progress' | 'advice' | 'offers' | 'savings' }) {
  const navigate = useNavigate();
  const { search } = useLocation();
  return <Segmented className="nas-nav" block aria-label="用卡功能" style={{ marginBottom: 12 }} value={value} options={[
    { label: '用卡建议', value: 'advice' }, { label: '本期进度', value: 'progress' },
    { label: '权益优惠', value: 'offers' }, { label: '本月实省', value: 'savings' },
  ]} onChange={pane => {
    const previous = new URLSearchParams(search);
    const next = new URLSearchParams();
    for (const key of ['cardId', 'month']) {
      const v = previous.get(key);
      if (v && (key !== 'month' || pane !== 'advice')) next.set(key, v);
    }
    if (pane !== 'offers') next.set('pane', pane);
    navigate((pane === 'offers' ? '/offers' : '/use') + (next.size ? '?' + next : ''));
  }} />;
}
