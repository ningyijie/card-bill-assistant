import { expect, it } from 'vitest';
import { navigationGroups, parentKeys } from './navigation';

it('统一主入口，新增菜单保留在更多，受权限限制的入口不补回', () => {
  const keys = ['/settings', '/bills', '/transactions', '/future', '/cards', '/', '/use', '/email', '/offers'];
  const { primary, extra, settings } = navigationGroups(keys.map((key) => ({ key })));
  expect(primary.map((item) => item.key)).toEqual(['/', '/bills', '/use', '/offers', '/cards']);
  expect(extra).toEqual([{ key: '/future' }]);
  expect(settings).toEqual([{ key: '/settings' }]);
  expect(parentKeys['/transactions']).toBe('/bills');
  expect(navigationGroups([{ key: '/' }]).primary).toEqual([{ key: '/' }]);
});
