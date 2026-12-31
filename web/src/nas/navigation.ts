// 不改动原路由或访问控制。上游追加的菜单项即使尚未分组也保留入口。
export const mainKeys = ['/', '/bills', '/use', '/returns', '/cards'];
const syncKeys = ['/data', '/email', '/parsers', '/sources'];
export const parentKeys: Record<string, string> = {
  '/transactions': '/bills', '/spending': '/bills', '/offers': '/use',
};
export function navigationGroups<T extends { key: string }>(menu: T[]) {
  const ordered = (keys: string[]) => keys.flatMap(key => menu.filter(item => item.key === key));
  const primary = ordered(mainKeys);
  const sync = ordered(syncKeys);
  const settings = ordered(['/settings']);
  const grouped = new Set([...primary, ...sync, ...settings]);
  const extra = menu.filter(item => !grouped.has(item) && !Object.hasOwn(parentKeys, item.key));
  return { primary, sync, extra, settings };
}

export const desktopSections: Record<string, string[][]> = {
  '/bills': [['/bills?view=open', '账单中心'], ['/spending', '消费分析'], ['/transactions', '交易明细'], ['/bills?calendar=1', '还款日历']],
  '/use': [['/use?pane=advice', '用卡建议'], ['/use?pane=progress', '达标进度'], ['/offers', '权益优惠'], ['/use?pane=savings', '收益统计']],
  '/returns': [['/returns?view=all', '回款概览'], ['/returns?view=open', '待收消费'], ['/returns?view=receipts', '到账流水']],
  '/cards': [['/cards?tab=list', '我的卡片'], ['/cards?tab=debit', '储蓄卡'], ['/cards?tab=annual', '年费管理'], ['/cards?tab=points', '积分与奖励规则'], ['/cards?tab=value', '持卡价值']],
};
export function desktopSelection(path: string, search: string) {
  const query = new URLSearchParams(search);
  if (path === '/bills' && query.get('diagnosis') === 'ocr') return '/bills?diagnosis=ocr';
  if (path === '/sources' && query.get('tab') === 'wechat-runs') return '/sources?tab=wechat-runs';
  const children = desktopSections[path];
  if (!children) return path;
  return children.find(([target]) => {
    const [field, value] = target.split('?')[1]?.split('=') ?? [];
    return field && query.get(field) === value;
  })?.[0] ?? (path === '/use' ? '/use?pane=progress' : children[0][0]);
}
