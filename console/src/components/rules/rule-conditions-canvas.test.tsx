import { act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { emptyGroup, withBuilderMetadata } from './conditions-builder-types';
import { RuleConditionsCanvas } from './rule-conditions-canvas';

import type { FeatureExpressionSchema } from '@/api/types';

import { expressionApi } from '@/api/expression';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { render, screen, waitFor } from '@/test/test-utils';

const schemaState = vi.hoisted(() => ({
  data: undefined as FeatureExpressionSchema | undefined,
  isFetching: false,
  isError: false,
  refetch: vi.fn(),
}));

afterEach(() => {
  schemaState.data = undefined;
  schemaState.isFetching = false;
  schemaState.isError = false;
});

const queryState = vi.hoisted(() => ({
  useQuery: vi.fn((options?: { queryKey?: unknown[] }) => {
    const firstKey = options?.queryKey?.[0];
    if (firstKey === 'feature-expression-schema') return schemaState;
    if (firstKey === 'external-apis') {
      return {
        data: [
          {
            id: 'api-1',
            key: 'payment-validator',
            name: 'Payment Validator',
            active: true,
            request: { method: 'POST', urlTemplate: 'https://example.com', headers: [] },
            params: [{ name: 'userId', type: 'string', required: true, locations: ['body'] }],
            responseValidation: {
              mode: 'httpCode',
              http: { mode: 'any_2xx' },
              body: { expression: '' },
            },
            hasSecrets: false,
            version: 1,
            createdAt: '',
            updatedAt: '',
            createdBy: '',
            updatedBy: '',
          },
        ],
      };
    }

    return { data: undefined };
  }),
}));

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();

  return {
    ...actual,
    useQuery: queryState.useQuery,
  };
});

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

it('does not dispatch a pending scenario with the next workspace credentials', async () => {
  const { workspaceKey, setWorkspace } = useWorkspaceStore.getState();
  const run = vi
    .spyOn(expressionApi, 'featureTest')
    .mockResolvedValue({ matched: true, result: true });
  try {
    render(
      <RuleConditionsCanvas
        feature={feature}
        initialExpression="true"
        initialMetadata={{}}
        initialSourceBindings={{ segments: [] }}
        onChange={vi.fn()}
      />,
      { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
    );
    const button = screen.getByRole('button', { name: 'Probar regla' });
    expect(button).toBeEnabled();
    await act(async () => {
      fireEvent.click(button);
      setWorkspace('different');
    });
    expect(run).not.toHaveBeenCalled();
  } finally {
    act(() => setWorkspace(workspaceKey));
    run.mockRestore();
  }
});

describe('Rule simulation inputs', () => {
  it('only simulates authentication when explicitly selected for a profile', async () => {
    const user = userEvent.setup();
    const testRule = vi.spyOn(expressionApi, 'featureTest').mockResolvedValue({
      matched: false,
      result: false,
    });
    render(
      <RuleConditionsCanvas
        feature={{ ...feature, authProfileKey: 'workspace-login' }}
        initialExpression="authenticated == true"
        initialMetadata={{}}
        initialSourceBindings={{ segments: [] }}
        onChange={vi.fn()}
      />,
      { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
    );
    const toggle = screen.getByRole('switch', { name: 'Simular autenticación exitosa' });
    const run = screen.getByRole('button', { name: 'Probar regla' });
    expect(toggle).not.toBeChecked();
    await user.click(run);
    await waitFor(() => expect(testRule).toHaveBeenCalledTimes(1));
    expect(testRule.mock.calls[0][1].scenario.authenticated).toBe(false);
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);
    expect(toggle).toBeChecked();
    await user.click(run);
    await waitFor(() => expect(testRule).toHaveBeenCalledTimes(2));
    expect(testRule.mock.calls[1][1].scenario.authenticated).toBe(true);
    testRule.mockRestore();
  });

  it('explains invalid request bodies without forwarding them to the API', async () => {
    const user = userEvent.setup();
    const testRule = vi.spyOn(expressionApi, 'featureTest');
    render(
      <RuleConditionsCanvas
        feature={feature}
        initialExpression="true"
        initialMetadata={{}}
        initialSourceBindings={{ segments: [] }}
        onChange={vi.fn()}
      />,
      { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
    );
    const body = screen.getByRole('textbox', { name: 'Cuerpo de la solicitud' });
    const run = screen.getByRole('button', { name: 'Probar regla' });

    fireEvent.change(body, { target: { value: '{' } });
    await user.click(run);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'El cuerpo de la solicitud no contiene JSON válido.',
    );

    fireEvent.change(body, { target: { value: '[]' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(run);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'El cuerpo de la solicitud debe ser un objeto JSON.',
    );
    fireEvent.change(body, { target: { value: '{"context":{"tenantId":9007199254740993}}' } });
    await user.click(run);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Escribe los identificadores largos entre comillas para conservar todas sus cifras.',
    );
    expect(testRule).not.toHaveBeenCalled();
    testRule.mockRestore();
  });
});

it.each([
  {
    locale: 'es',
    run: 'Probar regla',
    label: 'Resultado de la condición',
    help: 'Para conocer el valor final, evalúa la feature completa.',
  },
  {
    locale: 'en',
    run: 'Test rule',
    label: 'Condition result',
    help: 'Evaluate the full feature to get its final value.',
  },
] as const)(
  'identifies a boolean simulation result for a numeric feature in $locale',
  async ({ locale, run, label, help }) => {
    const testRule = vi.spyOn(expressionApi, 'featureTest').mockResolvedValue({
      matched: true,
      result: true,
    });
    render(
      <RuleConditionsCanvas
        feature={{ ...feature, valueType: 'number', defaultValue: 0 }}
        initialExpression="derived.packs.ampliado == true"
        initialMetadata={{}}
        initialSourceBindings={{ segments: [] }}
        onChange={vi.fn()}
      />,
      { providerProps: { locale, namespaces: ['rules'], useRealTranslations: true } },
    );
    expect(screen.getByText(help, { exact: false })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: run }));
    expect(await screen.findByText(label)).toBeVisible();
    expect(screen.getByText('true', { exact: true })).toBeVisible();
    testRule.mockRestore();
  },
);

describe('Rule simulation results', () => {
  it('clears previous simulation data when the request changes and keeps server diagnostics', async () => {
    const user = userEvent.setup();
    const testRule = vi
      .spyOn(expressionApi, 'featureTest')
      .mockResolvedValueOnce({
        matched: true,
        result: true,
        derived: { packGranted: true, tenantData: 'first-tenant-only' },
        explanation: 'La regla matcheo con los inputs simulados.',
      })
      .mockResolvedValueOnce({
        matched: false,
        result: null,
        error: 'missing required value: tenant.region',
      });
    render(
      <RuleConditionsCanvas
        feature={feature}
        initialExpression="derived.packGranted"
        initialMetadata={{}}
        initialSourceBindings={{ segments: [] }}
        onChange={vi.fn()}
      />,
      { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
    );
    const body = screen.getByRole('textbox', { name: 'Cuerpo de la solicitud' });
    const run = screen.getByRole('button', { name: 'Probar regla' });

    fireEvent.change(body, { target: { value: '{"context":{"tenant":{"id":"tenant_123"}}}' } });
    await user.click(run);
    expect(await screen.findByText(/first-tenant-only/)).toBeInTheDocument();
    expect(screen.getByText('Cumple la condición')).toBeInTheDocument();
    expect(screen.queryByText(/matcheo/)).not.toBeInTheDocument();
    expect(testRule.mock.calls[0][1].scenario.requestBody).toEqual({
      context: { tenant: { id: 'tenant_123' } },
    });

    fireEvent.change(body, { target: { value: '{"context":{"tenant":{"id":"tenant_456"}}}' } });
    expect(screen.queryByText(/first-tenant-only/)).not.toBeInTheDocument();
    expect(screen.queryByText('Cumple la condición')).not.toBeInTheDocument();
    await user.click(run);
    expect(await screen.findByText('missing required value: tenant.region')).toBeInTheDocument();
    expect(testRule.mock.calls[1][1].scenario.requestBody).toEqual({
      context: { tenant: { id: 'tenant_456' } },
    });
    testRule.mockRestore();
  });
});

it('keeps a pack rule editable through loading, retry and a missing field', async () => {
  const user = userEvent.setup();
  const path = 'derived.packs.ampliado';
  const expression = `${path} == true`;
  const emptySchema = { headers: [], requestBody: [], derived: [], advancedMode: true };
  const metadata = withBuilderMetadata(
    {},
    {
      ...emptyGroup(),
      items: [
        {
          id: 'pack-condition',
          kind: 'condition',
          conditionKind: 'static',
          left: { refKind: 'input', category: 'derived', path, label: path, type: 'boolean' },
          operator: '==',
          rightLiteral: 'true',
        },
      ],
    },
  );
  const onChange = vi.fn();
  const editor = () => (
    <RuleConditionsCanvas
      feature={feature}
      initialExpression={expression}
      initialMetadata={metadata}
      initialSourceBindings={{ segments: [] }}
      onChange={onChange}
    />
  );
  schemaState.isFetching = true;
  const view = render(editor(), {
    providerProps: { namespaces: ['rules', 'common'], useRealTranslations: true },
  });
  expect(screen.getByText('Cargando campos de la función…')).toBeVisible();
  expect(screen.getByRole('button', { name: path })).toBeDisabled();
  expect(screen.queryByText(/No disponible/)).not.toBeInTheDocument();

  schemaState.isFetching = false;
  schemaState.isError = true;
  view.rerender(editor());
  expect(screen.getByRole('alert')).toHaveTextContent('Tu borrador se conserva');
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(schemaState.refetch).toHaveBeenCalledOnce();
  schemaState.isError = false;
  schemaState.data = emptySchema;
  view.rerender(editor());
  expect(
    screen.getByRole('button', { name: `${path} · No disponible en el catálogo` }),
  ).toBeVisible();
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ expression, metadata }));

  await user.click(screen.getByRole('combobox', { name: 'Valor' }));
  await user.click(screen.getByRole('option', { name: 'false' }));
  const draft = onChange.mock.lastCall?.[0];
  expect(draft.expression).toContain(path + ' == false');
  schemaState.data = {
    ...emptySchema,
    derived: [{ path, label: 'Pack · ampliado', group: 'derived', type: 'boolean' }],
  };
  view.rerender(editor());
  expect(screen.getByRole('button', { name: 'Pack · ampliado' })).toBeVisible();
  schemaState.isFetching = true;
  view.rerender(editor());
  expect(screen.getByRole('button', { name: 'Pack · ampliado' })).toBeEnabled();
  expect(screen.getByRole('combobox', { name: 'Valor' })).toHaveTextContent('false');
  expect(onChange).toHaveBeenLastCalledWith(draft);
});

describe('RuleConditionsCanvas segment membership', () => {
  it.each(['true', 'false'])('preserves inSegment comparisons to %s in the editor', (value) => {
    const path = 'inSegment("beta_users")';
    const expression = `${path} == ${value}`;
    const onChange = vi.fn();
    render(
      <RuleConditionsCanvas
        feature={feature}
        initialExpression={expression}
        initialMetadata={withBuilderMetadata(
          {},
          {
            id: 'root',
            kind: 'group',
            connector: 'and',
            items: [
              {
                id: 'membership',
                kind: 'condition',
                conditionKind: 'static',
                left: { refKind: 'input', category: 'derived', path, label: path, type: 'boolean' },
                operator: '==',
                rightLiteral: value,
              },
            ],
          },
        )}
        initialSourceBindings={{ segments: [] }}
        onChange={onChange}
      />,
      { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
    );
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ expression, sourceBindings: { segments: [] } }),
    );
    expect(screen.getByRole('button', { name: 'Probar regla' })).toBeEnabled();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });
});

describe('RuleConditionsCanvas saved conditions', () => {
  it('preserves the exact saved condition and bindings when only the scenario changes', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const saved = {
      expression: 'derived.packGranted == true',
      metadata: {
        business: 'retained',
        conditionsBuilder: {
          version: 2,
          root: {
            kind: 'group',
            id: 'root',
            items: [
              {
                kind: 'condition',
                id: 'condition',
                conditionKind: 'static',
                operator: '==',
                rightLiteral: 'true',
                left: {
                  type: 'boolean',
                  category: 'derived',
                  refKind: 'input',
                  path: 'derived.packGranted',
                  label: 'Pack activo',
                },
              },
            ],
            connector: 'and',
          },
        },
      },
      sourceBindings: { segments: [] },
      externalApiBindings: [],
    };
    render(
      <RuleConditionsCanvas
        feature={feature}
        initialExpression={saved.expression}
        initialMetadata={saved.metadata}
        initialSourceBindings={saved.sourceBindings}
        initialExternalApiBindings={saved.externalApiBindings}
        onChange={onChange}
      />,
      { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
    );
    expect(onChange).toHaveBeenLastCalledWith(saved);
    expect(onChange.mock.lastCall?.[0].metadata).toBe(saved.metadata);
    const field = screen.getByRole('textbox', { name: 'Cuerpo de la solicitud' });
    fireEvent.change(field, { target: { value: '{"context":{"tenant":{"id":"A"}}}' } });
    expect(onChange).toHaveBeenLastCalledWith(saved);
    await user.click(screen.getByRole('button', { name: 'Agregar grupo' }));
    expect(onChange.mock.lastCall?.[0].expression).toBe('');
    expect(screen.getByRole('button', { name: 'Probar regla' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Eliminar grupo' }));
    expect(onChange.mock.lastCall?.[0].expression).toBe(saved.expression);
    expect(screen.getByRole('button', { name: 'Probar regla' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Eliminar condición' }));
    expect(onChange.mock.lastCall?.[0].expression).toBe('');
  });
});

describe('RuleConditionsCanvas advanced mode', () => {
  it('hides the return-to-builder action for advanced-only expressions', () => {
    render(
      <RuleConditionsCanvas
        feature={feature}
        initialExpression={'user.age == tenant.maxAge'}
        initialMetadata={{}}
        initialSourceBindings={{ segments: [] }}
        onChange={vi.fn()}
      />,
      { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
    );

    expect(
      screen.queryByRole('button', { name: 'Volver al editor visual' }),
    ).not.toBeInTheDocument();
  });

  it('shows the return-to-builder action only when guided metadata exists', async () => {
    const user = userEvent.setup();

    render(
      <RuleConditionsCanvas
        feature={feature}
        initialExpression={'authenticated == true'}
        initialMetadata={withBuilderMetadata({}, emptyGroup())}
        initialSourceBindings={{ segments: [] }}
        onChange={vi.fn()}
      />,
      { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
    );

    await user.click(screen.getByRole('button', { name: 'Avanzado' }));
    await user.click(await screen.findByRole('button', { name: 'Guardar en avanzado' }));

    expect(screen.getByRole('button', { name: 'Volver al editor visual' })).toBeInTheDocument();
  });
});

describe('RuleConditionsCanvas external API parameters', () => {
  it('rehydrates saved external api params using the server field labels', async () => {
    schemaState.data = {
      headers: [{ path: 'headers.userId', group: 'headers', label: 'User ID', type: 'string' }],
      derived: [],
      requestBody: [],
      advancedMode: true,
    };
    render(
      <RuleConditionsCanvas
        feature={{
          ...feature,
          inputContract: {
            headers: [
              {
                headerName: 'X-User-Id',
                expressionKey: 'userId',
                label: 'Stored label',
                type: 'string',
                required: false,
              },
            ],
          },
        }}
        initialExpression={'externalApi("payment-validator")'}
        initialMetadata={withBuilderMetadata(
          {},
          {
            id: 'root',
            kind: 'group',
            connector: 'and',
            items: [
              {
                id: 'external-api-condition',
                kind: 'condition',
                conditionKind: 'externalApi',
                externalApiKey: 'payment-validator',
                externalApiName: '',
                cacheEnabled: false,
                cacheTTL: 300,
                paramMappings: [],
                negate: false,
              },
            ],
          },
        )}
        initialSourceBindings={{ segments: [] }}
        initialExternalApiBindings={[
          {
            externalApiKey: 'payment-validator',
            cacheEnabled: true,
            cacheTTL: 120,
            paramMappings: [
              {
                paramName: 'userId',
                mode: 'input',
                inputPath: 'headers.userId',
              },
            ],
            failMode: 'open',
          },
        ]}
        onChange={vi.fn()}
      />,
      { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
    );

    expect(await screen.findByText('Parámetros')).toBeInTheDocument();
    expect(screen.getAllByText(/userId/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Payment Validator/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /User ID/ })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Caché de API externa' })).toBeChecked();
    expect(screen.getByDisplayValue('120')).toBeInTheDocument();
  });
});

describe('RuleConditionsCanvas external API policy', () => {
  it.each([
    { cacheEnabled: true, cacheTTL: 120 },
    { cacheEnabled: undefined, cacheTTL: 0 },
  ])(
    'preserves the saved policy with cacheEnabled=$cacheEnabled when negating a call',
    async ({ cacheEnabled, cacheTTL }) => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const binding = {
        externalApiKey: 'no-params',
        paramMappings: [],
        failMode: 'closed' as const,
        cacheEnabled,
        cacheTTL,
      };
      const metadata = withBuilderMetadata(
        {},
        {
          ...emptyGroup(),
          items: [
            {
              id: 'api-condition',
              kind: 'condition',
              conditionKind: 'externalApi',
              externalApiKey: binding.externalApiKey,
              externalApiName: 'No params',
              cacheEnabled: !cacheEnabled,
              cacheTTL: 300,
              paramMappings: [],
              negate: false,
            },
          ],
        },
      );
      render(
        <RuleConditionsCanvas
          feature={feature}
          initialExpression={'externalApi("no-params")'}
          initialMetadata={metadata}
          initialSourceBindings={{ segments: [] }}
          initialExternalApiBindings={[binding]}
          onChange={onChange}
        />,
        { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
      );
      expect(onChange.mock.lastCall?.[0].externalApiBindings).toEqual([binding]);
      await user.click(screen.getByRole('switch', { name: 'Invertir resultado' }));
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          expression: '!externalApi("no-params")',
          externalApiBindings: [{ ...binding, cacheEnabled: Boolean(cacheEnabled) }],
        }),
      );
      expect(screen.getByText('La condición se cumple.')).toBeInTheDocument();
      screen.getByRole('combobox', { name: 'Si la llamada falla' }).focus();
      await user.keyboard('{Enter}');
      await user.click(screen.getByRole('option', { name: 'Devolver verdadero' }));
      expect(screen.getByText('La condición no se cumple.')).toBeInTheDocument();
      expect(onChange.mock.lastCall?.[0].externalApiBindings[0].failMode).toBe('open');
    },
  );
});

describe('manual expression changes', () => {
  it('lets users remove bindings from a previous advanced-only rule', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <RuleConditionsCanvas
        feature={feature}
        initialExpression='externalApi("eligibility") && accounts.tier == user.tier'
        initialMetadata={{ owner: 'team' }}
        initialSourceBindings={{
          segments: [{ segmentKey: 'accounts', lookupPath: 'derived.userId' }],
        }}
        initialExternalApiBindings={[
          { externalApiKey: 'eligibility', failMode: 'closed', paramMappings: [], cacheTTL: 0 },
        ]}
        onChange={onChange}
      />,
      { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Expresión' }), {
      target: { value: 'authenticated' },
    });
    await user.click(screen.getByRole('button', { name: 'Quitar conexión con eligibility' }));
    await user.click(screen.getByRole('button', { name: /Quitar conexión con accounts/ }));
    expect(onChange).toHaveBeenLastCalledWith({
      expression: 'authenticated',
      metadata: { owner: 'team' },
      sourceBindings: { segments: [] },
      externalApiBindings: [],
    });
    expect(screen.queryByRole('button', { name: /Quitar conexión/ })).not.toBeInTheDocument();
  });
  it('keeps manual changes until the user confirms restoring the visual draft', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <RuleConditionsCanvas
        feature={feature}
        initialExpression="authenticated"
        initialMetadata={withBuilderMetadata({}, emptyGroup())}
        initialSourceBindings={{ segments: [] }}
        onChange={onChange}
      />,
      { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
    );
    await user.click(screen.getByRole('button', { name: 'Avanzado' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Expresión' }), {
      target: { value: 'user.age > tenant.limit' },
    });
    await user.click(screen.getByRole('button', { name: 'Guardar en avanzado' }));
    await user.click(screen.getByRole('button', { name: 'Volver al editor visual' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('¿Descartar la edición manual?');
    await user.keyboard('{Escape}');
    expect(onChange.mock.lastCall?.[0].expression).toBe('user.age > tenant.limit');
    await user.click(screen.getByRole('button', { name: 'Volver al editor visual' }));
    await user.click(await screen.findByRole('button', { name: 'Volver al editor visual' }));
    expect(onChange.mock.lastCall?.[0].expression).toBe('authenticated');
  });
});

it('checks a manual expression on blur once without testing external connections', async () => {
  const validate = vi
    .spyOn(expressionApi, 'validate')
    .mockResolvedValue({ valid: false, error: 'Missing comparison value' });
  const featureTest = vi.spyOn(expressionApi, 'featureTest');
  const { unmount } = render(
    <RuleConditionsCanvas
      feature={feature}
      initialExpression="user.id =="
      initialMetadata={{}}
      initialSourceBindings={{ segments: [] }}
      onChange={vi.fn()}
    />,
    { providerProps: { namespaces: ['rules'], useRealTranslations: true } },
  );
  const input = screen.getByRole('textbox', { name: 'Expresión' });
  fireEvent.blur(input);
  expect(await screen.findByText('Missing comparison value')).toBeVisible();
  expect(input).toHaveAttribute('aria-invalid', 'true');
  fireEvent.blur(input);
  expect(validate).toHaveBeenCalledTimes(1);
  expect(featureTest).not.toHaveBeenCalled();
  unmount();
  expect(validate.mock.calls[0][1]?.aborted).toBe(true);
  featureTest.mockRestore();
  validate.mockRestore();
});
