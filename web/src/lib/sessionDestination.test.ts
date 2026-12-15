import { expect, it } from 'vitest';
import { sessionDestination } from './sessionDestination';

it('回款提醒和旧入口重新登录后仍指向原计划', () => {
  for (const url of ['/returns?plan=27', '/use?pane=returns&plan=27']) {
    const login = sessionDestination(new URL(url, 'https://example.test'), false);
    expect(login).toBe('/login?returns=1&plan=27');
    expect(sessionDestination(new URL(login, 'https://example.test'), true)).toBe('/returns?plan=27');
  }
  expect(sessionDestination({ pathname: '/login', search: '?returns=1&plan=https://example.test' }, true)).toBe('/returns');
  expect(sessionDestination({ pathname: '/use', search: '?pane=savings' }, false)).toBe('/login');
});
