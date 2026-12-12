import { callbackDestination, returnPath } from './return-path';

describe('authentication destinations', () => {
  it('preserves the original route, search and fragment', () => {
    const redirect = '/features/chat/rules/new?copy=abc#condition';
    expect(callbackDestination({ redirect })).toBe(redirect);
  });

  it.each([
    null,
    {},
    'https://example.org',
    '//example.org',
    '/\\example.org',
    '/foo/..//example.org',
    '/login',
    '/auth/callback',
  ])('discards non-app or recursive destinations (%s)', (value) => {
    expect(returnPath(value)).toBe('/');
    expect(callbackDestination({ redirect: value })).toBe('/');
  });
});
