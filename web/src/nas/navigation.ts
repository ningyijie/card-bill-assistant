// 不改动原路由或访问控制。上游追加的菜单项即使尚未分组也保留入口。
export const mainKeys = ['/', '/bills', '/use', '/returns', '/offers', '/cards'];
const syncKeys = ['/email', '/parsers', '/sources'];
export const parentKeys: Record<string, string> = {
  '/transactions': '/bills',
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
