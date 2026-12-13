// 不改动原路由或访问控制。上游追加的菜单项即使尚未分组也保留入口。
export const mainKeys = ['/', '/bills', '/use', '/offers', '/cards'];
export const parentKeys: Record<string, string> = {
  '/transactions': '/bills', '/email': '/settings', '/parsers': '/settings', '/sources': '/settings',
};
export function navigationGroups<T extends { key: string }>(menu: T[]) {
  const primary = mainKeys.flatMap((key) => menu.filter((item) => item.key === key));
  const extra = menu.filter(({ key }) => key !== '/settings' && !mainKeys.includes(key) && !Object.hasOwn(parentKeys, key));
  const settings = menu.filter(({ key }) => key === '/settings');
  return { primary, extra, settings };
}
