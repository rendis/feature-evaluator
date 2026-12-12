import { within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AuthProfileBuilder } from '../auth-profiles/auth-profile-builder';
import { ExternalApiBuilder } from '../external-apis/external-api-builder';

import type { AuthProfile, ExternalApi } from '@/api/types';

import { render, screen, waitFor } from '@/test/test-utils';

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('@/hooks/use-unsaved-changes', () => ({
  useUnsavedChanges: () => ({
    handleBack: vi.fn(),
    UnsavedDialog: () => null,
    markClean: vi.fn(),
  }),
}));

const metadata = {
  id: '0a8b7840-f64a-4910-86d8-4bf14fd6e225',
  key: 'existing_resource',
  name: 'Nombre inicial',
  active: true,
  version: 1,
  createdAt: '',
  updatedAt: '',
  createdBy: '',
  updatedBy: '',
};

const profile: AuthProfile = {
  ...metadata,
  type: 'api_key',
  config: { location: 'header', name: 'X-Api-Key' },
  hasSecret: true,
};

const externalApi: ExternalApi = {
  ...metadata,
  request: { method: 'GET', urlTemplate: 'https://example.com/status', headers: [] },
  params: [],
  responseValidation: {
    mode: 'httpCode',
    http: { mode: 'any_2xx' },
    body: { expression: '' },
  },
  hasSecrets: false,
};

const cases = [
  {
    kind: 'auth profile',
    path: '/admin/auth-profiles',
    conflictKey: 'error.authProfileConflict',
    resource: profile,
    editor: (overrides: Partial<typeof metadata> = {}) => (
      <AuthProfileBuilder profile={{ ...profile, ...overrides }} />
    ),
  },
  {
    kind: 'external API',
    path: '/admin/external-apis',
    conflictKey: 'error.externalAPIConflict',
    resource: externalApi,
    editor: (overrides: Partial<typeof metadata> = {}) => (
      <ExternalApiBuilder externalApi={{ ...externalApi, ...overrides }} />
    ),
  },
];

function replyError(status: number, messageKey: string) {
  return Response.json(
    {
      error: { code: 'CONFLICT', message: 'Test API message', messageKey, requestId: 'request-id' },
    },
    { status },
  );
}

afterEach(() => vi.unstubAllGlobals());

it.each(cases)(
  'keeps a stale $kind draft until a confirmed reload succeeds',
  async ({ path, conflictKey, resource, editor }) => {
    const user = userEvent.setup();
    const saveButton = () => screen.getByRole('button', { name: 'Guardar' });
    const reloadButton = () => screen.getByRole('button', { name: 'Recargar versión actual' });
    const reload = async (choice: 'Cancelar' | 'Descartar y recargar') => {
      await user.click(reloadButton());
      const dialog = await screen.findByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: choice }));
    };
    const input = () => screen.getByRole('textbox', { name: 'Nombre' });
    const puts: unknown[] = [];
    let gets = 0;
    const recreated = {
      ...resource,
      id: 'b98c9912-89fe-48b9-a0da-fc585fd1badf',
      name: 'Nombre del servidor',
      version: 1,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toContain(`${path}/${metadata.key}`);
        if (init?.method === 'PUT') {
          puts.push(JSON.parse(String(init.body)));
          return puts.length === 1
            ? replyError(409, conflictKey)
            : Response.json({ ...recreated, version: 2, name: 'Segundo borrador' });
        }
        gets++;
        return gets === 1 ? replyError(503, 'error.unavailable') : Response.json(recreated);
      }),
    );

    const { rerender } = render(editor(), {
      providerProps: {
        locale: 'es',
        useRealTranslations: true,
        namespaces: ['common', 'settings', 'external-apis'],
      },
    });

    await user.clear(input());
    await user.paste('Mi borrador');
    rerender(editor({ name: 'Cambios consultados en segundo plano', version: 2 }));
    expect(input()).toHaveValue('Mi borrador');
    await user.click(saveButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Este registro cambió desde que lo abriste. Tu borrador sigue aquí.',
    );
    expect(puts[0]).toMatchObject({
      expectedId: metadata.id,
      expectedVersion: metadata.version,
      name: 'Mi borrador',
    });
    expect(input()).toHaveValue('Mi borrador');
    expect(saveButton()).toBeDisabled();

    await reload('Cancelar');
    expect(input()).toHaveValue('Mi borrador');
    expect(gets).toBe(0);

    await reload('Descartar y recargar');
    await waitFor(() => expect(gets).toBe(1));
    await waitFor(() => expect(reloadButton()).toBeEnabled());
    expect(input()).toHaveValue('Mi borrador');

    await reload('Descartar y recargar');
    await waitFor(() => expect(input()).toHaveValue(recreated.name));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    await user.clear(input());
    await user.paste('Segundo borrador');
    await user.click(saveButton());
    await waitFor(() =>
      expect(puts[1]).toMatchObject({
        expectedId: recreated.id,
        expectedVersion: recreated.version,
        name: 'Segundo borrador',
      }),
    );
  },
);
