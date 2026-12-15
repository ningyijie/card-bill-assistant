// 仅恢复支持的站内入口，不能把请求参数直接作为跳转地址。
export function sessionDestination({ pathname, search }: { pathname: string; search: string }, authenticated: boolean) {
  const params = new URLSearchParams(search);
  if (/^\/returns\/?$/.test(pathname) || (/^\/use\/?$/.test(pathname) && params.get('pane') === 'returns')
    || (pathname === '/login' && params.get('returns') === '1')) {
    const id = params.get('plan');
    const plan = id && /^[1-9]\d{0,9}$/.test(id) ? id : '';
    return authenticated ? '/returns' + (plan ? '?plan=' + plan : '') : '/login?returns=1' + (plan ? '&plan=' + plan : '');
  }
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const notice = pathname === '/login' ? params.get('notice') : pathname.match(/^\/notice\/([^/]+)\/?$/)?.[1];
  if (notice && (notice === 'test' || uuid.test(notice))) {
    return authenticated ? '/notice/' + notice : '/login?notice=' + notice;
  }
  const capture = params.get('capture');
  if ((pathname === '/login' || pathname === '/bills') && capture && uuid.test(capture)) {
    return (authenticated ? '/bills' : '/login') + '?capture=' + capture;
  }
  return authenticated ? '/' : '/login';
}
