import userEvent from '@testing-library/user-event';

import { FeatureBuilder } from './feature-builder';

import type { Feature } from '@/api/types';

import { fireEvent, render, screen } from '@/test/test-utils';

const featureMutationState = vi.hoisted(() => ({
  createPending: false,
  updatePending: false,
  updateMutate: vi.fn(),
  deletePending: false,
}));

const featureWithHeader: Feature = {
  id: 'feature-headers',
  key: 'feature_headers',
  name: 'Feature with headers',
  description: '',
  enabled: true,
  defaultValue: false,
  valueType: 'boolean',
  accessPolicy: 'public',
  inputContract: {
    headers: [
      {
        headerName: 'X-Student',
        expressionKey: 'student_ref',
        type: 'string',
        required: false,
        label: '',
        description: '',
      },
    ],
  },
  metadata: {},
  tags: [],
  createdAt: '',
  updatedAt: '',
  createdBy: '',
  updatedBy: '',
};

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

vi.mock('@/components/shared/page-header', () => ({
  PageHeader: ({
    title,
    description,
    actions,
  }: {
    title: string;
    description?: string;
    actions?: React.ReactNode;
  }) => (
    <div>
      <h1>{title}</h1>
      {description ? <p>{description}</p> : null}
      {actions}
    </div>
  ),
}));

vi.mock('@/components/shared/tag-combobox', () => ({
  TagCombobox: () => null,
}));

vi.mock('@/mutations/feature-mutations', () => ({
  useCreateFeature: () => ({ mutate: vi.fn(), isPending: featureMutationState.createPending }),
  useUpdateFeature: () => ({
    mutate: featureMutationState.updateMutate,
    isPending: featureMutationState.updatePending,
  }),
  useDeleteFeature: () => ({ mutate: vi.fn(), isPending: featureMutationState.deletePending }),
}));

afterEach(() => {
  featureMutationState.createPending = false;
  featureMutationState.updatePending = false;
  featureMutationState.updateMutate.mockReset();
  featureMutationState.deletePending = false;
});

describe('FeatureBuilder keys', () => {
  it('auto-generates key from name on create', async () => {
    const user = userEvent.setup();

    render(<FeatureBuilder />);

    const nameInput = screen.getByLabelText('fields.name');
    await user.type(nameInput, 'My Cool Feature');

    const keyInput = screen.getByLabelText('fields.key') as HTMLInputElement;
    expect(keyInput.value).toBe('my_cool_feature');
  });

  it('keeps an explicit key when leaving the step and changing the name', async () => {
    const user = userEvent.setup();
    render(<FeatureBuilder />);
    await user.type(screen.getByLabelText('fields.name'), 'Chat de prueba');
    const key = screen.getByLabelText('fields.key');
    await user.clear(key);
    await user.type(key, 'chat_revision');
    await user.click(screen.getByRole('button', { name: 'Valor' }));
    await user.click(screen.getByRole('button', { name: 'Feature' }));
    await user.type(screen.getByLabelText('fields.name'), ' 2');
    expect(screen.getByLabelText('fields.key')).toHaveValue('chat_revision');
  });

  it('normalizes key on manual edit and blur', async () => {
    const user = userEvent.setup();

    render(<FeatureBuilder />);

    const keyInput = screen.getByLabelText('fields.key') as HTMLInputElement;
    await user.type(keyInput, 'Mi Flag.Á_Test@2026---');
    await user.tab();

    expect(keyInput.value).toBe('mi_flag_a_test_2026');
  });
});

describe('FeatureBuilder configuration', () => {
  it('shows evaluation cache controls in the config step', async () => {
    const user = userEvent.setup();

    render(<FeatureBuilder />);

    await user.click(screen.getByRole('button', { name: 'Configuracion' }));

    expect(screen.getByRole('switch', { name: 'cache.feature.enabled' })).toBeInTheDocument();
    expect(screen.getByLabelText('cache.feature.ttl')).toBeInTheDocument();
  });

  it('toggles an environment by keyboard and clears only the requested date', async () => {
    const user = userEvent.setup();
    render(<FeatureBuilder />);
    await user.click(screen.getByRole('button', { name: 'Configuracion' }));
    const environment = screen.getByRole('button', { name: 'environments.production' });
    environment.focus();
    await user.keyboard(' ');
    expect(environment).toHaveAttribute('aria-pressed', 'true');
    const from = screen.getByLabelText('fields.activeFrom');
    const until = screen.getByLabelText('fields.activeUntil');
    fireEvent.change(from, { target: { value: '2027-01-10T12:00' } });
    fireEvent.change(until, { target: { value: '2027-01-11T12:00' } });
    await user.click(screen.getByRole('button', { name: 'actions.remove fields.activeFrom' }));
    expect(from).toHaveValue('');
    expect(until).toHaveValue('2027-01-11T12:00');
    expect(environment).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the header name and derived expression across step changes', async () => {
    const user = userEvent.setup();
    render(<FeatureBuilder />, {
      providerProps: { namespaces: ['features', 'common'], useRealTranslations: true },
    });
    await user.click(screen.getByRole('button', { name: 'Entradas' }));
    await user.click(screen.getByRole('button', { name: 'Agregar encabezado' }));
    await user.type(screen.getByLabelText('Nombre del encabezado'), 'X-Campus');
    await user.click(screen.getByRole('button', { name: 'Valor' }));
    await user.click(screen.getByRole('button', { name: 'Entradas' }));
    expect(screen.getByLabelText('Nombre del encabezado')).toHaveValue('X-Campus');
    expect(screen.getByText('Clave en la expresión: x_campus')).toBeInTheDocument();
  });
});

describe('FeatureBuilder submission', () => {
  it('preserves a partial JSON draft and saves a completed value as JSON', async () => {
    const user = userEvent.setup();
    render(
      <FeatureBuilder
        feature={{
          id: 'json-flag',
          key: 'json_flag',
          name: 'JSON flag',
          description: '',
          enabled: true,
          valueType: 'json',
          defaultValue: { enabled: false },
          accessPolicy: 'public',
          metadata: {},
          tags: [],
          inputContract: { headers: [] },
          createdAt: '',
          updatedAt: '2026-10-11T10:10:02.007234Z',
          createdBy: '',
          updatedBy: '',
        }}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Valor' }));
    const value = screen.getByLabelText('fields.defaultValue');
    const save = screen.getByRole('button', { name: 'actions.save' });
    fireEvent.change(value, { target: { value: '{' } });
    expect(value).toHaveValue('{');
    await user.click(save);
    expect(featureMutationState.updateMutate).not.toHaveBeenCalled();

    fireEvent.change(value, { target: { value: '{"enabled":true}' } });
    await user.click(save);
    expect(featureMutationState.updateMutate).toHaveBeenCalledWith(
      {
        key: 'json_flag',
        data: expect.objectContaining({
          expectedUpdatedAt: '2026-10-11T10:10:02.007234Z',
          defaultValue: { enabled: true },
        }),
      },
      expect.any(Object),
    );
  });

  it('shows the global loading modal while creating a feature', () => {
    featureMutationState.createPending = true;

    render(<FeatureBuilder />);

    expect(screen.getByRole('heading', { name: 'Creando registro' })).toBeInTheDocument();
    expect(
      screen.getByText('Espera un momento mientras completamos la operacion.'),
    ).toBeInTheDocument();
  });
});

it('keeps a saved header expression key when renaming and generates a new key after removal', async () => {
  const user = userEvent.setup();
  const [original] = featureWithHeader.inputContract.headers;
  render(<FeatureBuilder feature={featureWithHeader} />, {
    providerProps: { namespaces: ['features', 'common'], useRealTranslations: true },
  });
  await user.click(screen.getByRole('button', { name: 'Entradas' }));
  fireEvent.change(screen.getByLabelText('Nombre del encabezado'), {
    target: { value: 'X-Student-Number' },
  });
  expect(screen.getByText('Clave en la expresión: student_ref')).toBeInTheDocument();
  const save = screen.getByRole('button', { name: 'Guardar' });
  await user.click(save);
  expect(featureMutationState.updateMutate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        inputContract: expect.objectContaining({
          headers: [{ ...original, headerName: 'X-Student-Number' }],
        }),
      }),
    }),
    expect.any(Object),
  );

  await user.click(screen.getByRole('button', { name: 'Eliminar encabezado X-Student-Number' }));
  await user.click(screen.getByRole('button', { name: 'Agregar encabezado' }));
  await user.type(screen.getByLabelText('Nombre del encabezado'), 'X-Student-Number');
  expect(screen.getByText('Clave en la expresión: x_student_number')).toBeInTheDocument();
  await user.click(save);
  expect(featureMutationState.updateMutate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        inputContract: expect.objectContaining({
          headers: [
            { ...original, headerName: 'X-Student-Number', expressionKey: 'x_student_number' },
          ],
        }),
      }),
    }),
    expect.any(Object),
  );
});

it('shows both request body validation errors in the selected language', async () => {
  const user = userEvent.setup();
  render(<FeatureBuilder feature={featureWithHeader} />, {
    providerProps: { locale: 'en', namespaces: ['features', 'common'], useRealTranslations: true },
  });
  await user.click(screen.getByRole('button', { name: 'Inputs' }));
  const body = screen.getByLabelText('Request body example');
  fireEvent.change(body, { target: { value: '{' } });
  await user.click(screen.getByText('Advanced details'));
  expect(await screen.findByText('The request body example must be valid JSON.')).toBeVisible();
  fireEvent.change(body, { target: { value: '[]' } });
  expect(screen.getByText('The request body example must be a JSON object.')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(featureMutationState.updateMutate).not.toHaveBeenCalled();
});

it('uses the revision that opened the feature draft when a refetch changes the feature', async () => {
  const user = userEvent.setup();
  const original: Feature = {
    id: 'a',
    key: 'sample_flag',
    name: 'Original name',
    description: 'Original description',
    enabled: true,
    valueType: 'boolean',
    defaultValue: true,
    accessPolicy: 'public',
    metadata: {},
    tags: [],
    inputContract: { headers: [] },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00.123456Z',
    createdBy: '',
    updatedBy: '',
  };
  const { rerender } = render(<FeatureBuilder feature={original} />);
  const name = screen.getByLabelText('fields.name');
  fireEvent.change(name, { target: { value: 'My draft name' } });

  rerender(
    <FeatureBuilder
      feature={{
        ...original,
        description: 'Changed by another editor',
        updatedAt: '2026-01-01T00:01:00.123456Z',
      }}
    />,
  );

  expect(name).toHaveValue('My draft name');
  await user.click(screen.getByRole('button', { name: 'actions.save' }));
  expect(featureMutationState.updateMutate).toHaveBeenCalledWith(
    {
      key: original.key,
      data: expect.objectContaining({
        name: 'My draft name',
        description: 'Original description',
        expectedUpdatedAt: original.updatedAt,
      }),
    },
    expect.any(Object),
  );
});

it('saves empty string values and removes a trial only when explicitly turned off', async () => {
  const user = userEvent.setup();
  const feature: Feature = {
    id: 'a',
    key: 'optional_label',
    name: 'Original',
    description: '',
    enabled: true,
    valueType: 'string',
    defaultValue: '',
    trialValue: '',
    trialUntil: '2090-01-01T00:00:00Z',
    accessPolicy: 'public',
    metadata: {},
    tags: [],
    inputContract: { headers: [] },
    createdAt: '',
    updatedAt: '2026-01-01T00:00:00Z',
    createdBy: '',
    updatedBy: '',
  };
  render(<FeatureBuilder feature={feature} />);
  fireEvent.change(screen.getByLabelText('fields.name'), { target: { value: 'New name' } });
  const save = screen.getByRole('button', { name: 'actions.save' });
  await user.click(save);
  expect(featureMutationState.updateMutate).toHaveBeenLastCalledWith(
    {
      key: feature.key,
      data: expect.objectContaining({
        defaultValue: '',
        trialValue: '',
        trialUntil: feature.trialUntil,
      }),
    },
    expect.any(Object),
  );

  await user.click(screen.getByRole('button', { name: 'Configuracion' }));
  await user.click(screen.getByRole('button', { name: 'actions.remove trial.until' }));
  await user.click(screen.getByRole('switch', { name: 'trial.enableValue' }));
  await user.click(save);
  expect(featureMutationState.updateMutate).toHaveBeenLastCalledWith(
    {
      key: feature.key,
      data: expect.objectContaining({
        defaultValue: '',
        trialValue: null,
        trialUntil: null,
      }),
    },
    expect.any(Object),
  );
});
