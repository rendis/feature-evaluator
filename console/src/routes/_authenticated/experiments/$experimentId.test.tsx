import { QueryClient, QueryClientProvider, useSuspenseQuery } from '@tanstack/react-query';
import { act, Suspense } from 'react';
import { toast } from 'sonner';

import type { Experiment, Feature } from '@/api/types';

import { experimentsApi } from '@/api/experiments';
import { featuresApi } from '@/api/features';
import { ExperimentDetail } from '@/components/experiments/experiment-detail';
import { experimentQueries } from '@/queries/experiment-queries';
import { fireEvent, render, screen, waitFor } from '@/test/test-utils';

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
}));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ can: () => true }) }));
vi.mock('@/hooks/use-unsaved-changes', () => ({
  useUnsavedChanges: () => ({
    handleBack: vi.fn(),
    markClean: vi.fn(),
    UnsavedDialog: () => null,
  }),
}));

afterEach(() => vi.restoreAllMocks());

function setupDraft(): Experiment {
  const feature: Feature = {
    key: 'flag',
    id: 'feat',
    name: 'Flag',
    description: '',
    enabled: true,
    valueType: 'boolean',
    defaultValue: false,
    metadata: {},
    tags: [],
    accessPolicy: 'public',
    inputContract: { headers: [] },
    createdAt: '',
    updatedAt: '',
    createdBy: '',
    updatedBy: '',
  };
  vi.spyOn(featuresApi, 'get').mockResolvedValue(feature);
  return {
    id: 'exp',
    workspaceKey: 'default',
    featureKey: 'flag',
    name: 'Original',
    description: '',
    status: 'draft',
    metrics: [],
    variants: [
      { key: 'control', weight: 50, value: false },
      { key: 'treatment', weight: 50, value: true },
    ],
    createdAt: '',
    updatedAt: '2026-09-15T17:45:00.123456Z',
    createdBy: '',
  };
}

it('preserves a draft and prevents saving when a newer experiment has already started', async () => {
  const experiment = setupDraft();
  vi.spyOn(experimentsApi, 'results').mockResolvedValue({
    experimentId: experiment.id,
    totalExposures: 0,
    totalConversions: 0,
    variants: [],
    isSignificant: false,
  });
  const update = vi.spyOn(experimentsApi, 'update').mockResolvedValue(experiment);
  const client = new QueryClient();
  const page = (data: Experiment) => (
    <QueryClientProvider client={client}>
      <Suspense fallback={<p>Loading</p>}>
        <ExperimentDetail experiment={data} />
      </Suspense>
    </QueryClientProvider>
  );
  const { rerender } = render(page(experiment));
  const name = await screen.findByLabelText('form.name');
  fireEvent.change(name, { target: { value: 'My draft name' } });

  rerender(page({ ...experiment, status: 'running' }));
  expect(screen.getByRole('alert')).toHaveTextContent('form.draftStatusChanged');
  expect(screen.getByLabelText('form.name')).toHaveValue('My draft name');
  expect(screen.getByRole('button', { name: 'form.save' })).toBeDisabled();
  expect(await screen.findByRole('table')).toBeInTheDocument();
  expect(update).not.toHaveBeenCalled();
});

function LoadedExperiment({ id }: { id: string }) {
  const { data } = useSuspenseQuery(experimentQueries.detail(id));
  return <ExperimentDetail experiment={data} />;
}

it.each([
  { locale: 'es', label: 'Nombre', save: 'Guardar', message: /El experimento cambió/ },
  { locale: 'en', label: 'Name', save: 'Save', message: /The experiment changed/ },
] as const)(
  'keeps the opening revision after a refetch and reports a conflict in $locale',
  async ({ locale, label, save, message }) => {
    const draft = setupDraft();
    const latest = { ...draft, name: 'Other edit', updatedAt: '2026-09-15T17:45:00.123457Z' };
    const read = vi.spyOn(experimentsApi, 'get').mockResolvedValue(latest);
    const write = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        Response.json({ error: { messageKey: 'error.experimentConflict' } }, { status: 409 }),
      );
    const notify = vi.spyOn(toast, 'error');
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const { queryKey } = experimentQueries.detail(draft.id);
    client.setQueryData(queryKey, draft);
    render(
      <QueryClientProvider client={client}>
        <Suspense fallback={<p>Loading</p>}>
          <LoadedExperiment id={draft.id} />
        </Suspense>
      </QueryClientProvider>,
      {
        providerProps: { useRealTranslations: true, locale, namespaces: ['experiments', 'common'] },
      },
    );
    fireEvent.change(await screen.findByLabelText(label), { target: { value: 'My edit' } });
    await act(() => client.invalidateQueries({ queryKey }));
    expect(await screen.findByRole('heading', { name: latest.name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: save }));

    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.stringMatching(message)));
    expect(write).toHaveBeenCalledOnce();
    const [url, request] = write.mock.calls[0];
    expect(url).toEqual(expect.stringMatching(/\/admin\/experiments\/exp$/));
    expect(request?.method).toBe('PUT');
    expect(JSON.parse(String(request?.body))).toMatchObject({
      name: 'My edit',
      expectedUpdatedAt: draft.updatedAt,
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText(label)).toHaveValue('My edit');
  },
);
