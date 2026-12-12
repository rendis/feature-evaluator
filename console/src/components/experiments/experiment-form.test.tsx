import userEvent from '@testing-library/user-event';

import { ExperimentForm } from './experiment-form';

import type { Experiment } from '@/api/types';

import { fireEvent, render, screen } from '@/test/test-utils';

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/hooks/use-unsaved-changes', () => ({
  useUnsavedChanges: () => ({ handleBack: vi.fn(), markClean: vi.fn(), UnsavedDialog: () => null }),
}));

const mutationState = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/mutations/experiment-mutations', () => ({
  useCreateExperiment: () => ({ mutate: mutationState.create, isPending: false }),
  useUpdateExperiment: () => ({ mutate: mutationState.update, isPending: false }),
}));

describe('ExperimentForm cache controls', () => {
  it('sends lookup cache settings with the create payload', async () => {
    const user = userEvent.setup();

    render(<ExperimentForm features={[{ key: 'feature-a', valueType: 'number' }]} />, {
      providerProps: { namespaces: ['experiments', 'common'] },
    });

    await user.type(screen.getByLabelText('form.name'), 'Experiment cache');
    await user.type(screen.getByLabelText('form.description'), 'Desc');
    await user.selectOptions(screen.getByLabelText('form.featureKey'), 'feature-a');

    const [control, treatment] = screen.getAllByLabelText('form.variantValue');
    await user.type(control, '0');
    await user.type(treatment, '5.5');

    const cacheSwitch = screen.getByRole('switch', { name: 'cache.lookup.enabled' });
    await user.click(cacheSwitch);
    const ttlInput = screen.getByLabelText('cache.lookup.ttl');
    await user.clear(ttlInput);
    await user.type(ttlInput, '180');

    await user.click(screen.getByRole('button', { name: 'form.create' }));

    expect(mutationState.create).toHaveBeenCalledWith(
      expect.objectContaining({
        featureKey: 'feature-a',
        variants: [
          { key: 'control', weight: 50, value: 0 },
          { key: 'treatment', weight: 50, value: 5.5 },
        ],
        lookupCacheEnabled: true,
        lookupCacheTTLSeconds: 180,
      }),
      expect.any(Object),
    );
  });
});

describe('ExperimentForm variant types', () => {
  const draft: Experiment = {
    id: 'exp',
    name: 'Test',
    description: '',
    workspaceKey: 'default',
    featureKey: 'flag',
    status: 'draft',
    metrics: [],
    variants: [],
    createdAt: '',
    updatedAt: '',
    createdBy: '',
  };

  it.each([
    { valueType: 'boolean', values: [false, true] },
    { valueType: 'number', values: [0, 5.5] },
    { valueType: 'string', values: ['false', '10'] },
    { valueType: 'json', values: [{ enabled: false }, [1, 2]] },
  ] as const)('round-trips $valueType values in a draft', async ({ valueType, values }) => {
    const variants = values.map((value, i) => ({ key: String(i), value, weight: 50 }));
    render(
      <ExperimentForm
        features={[{ key: 'flag', valueType }]}
        experiment={{ ...draft, variants }}
      />,
    );
    if (valueType === 'boolean') {
      expect(screen.getAllByRole('combobox')).toHaveLength(2);
    }
    await userEvent.click(screen.getByRole('button', { name: 'form.save' }));
    expect(mutationState.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ variants }),
      expect.any(Object),
    );
  });

  it('blocks starting a draft until its changed variant is restored', () => {
    const onDraftBusyChange = vi.fn();
    const variants = [
      { key: 'control', value: 0, weight: 50 },
      { key: 'treatment', value: 5, weight: 50 },
    ];
    render(
      <ExperimentForm
        features={[{ key: 'flag', valueType: 'number' }]}
        experiment={{ ...draft, variants }}
        onDraftBusyChange={onDraftBusyChange}
      />,
    );
    expect(onDraftBusyChange).toHaveBeenLastCalledWith(false);
    const [control, treatment] = screen.getAllByLabelText('form.variantValue');
    fireEvent.change(treatment, { target: { value: '10' } });
    expect(control).toHaveValue(0);
    expect(onDraftBusyChange).toHaveBeenLastCalledWith(true);
    fireEvent.change(treatment, { target: { value: '5' } });
    expect(onDraftBusyChange).toHaveBeenLastCalledWith(false);
  });

  it('blocks malformed JSON before creating an experiment', async () => {
    mutationState.create.mockClear();
    const user = userEvent.setup();
    render(<ExperimentForm features={[{ key: 'flag', valueType: 'json' }]} />);
    await user.type(screen.getByLabelText('form.name'), 'JSON');
    await user.selectOptions(screen.getByLabelText('form.featureKey'), 'flag');
    const [control, treatment] = screen.getAllByLabelText('form.variantValue');
    fireEvent.change(control, { target: { value: '{' } });
    fireEvent.change(treatment, { target: { value: '{}' } });
    await user.click(screen.getByRole('button', { name: 'form.create' }));
    expect(mutationState.create).not.toHaveBeenCalled();
  });
});

it('blocks weights that do not sum to 100 until the draft is corrected', async () => {
  mutationState.create.mockClear();
  const user = userEvent.setup();
  render(<ExperimentForm features={[{ key: 'flag', valueType: 'string' }]} />);
  await user.type(screen.getByLabelText('form.name'), 'Weights');
  await user.selectOptions(screen.getByLabelText('form.featureKey'), 'flag');
  const [controlWeight] = screen.getAllByLabelText('form.weight');
  fireEvent.change(controlWeight, { target: { value: '30' } });
  await user.click(screen.getByRole('button', { name: 'form.create' }));
  const error = screen.getByRole('alert');
  expect(error).toHaveTextContent('form.weightSum');
  expect(error).toHaveFocus();
  expect(mutationState.create).not.toHaveBeenCalled();

  fireEvent.change(controlWeight, { target: { value: '50' } });
  await user.click(screen.getByRole('button', { name: 'form.create' }));
  expect(mutationState.create).toHaveBeenCalledOnce();
});

it('prevents editing or submitting a read-only draft', () => {
  mutationState.create.mockClear();
  render(<ExperimentForm readOnly features={[]} />);
  expect(screen.getByLabelText('form.name')).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'form.create' })).not.toBeInTheDocument();
  const form = screen.getByLabelText('form.name').closest('form');
  if (!form) throw new Error('Experiment form did not render');
  fireEvent.submit(form);
  expect(mutationState.create).not.toHaveBeenCalled();
});
