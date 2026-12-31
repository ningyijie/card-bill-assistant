import { useEffect, useId, useRef, useState } from 'react';
import { Input, Modal, type InputRef } from 'antd';
import { SearchOutlined, RightOutlined } from '../skins/icons';
import { desktopSections } from './navigation';
import { settingsPath, settingsSections } from './settingsSections';

const groups: Record<string, string> = { '/cards': '卡片', '/returns': '回款', '/bills': '账单', '/use': '用卡' };
const synonyms: Record<string, string> = {
  用卡建议: '选卡 试算 推荐', 收益统计: '优惠 实省 返现 刷卡金', 达标进度: '积分 封顶',
  到账流水: '收款 匹配', 我的卡片: '信用卡', 交易明细: '账单明细', 回款概览: '回款规则 收款卡',
};
const items = [
  ['/bills?import=screenshot', '导入账单截图', '账单', '上传 识别'],
  ['/returns?add=plans', '记消费', '回款', '订单 垫资 消费截图'],
  ['/returns?add=receipts', '记回款', '回款', '登记到账 储蓄卡流水'],
  ...Object.entries(desktopSections).flatMap(([path, links]) =>
    links.map(([url, label]) => [url, label, groups[path], synonyms[label] || ''])),
  ['/bills?diagnosis=ocr', '识别日志', '数据中心', 'ocr 诊断'],
  ['/data', '同步概览', '数据中心'],
  ['/email', '邮箱绑定', '数据中心'],
  ['/sources', '活动来源', '数据中心'],
  ['/sources?tab=wechat-runs', '公众号同步记录', '数据中心'],
  ['/parsers', '解析器中心', '数据中心'],
  ...settingsSections.map(({ key, title, hint }) => [settingsPath(key), title, '设置', hint + (key === 'about' ? ' 升级' : '')]),
  ['/', '首页', '概览', '仪表盘'],
];

export function QuickJump({ mobile, onGo }: { mobile?: boolean; onGo: (path: string) => void }) {
  const [open, show] = useState(false);
  const [term, change] = useState('');
  const [index, select] = useState(0);
  const input = useRef<InputRef>(null);
  const id = useId();
  const query = term.trim().toLowerCase().split(/\s+/);
  // 标题优先于栏目和别名，保留同级入口原有次序。
  function rank([, title]: string[]) {
    if (title === query[0]) return 0;
    if (title.startsWith(query[0])) return 1;
    return query.some(word => title.includes(word)) ? 2 : 3;
  }
  const matches = items
    .filter(item => query.every(word => item.slice(1).join(' ').toLowerCase().includes(word)))
    .sort((a, b) => rank(a) - rank(b));
  function start() {
    change('');
    select(0);
    show(true);
  }
  useEffect(() => {
    if (mobile || open) return;
    function shortcut(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k' || e.isComposing || e.defaultPrevented ||
          (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('input,textarea,select'))) ||
          Array.from(document.querySelectorAll('[role="dialog"]')).some(el => el.getClientRects().length)) return;
      e.preventDefault();
      start();
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [mobile, open]);
  function go(path: string) {
    show(false);
    onGo(path);
  }
  return <>
    <button className="jump-trigger" type="button" onClick={start} aria-label="搜索功能" aria-haspopup="dialog">
      <SearchOutlined />搜索功能{!mobile && <kbd>{/mac/i.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>}
    </button>
    <Modal title="搜索功能" open={open} onCancel={() => show(false)} footer={null}
      afterOpenChange={visible => visible && input.current?.focus()} destroyOnHidden>
      <Input ref={input} autoFocus prefix={<SearchOutlined />} placeholder="搜索年费、回款、积分…" allowClear
        aria-label="输入功能名称" role="combobox" aria-expanded="true" aria-controls={id}
        aria-activedescendant={matches.length ? id + '-' + index : undefined}
        value={term} onChange={e => { change(e.target.value); select(0); document.getElementById(id)?.scrollTo(0, 0); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || !matches.length) return;
          if (e.key === 'Enter') { e.preventDefault(); go(matches[index][0]); }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const next = (index + (e.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length;
            select(next);
            document.getElementById(id + '-' + next)?.scrollIntoView({ block: 'nearest' });
          }
        }}/>
      <div id={id} className="jump-results" role="listbox" aria-label="功能列表">
        {matches.map(([url, title, group], i) =>
          <button role="option" tabIndex={-1} aria-selected={i === index} type="button" key={url} id={id + '-' + i} onClick={() => go(url)}>
            <span>{title}</span><small>{group}</small><RightOutlined />
          </button>)}
      </div>
      {!matches.length && <p role="status">没有找到相关功能，试试更短的关键词。</p>}
    </Modal>
  </>;
}
