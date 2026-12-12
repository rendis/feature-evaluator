import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';

import { emptyGroup, emptyStaticCondition, withBuilderMetadata } from './conditions-builder-types';

import type { Feature } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { expressionApi } from '@/api/expression';
import { featuresApi } from '@/api/features';
import { rulesApi } from '@/api/rules';
import { hasUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { expressionQueries } from '@/queries/expression-queries';
import { externalApiQueries } from '@/queries/external-api-queries';
import { featureQueries } from '@/queries/feature-queries';
import { segmentQueries } from '@/queries/segment-queries';
import { Route } from '@/routes/_authenticated/features/$featureKey/rules/$ruleId.edit';
import { fireEvent, render, screen, waitFor } from '@/test/test-utils';

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: () => ({ featureKey: 'checkout', ruleId: 'beta' }),
  }),
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => vi.fn(),
}));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ can: () => true }) }));

const path = 'derived.packGranted';
const feature: Feature = {
  id: 'feature',
  key: 'checkout',
  name: 'Checkout',
  description: '',
  enabled: true,
  valueType: 'string',
  defaultValue: '',
  metadata: {},
  tags: [],
  inputContract: { headers: [] },
  createdAt: '',
  updatedAt: '',
  createdBy: '',
  updatedBy: '',
  rules: [
    {
      id: 'beta',
      name: 'Beta',
      priority: 1,
      enabled: true,
      value: 'yes',
      expression: `${path} == true`,
      sourceBindings: { segments: [] },
      externalApiBindings: [],
      createdAt: '',
      updatedAt: '2026-10-11T10:10:02.007234Z',
      metadata: withBuilderMetadata(
        {},
        {
          ...emptyGroup(),
          items: [
            {
              ...emptyStaticCondition(),
              left: { refKind: 'input', category: 'derived', path, label: path, type: 'boolean' },
              rightLiteral: 'true',
            },
          ],
        },
      ),
    },
  ],
};

function openEditor(initial = feature) {
  const Editor = Route.options.component;
  if (!Editor) throw new Error('Missing editor');
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(featureQueries.detail(feature.key).queryKey, initial);
  client.setQueryData(segmentQueries.catalog().queryKey, []);
  client.setQueryData(externalApiQueries.list().queryKey, []);
  client.setQueryData(expressionQueries.featureSchema(feature.key).queryKey, {
    headers: [],
    requestBody: [],
    derived: [],
    advancedMode: true,
  });
  render(
    <QueryClientProvider client={client}>
      <Editor />
    </QueryClientProvider>,
    {
      providerProps: { namespaces: ['rules', 'common'], useRealTranslations: true },
    },
  );
  return userEvent.setup();
}

afterEach(() => vi.restoreAllMocks());

it('keeps the editable draft when another editor deletes the rule before saving', async () => {
  const refresh = vi.spyOn(featuresApi, 'get').mockResolvedValue({ ...feature, rules: [] });
  vi.spyOn(rulesApi, 'update').mockRejectedValue(
    new ApiClientError(409, {
      code: 'CONFLICT',
      messageKey: 'error.ruleConflict',
      message: 'Conflict',
      requestId: 'test',
    }),
  );
  const conflict = vi.spyOn(toast, 'error');
  const user = openEditor();
  await user.type(screen.getByLabelText('Nombre'), ' local');
  await user.click(screen.getByRole('button', { name: 'Guardar' }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(conflict).toHaveBeenCalledWith(expect.stringContaining('Copia tus cambios')),
  );
  expect(screen.getByLabelText('Nombre')).toHaveValue('Beta local');
  expect(hasUnsavedChanges()).toBe(true);
});

it('reports an unknown rule when opening the editor without an existing draft', () => {
  openEditor({ ...feature, rules: [] });
  expect(screen.getByText('No encontrado')).toBeInTheDocument();
});

it('keeps the visual conditions behind a manual expression across editor steps', async () => {
  vi.spyOn(expressionApi, 'validate').mockResolvedValue({ valid: true });
  const user = openEditor();
  const click = (name: string) => user.click(screen.getByRole('button', { name }));
  await click('Expresión');
  await click('Avanzado');
  const manual = 'user.age > tenant.limit';
  fireEvent.change(await screen.findByRole('textbox', { name: 'Expresión' }), {
    target: { value: manual },
  });
  await click('Guardar en avanzado');
  await click('Despliegue');
  await click('Expresión');
  expect(screen.getByRole('textbox', { name: 'Expresión' })).toHaveValue(manual);
  await click('Volver al editor visual');
  await user.click(await screen.findByRole('button', { name: 'Volver al editor visual' }));
  expect(screen.getByText(`${path} == true`)).toBeInTheDocument();
});
