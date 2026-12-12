import userEvent from '@testing-library/user-event';

import { RuleBuilder } from './rule-builder';

import { fireEvent, render, screen } from '@/test/test-utils';

const ruleMutationState = vi.hoisted(() => ({
  createMutate: vi.fn(),
  createPending: false,
  deleteMutate: vi.fn(),
  deletePending: false,
  updateMutate: vi.fn(),
  updatePending: false,
}));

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

vi.mock('./rule-conditions-canvas', async () => {
  const React = await import('react');

  return {
    RuleConditionsCanvas: ({
      onChange,
    }: {
      onChange: (value: {
        expression: string;
        metadata: Record<string, unknown>;
        sourceBindings: { segments: unknown[] };
        externalApiBindings: unknown[];
      }) => void;
    }) => {
      React.useEffect(() => {
        onChange({
          expression: 'true',
          metadata: {},
          sourceBindings: { segments: [] },
          externalApiBindings: [],
        });
      }, [onChange]);

      return <div>conditions-canvas</div>;
    },
  };
});

vi.mock('@/mutations/rule-mutations', () => ({
  useCreateRule: () => ({
    mutate: ruleMutationState.createMutate,
    isPending: ruleMutationState.createPending,
  }),
  useDeleteRule: () => ({
    mutate: ruleMutationState.deleteMutate,
    isPending: ruleMutationState.deletePending,
  }),
  useUpdateRule: () => ({
    mutate: ruleMutationState.updateMutate,
    isPending: ruleMutationState.updatePending,
  }),
}));

const feature = {
  id: 'feature-id',
  key: 'feature-a',
  name: 'Feature A',
  description: '',
  enabled: true,
  valueType: 'string' as const,
  defaultValue: '',
  metadata: {},
  tags: [] as { key: string; name: string; color: string }[],
  inputContract: { headers: [] },
  createdAt: '',
  updatedAt: '',
  createdBy: '',
  updatedBy: '',
};

afterEach(() => {
  ruleMutationState.createMutate.mockReset();
  ruleMutationState.deleteMutate.mockReset();
  ruleMutationState.updateMutate.mockReset();
  ruleMutationState.createPending = false;
  ruleMutationState.deletePending = false;
  ruleMutationState.updatePending = false;
});

const rule = {
  id: 'existing',
  name: 'Rule',
  expression: 'authenticated == true',
  value: 'yes',
  metadata: {},
  sourceBindings: { segments: [] },
  externalApiBindings: [],
  updatedAt: '2026-10-11T10:10:02.007234Z',
  createdAt: '',
  priority: 1,
  enabled: true,
};

describe('RuleBuilder priorities and deletion', () => {
  it('lets an existing rule keep a legacy priority when editing its name', () => {
    render(<RuleBuilder feature={feature} rule={{ ...rule, priority: -1 }} />);
    expect(screen.getByLabelText('fields.priority')).toHaveAttribute('aria-invalid', 'false');
    fireEvent.change(screen.getByLabelText('fields.name'), { target: { value: 'New name' } });
    fireEvent.click(screen.getByRole('button', { name: 'actions.save' }));
    expect(ruleMutationState.updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ priority: -1 }) }),
      expect.any(Object),
    );
  });

  it('deletes only the revision that was loaded into the editor', async () => {
    const user = userEvent.setup();
    const view = render(<RuleBuilder feature={feature} rule={rule} />);
    view.rerender(
      <RuleBuilder
        feature={feature}
        rule={{ ...rule, updatedAt: '2026-10-11T10:10:02.907234Z' }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'actions.delete' }));
    await user.click(screen.getByRole('button', { name: 'actions.confirm' }));
    expect(ruleMutationState.deleteMutate).toHaveBeenCalledWith(
      { ruleId: rule.id, expectedUpdatedAt: rule.updatedAt },
      expect.any(Object),
    );
  });

  it('rejects empty, fractional and out of range priorities without truncating the input', () => {
    render(<RuleBuilder feature={feature} rule={rule} />);
    const input = screen.getByLabelText('fields.priority');
    const save = screen.getByRole('button', { name: 'actions.save' });
    for (const value of ['', '1.5', '-1', '10001']) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveValue(value === '' ? null : Number(value));
      expect(input).toHaveAttribute('aria-invalid', 'true');
      fireEvent.click(save);
      expect(ruleMutationState.updateMutate).not.toHaveBeenCalled();
    }
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.click(save);
    expect(ruleMutationState.updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ priority: 0 }) }),
      expect.any(Object),
    );
  });
});

describe('RuleBuilder editing', () => {
  it('sends the original revision after a background refresh while editing', async () => {
    const user = userEvent.setup();
    const view = render(<RuleBuilder feature={feature} rule={rule} />);
    await user.type(screen.getByLabelText('fields.name'), ' edited');
    view.rerender(
      <RuleBuilder
        feature={feature}
        rule={{ ...rule, updatedAt: '2026-10-11T10:10:02.907234Z' }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'actions.save' }));
    expect(ruleMutationState.updateMutate).toHaveBeenCalledWith(
      {
        ruleId: rule.id,
        data: expect.objectContaining({ expectedUpdatedAt: rule.updatedAt, name: 'Rule edited' }),
      },
      expect.any(Object),
    );
  });

  it('renders the rule step with enabled switch', () => {
    render(<RuleBuilder feature={feature} />);

    expect(screen.getByRole('switch', { name: 'fields.enabled' })).toBeInTheDocument();
  });

  it('keeps a new JSON rule editable while its value is incomplete', async () => {
    const user = userEvent.setup();
    render(<RuleBuilder feature={{ ...feature, valueType: 'json', defaultValue: {} }} />);

    await user.type(screen.getByLabelText('fields.name'), 'JSON rule');
    fireEvent.change(screen.getByLabelText('fields.value'), { target: { value: '{' } });
    await user.click(screen.getByRole('button', { name: /expresion/i }));
    const save = screen.getByRole('button', { name: 'actions.save' });
    await user.click(save);
    expect(ruleMutationState.createMutate).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Regla' }));
    const value = screen.getByLabelText('fields.value');
    expect(value).toHaveValue('{');
    fireEvent.change(value, { target: { value: '{"limit":0}' } });
    await user.click(save);
    expect(ruleMutationState.createMutate).toHaveBeenCalledWith(
      expect.objectContaining({ value: { limit: 0 } }),
      expect.any(Object),
    );
  });
});

describe('RuleBuilder rollout', () => {
  it('renders rollout toggle on the rollout step', async () => {
    const user = userEvent.setup();

    render(<RuleBuilder feature={feature} />);

    // Navigate to the rollout step
    const rolloutTab = screen.getByRole('button', { name: /despliegue/i });
    await user.click(rolloutTab);

    expect(screen.getByRole('switch', { name: 'form.rolloutToggle' })).toBeInTheDocument();
  });

  it('remembers the rollout limit while toggling the section', async () => {
    const user = userEvent.setup();

    render(<RuleBuilder feature={feature} />);

    // Navigate to the rollout step
    const rolloutTab = screen.getByRole('button', { name: /despliegue/i });
    await user.click(rolloutTab);

    const rolloutToggle = screen.getByRole('switch', { name: 'form.rolloutToggle' });
    const rolloutInput = screen.getByRole('spinbutton', { name: 'rollout.limitLabel' });

    expect(rolloutInput).toBeDisabled();
    expect(rolloutInput).toHaveValue(100);

    await user.click(rolloutToggle);
    expect(rolloutInput).toBeEnabled();

    fireEvent.change(rolloutInput, { target: { value: '42' } });
    expect(rolloutInput).toHaveValue(42);

    await user.click(rolloutToggle);
    expect(rolloutInput).toBeDisabled();
    expect(rolloutInput).toHaveValue(42);

    await user.click(rolloutToggle);
    expect(rolloutInput).toBeEnabled();
    expect(rolloutInput).toHaveValue(42);
  });
});

describe('RuleBuilder creation', () => {
  it('accepts the empty string as an explicit string rule value', async () => {
    const user = userEvent.setup();
    render(<RuleBuilder feature={feature} />);
    await user.type(screen.getByLabelText('fields.name'), 'Blank title');
    await user.click(screen.getByRole('button', { name: /expresion/i }));
    await user.click(screen.getByRole('button', { name: 'actions.save' }));
    expect(ruleMutationState.createMutate).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Blank title', expressionMode: 'advanced', value: '' }),
      expect.any(Object),
    );
  });

  it('submits the expected payload for a new rule when optional sections are disabled', async () => {
    const user = userEvent.setup();

    render(<RuleBuilder feature={feature} />);

    await user.type(screen.getByLabelText('fields.name'), 'Rule A');
    await user.type(screen.getByLabelText('fields.value'), 'enabled');

    // Navigate to expression step so the mock canvas fires and sets expression='true'
    const expressionTab = screen.getByRole('button', { name: /expresion/i });
    await user.click(expressionTab);

    const saveButtons = screen.getAllByRole('button', { name: /actions\.save/i });
    await user.click(saveButtons[0]);

    expect(ruleMutationState.createMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Rule A',
        enabled: true,
        externalApiBindings: [],
        rolloutPercentage: null,
        value: 'enabled',
      }),
      expect.any(Object),
    );
  });

  it('uses create mutation for a cloned draft instead of updating the original rule', async () => {
    const user = userEvent.setup();

    render(
      <RuleBuilder
        feature={feature}
        initialDraft={{
          name: 'Copia de Rule A',
          priority: 3,
          enabled: true,
          value: 'enabled',
          expression: 'true',
          metadata: { source: 'mcp' },
          sourceBindings: { segments: [{ segmentKey: 'vip', lookupPath: 'user.id' }] },
          externalApiBindings: [
            {
              externalApiKey: 'kyc',
              paramMappings: [{ paramName: 'userId', mode: 'input', inputPath: 'user.id' }],
              failMode: 'open',
              cacheTTL: 60,
            },
          ],
          rolloutEnabled: true,
          rolloutLimit: 25,
        }}
      />,
    );

    expect(screen.getByDisplayValue('Copia de Rule A')).toBeInTheDocument();
    expect(screen.getByDisplayValue('3')).toBeInTheDocument();

    const saveButtons = screen.getAllByRole('button', { name: /actions\.save/i });
    await user.click(saveButtons[0]);

    expect(ruleMutationState.createMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Copia de Rule A',
        priority: 3,
        expression: 'true',
        rolloutPercentage: 25,
      }),
      expect.any(Object),
    );
    expect(ruleMutationState.updateMutate).not.toHaveBeenCalled();
  });
});

describe('RuleBuilder legacy features', () => {
  it('renders even when a legacy feature does not include inputContract', async () => {
    const user = userEvent.setup();

    render(<RuleBuilder feature={{ ...feature, inputContract: undefined as never }} />);

    // Navigate to expression step to see the canvas
    const expressionTab = screen.getByRole('button', { name: /expresion/i });
    await user.click(expressionTab);

    expect(screen.getByText('conditions-canvas')).toBeInTheDocument();
  });
});
