import { AuthProvider } from './auth-provider';

import { render, screen } from '@/test/test-utils';

vi.mock('@/config/env', () => ({
  env: {
    authDisabled: false,
    oidcAuthority: 'https://identity.example',
    oidcClientId: 'client',
    oidcRedirectUri: 'http://localhost/auth/callback',
  },
}));

it('keeps protected routes closed and shows a retry action when OIDC cannot access storage', () => {
  const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  try {
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage blocked', 'SecurityError');
      },
    });
    render(
      <AuthProvider>
        <p>private page</p>
      </AuthProvider>,
      {
        providerProps: { namespaces: ['auth', 'common'], useRealTranslations: true },
      },
    );
    expect(screen.queryByText('private page')).not.toBeInTheDocument();
    expect(screen.getByRole('heading')).toHaveTextContent(/guardar datos de este sitio/);
    expect(screen.getByRole('button', { name: /reintentar/i })).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    if (original) Object.defineProperty(window, 'sessionStorage', original);
    else Reflect.deleteProperty(window, 'sessionStorage');
    vi.unstubAllGlobals();
  }
});
