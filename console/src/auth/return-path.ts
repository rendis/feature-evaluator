/** Only internal destinations can resume a sign-in flow. */
export function returnPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/';
  if (value.includes('\\')) return '/';
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin || url.pathname.startsWith('//')) return '/';
    if (/^\/(login|auth)(\/|$)/.test(url.pathname)) return '/';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}

export function callbackDestination(state: unknown) {
  return state && typeof state === 'object' && 'redirect' in state
    ? returnPath(state.redirect)
    : '/';
}
