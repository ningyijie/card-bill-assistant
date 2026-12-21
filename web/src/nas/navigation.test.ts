import { expect, it } from 'vitest';
import { navigationGroups, parentKeys } from './navigation';

it('统一主入口，新增菜单保留在更多，受权限限制的入口不补回', () => {
  const keys = ['/settings', '/bills', '/transactions', '/future', '/cards', '/', '/use', '/email', '/offers', '/returns'];
  const { primary, sync, extra, settings } = navigationGroups(keys.map((key) => ({ key })));
  expect(primary.map((item) => item.key)).toEqual(['/', '/bills', '/use', '/returns', '/cards']);
  expect(extra).toEqual([{ key: '/future' }]);
  expect(sync).toEqual([{ key: '/email' }]);
  expect(settings).toEqual([{ key: '/settings' }]);
  expect(parentKeys['/offers']).toBe('/use');
  expect(parentKeys['/transactions']).toBe('/bills');
  expect(navigationGroups([{ key: '/' }]).primary).toEqual([{ key: '/' }]);
});

it('同步工具独立于设置，按固定顺序显示并分别高亮', () => {
  const keys = ['/parsers', '/settings', '/sources', '/email'];
  const { sync, extra } = navigationGroups(keys.map(key => ({ key })));
  expect(sync.map(item => item.key)).toEqual(['/email', '/parsers', '/sources']);
  expect(sync.every(({ key }) => !(key in parentKeys))).toBe(true);
  expect(extra).toEqual([]);
});
