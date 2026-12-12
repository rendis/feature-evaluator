import { act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';

import { ExternalApiBuilder } from './external-api-builder';
import * as language from './response-expression-language';

import type { ReactNode } from 'react';

import { fireEvent, render, screen, waitFor } from '@/test/test-utils';

const externalApiMutationState = vi.hoisted(() => ({
  createMutate: vi.fn(),
  createPending: false,
  updateMutate: vi.fn(),
  updatePending: false,
  deleteMutate: vi.fn(),
  deletePending: false,
  testMutate: vi.fn(),
}));
const fetchMock = vi.hoisted(() => vi.fn());
const navigateMock = vi.hoisted(() => vi.fn());
const unsavedChangesState = vi.hoisted(() => ({
  handleBack: vi.fn(),
  hookMock: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}));

vi.mock('@/hooks/use-unsaved-changes', () => ({
  useUnsavedChanges: (options: unknown) => {
    unsavedChangesState.hookMock(options);

    return {
      handleBack: unsavedChangesState.handleBack,
      UnsavedDialog: () => null,
      markClean: vi.fn(),
    };
  },
}));

vi.mock('@/components/shared/page-header', () => ({
  PageHeader: ({
    title,
    description,
    actions,
  }: {
    title: string;
    description?: string;
    actions?: ReactNode;
  }) => (
    <div>
      <h1>{title}</h1>
      {description ? <p>{description}</p> : null}
      {actions}
    </div>
  ),
}));

vi.mock('@/mutations/external-api-mutations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/mutations/external-api-mutations')>()),
  useCreateExternalApi: () => ({
    mutate: externalApiMutationState.createMutate,
    isPending: externalApiMutationState.createPending,
  }),
  useUpdateExternalApi: () => ({
    mutate: externalApiMutationState.updateMutate,
    isPending: externalApiMutationState.updatePending,
  }),
  useDeleteExternalApi: () => ({
    mutate: externalApiMutationState.deleteMutate,
    isPending: externalApiMutationState.deletePending,
  }),
}));

function mockJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

const existingExternalApi = {
  id: 'api-existing',
  key: 'eligibility_api',
  name: 'Eligibility API',
  active: true,
  request: {
    method: 'POST' as const,
    urlTemplate: 'https://api.example.com/check',
    headers: [],
    bodyTemplate: {},
  },
  params: [],
  responseValidation: {
    mode: 'both' as const,
    http: { mode: 'any_2xx' as const, codes: [] },
    body: {
      expression: 'response.body.approved == true',
      schema: {},
      sampleResponseText: '',
    },
  },
  hasSecrets: false,
  version: 1,
  createdAt: '',
  updatedAt: '',
  createdBy: '',
  updatedBy: '',
};

const expressionProfileFixture = {
  keywords: ['and', 'or', 'not', 'true', 'false', 'null', 'nil'],
  symbols: [
    { path: 'response', type: 'object', description: 'Response envelope.' },
    { path: 'response.status', type: 'number', description: 'HTTP status code.' },
    {
      path: 'response.header',
      type: 'object',
      description: 'Normalized response headers.',
    },
    { path: 'response.body', type: 'unknown', description: 'Parsed response body.' },
  ],
  actions: [
    {
      id: 'bool-eq-true',
      label: '== true',
      category: 'comparison',
      appliesTo: ['boolean'],
      template: '{{path}} == true',
      priority: 100,
    },
    {
      id: 'bool-eq-false',
      label: '== false',
      category: 'comparison',
      appliesTo: ['boolean'],
      template: '{{path}} == false',
      priority: 99,
    },
    {
      id: 'bool-ne-true',
      label: '!= true',
      category: 'comparison',
      appliesTo: ['boolean'],
      template: '{{path}} != true',
      priority: 98,
    },
    {
      id: 'bool-ne-false',
      label: '!= false',
      category: 'comparison',
      appliesTo: ['boolean'],
      template: '{{path}} != false',
      priority: 97,
    },
    {
      id: 'nullable-eq-null',
      label: '== null',
      category: 'literal',
      appliesTo: ['boolean', 'string', 'number', 'array', 'object', 'unknown', 'null'],
      template: '{{path}} == null',
      priority: 80,
    },
    {
      id: 'nullable-ne-null',
      label: '!= null',
      category: 'literal',
      appliesTo: ['boolean', 'string', 'number', 'array', 'object', 'unknown', 'null'],
      template: '{{path}} != null',
      priority: 79,
    },
  ],
};

const testResponse = {
  ok: true,
  attempted: true,
  httpStatus: 200,
  details: {
    request: {
      method: 'POST',
      url: 'https://api.example.com/check',
      headers: {},
      body: { user_id: '123' },
    },
    responseBody: { approved: true },
    responseText: '{"approved":true}',
    responseHeaders: { 'Content-Type': 'application/json' },
  },
};

beforeAll(() => {
  vi.stubGlobal('fetch', fetchMock);
});

beforeEach(() => {
  fetchMock.mockReset();
  externalApiMutationState.testMutate.mockResolvedValue(testResponse);
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/admin/external-apis/test')) {
      const body = JSON.parse(String(init?.body));
      return mockJsonResponse(await externalApiMutationState.testMutate(body, init));
    }
    if (url.includes('/admin/external-apis/expression-profile')) {
      return mockJsonResponse(expressionProfileFixture);
    }

    if (url.includes('/admin/external-apis/expression/validate')) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const expression = String(body.expression ?? '');
      return mockJsonResponse(
        expression === 'response.body.results =='
          ? { valid: false, error: 'invalid response condition' }
          : { valid: true },
      );
    }

    throw new Error(`Unhandled fetch in test: ${url}`);
  });
});

afterEach(() => {
  externalApiMutationState.createMutate.mockReset();
  externalApiMutationState.updateMutate.mockReset();
  externalApiMutationState.deleteMutate.mockReset();
  externalApiMutationState.testMutate.mockReset();
  externalApiMutationState.createPending = false;
  externalApiMutationState.updatePending = false;
  externalApiMutationState.deletePending = false;
  vi.restoreAllMocks();
  navigateMock.mockReset();
  unsavedChangesState.handleBack.mockReset();
  unsavedChangesState.hookMock.mockReset();
  fetchMock.mockReset();
  vi.useRealTimers();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('schema and expression editing', () => {
  it('shows the empty schema card and opens the schema modal', async () => {
    const user = userEvent.setup();

    render(<ExternalApiBuilder />);

    await user.click(screen.getByRole('button', { name: 'steps.validation' }));

    expect(screen.getByRole('button', { name: 'actions.configureSchema' })).toBeInTheDocument();
    expect(screen.getByText('schemaModal.emptySchemaTitle')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'actions.configureSchema' }));

    expect(screen.getByText('schemaModal.title')).toBeInTheDocument();
  });

  it('shows the schema preview card when an api already has schema configured', async () => {
    const user = userEvent.setup();

    render(
      <ExternalApiBuilder
        externalApi={{
          ...existingExternalApi,
          id: 'api-1',
          responseValidation: {
            mode: 'both',
            http: { mode: 'any_2xx', codes: [] },
            body: {
              expression: 'response.body.approved == true',
              schema: {
                type: 'object',
                properties: {
                  approved: { type: 'boolean' },
                },
              },
              sampleResponseText: '{\n  "approved": true\n}',
            },
          },
        }}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'steps.validation' }));

    expect(screen.getByRole('button', { name: 'actions.editSchema' })).toBeInTheDocument();
    expect(screen.getByText(/"approved": \{/)).toBeInTheDocument();
    expect(screen.getByText(/"type": "boolean"/)).toBeInTheDocument();
  });
});

describe('draft save and navigation', () => {
  it('keeps save disabled until there are persisted changes and pulses on first activation', async () => {
    const user = userEvent.setup();

    render(<ExternalApiBuilder />);

    const saveButton = screen.getByRole('button', { name: 'actions.save' });
    const nameInput = screen.getAllByRole('textbox')[0];

    expect(saveButton).toBeDisabled();

    await user.type(nameInput, 'Eligibility API');

    expect(saveButton).toBeEnabled();
    expect(saveButton).toHaveClass('animate-pulse', 'motion-reduce:animate-none');
    await user.clear(nameInput);
    expect(saveButton).toBeDisabled();
    expect(unsavedChangesState.hookMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ isDirty: false }),
    );
  });

  it('resets the draft to clean state after a successful update', async () => {
    const user = userEvent.setup();
    externalApiMutationState.updateMutate.mockImplementation((_variables, options) => {
      options?.onSuccess?.({
        ...existingExternalApi,
        name: 'Eligibility API Updated',
      });
    });

    render(<ExternalApiBuilder externalApi={existingExternalApi} />);

    const saveButton = screen.getByRole('button', { name: 'actions.save' });
    const nameInput = screen.getAllByRole('textbox')[0];

    expect(saveButton).toBeDisabled();

    await user.type(nameInput, ' Updated');

    expect(saveButton).toBeEnabled();

    await user.click(saveButton);

    expect(externalApiMutationState.updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        key: existingExternalApi.key,
        data: expect.objectContaining({
          key: existingExternalApi.key,
          name: 'Eligibility API Updated',
        }),
      }),
      expect.any(Object),
    );
    await waitFor(() => expect(saveButton).toBeDisabled());
    expect(navigateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '/settings/external-apis/$key',
        params: { key: existingExternalApi.key },
      }),
    );
  });
});

describe('wizard navigation', () => {
  it('protects an incomplete JSON draft even when the saved request body was empty', async () => {
    const user = userEvent.setup();
    render(<ExternalApiBuilder externalApi={existingExternalApi} />);
    await user.click(screen.getByRole('button', { name: 'steps.request' }));
    const body = screen.getByLabelText('sections.body');
    fireEvent.change(body, { target: { value: '{"draft":' } });
    expect(unsavedChangesState.hookMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ isDirty: true }),
    );
    await user.click(screen.getByRole('button', { name: 'actions.save' }));
    expect(externalApiMutationState.updateMutate).not.toHaveBeenCalled();
    expect(body).toHaveValue('{"draft":');
    fireEvent.change(body, { target: { value: '{ }' } });
    expect(unsavedChangesState.hookMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ isDirty: false }),
    );
  });

  it('routes back through the unsaved changes guard when the draft is dirty', async () => {
    const user = userEvent.setup();

    render(<ExternalApiBuilder />);

    const nameInput = screen.getAllByRole('textbox')[0];

    await user.type(nameInput, 'Eligibility API');
    await user.click(screen.getByRole('button', { name: 'actions.back' }));

    expect(unsavedChangesState.handleBack).toHaveBeenCalledTimes(1);
    expect(unsavedChangesState.hookMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        isDirty: true,
        backTo: '/settings/external-apis',
        blockNavigation: true,
      }),
    );
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('keeps previous and next in the tab header disabled at the ends and never replaces next with save', async () => {
    const user = userEvent.setup();

    render(<ExternalApiBuilder />);

    expect(screen.getByRole('button', { name: 'actions.previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'actions.next' })).toBeEnabled();
    expect(screen.getAllByRole('button', { name: 'actions.save' })).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'actions.next' }));
    await user.click(screen.getByRole('button', { name: 'actions.next' }));
    await user.click(screen.getByRole('button', { name: 'actions.next' }));

    expect(screen.getByRole('button', { name: 'steps.test' })).toHaveAttribute(
      'data-active',
      'true',
    );
    expect(screen.getByRole('button', { name: 'actions.previous' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'actions.next' })).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'actions.save' })).toHaveLength(1);
  });
});

describe('request and variables', () => {
  it('stretches the request body editor and secrets panel to the available height', async () => {
    const user = userEvent.setup();
    const { container } = render(<ExternalApiBuilder />);

    await user.click(screen.getByRole('button', { name: 'steps.request' }));

    const bodyTextarea = container.querySelector('textarea');
    expect(bodyTextarea?.parentElement).toHaveClass('h-full', 'min-h-[400px]');

    const secretsPanel = screen.getByText('sections.secrets').closest('.fe-panel-subtle');
    expect(secretsPanel).toHaveClass('h-full', 'min-h-[400px]');
  });

  it('shows only url variables in detected parameters and exposes the variables manager', () => {
    render(
      <ExternalApiBuilder
        externalApi={{
          ...existingExternalApi,
          id: 'api-3',
          request: {
            method: 'POST',
            urlTemplate: 'https://api.{{env}}.example.com/users/{{user_id}}?campus={{campus_code}}',
            headers: [{ keyTemplate: 'Authorization', valueTemplate: 'Bearer {{token_value}}' }],
            bodyTemplate: {
              channel: '{{channel_code}}',
            },
          },
          params: [
            { name: 'env', type: 'string', required: true, locations: ['url'], urlKind: 'domain' },
            {
              name: 'user_id',
              type: 'string',
              required: true,
              locations: ['url'],
              urlKind: 'path',
            },
            {
              name: 'campus_code',
              type: 'string',
              required: false,
              locations: ['url'],
              urlKind: 'query',
            },
            { name: 'token_value', type: 'string', required: false, locations: ['header'] },
            { name: 'channel_code', type: 'string', required: false, locations: ['body'] },
          ],
          responseValidation: {
            mode: 'both',
            http: { mode: 'any_2xx', codes: [] },
            body: {
              expression: 'response.body.approved == true',
              schema: {},
              sampleResponseText: '',
            },
          },
        }}
      />,
    );

    expect(screen.getByRole('button', { name: 'actions.variablesManager' })).toBeInTheDocument();
    expect(screen.getAllByText('{{env}}').length).toBeGreaterThan(0);
    expect(screen.getAllByText('{{user_id}}').length).toBeGreaterThan(0);
    expect(screen.getAllByText('{{campus_code}}').length).toBeGreaterThan(0);
    expect(screen.queryByText('{{token_value}}')).not.toBeInTheDocument();
    expect(screen.queryByText('{{channel_code}}')).not.toBeInTheDocument();
  });
});

describe('test inputs and request changes', () => {
  it('keeps header hints when applying a sample but discards them after a URL change', async () => {
    const user = userEvent.setup();
    const catalog = vi.spyOn(language, 'buildResponseExpressionCatalog');
    render(<ExternalApiBuilder externalApi={existingExternalApi} />);
    const step = (name: string) => user.click(screen.getByRole('button', { name }));
    await step('steps.test');
    await step('actions.test');
    await user.click(await screen.findByRole('button', { name: 'actions.useResponseAsSchema' }));
    expect(catalog).toHaveBeenLastCalledWith(
      expect.objectContaining({ responseHeaderKeys: ['Content-Type'] }),
    );
    await step('steps.test');
    await step('actions.test');
    expect(await screen.findByText('badges.passed')).toBeInTheDocument();
    await step('steps.urlMethod');
    fireEvent.change(screen.getByLabelText('fields.url'), {
      target: { value: 'https://api.example.com/other' },
    });
    await step('steps.validation');
    expect(catalog).toHaveBeenLastCalledWith(expect.objectContaining({ responseHeaderKeys: [] }));
    await step('steps.test');
    expect(screen.queryByText('badges.passed')).not.toBeInTheDocument();
  });

  it('drops completed and in-flight results when inputs change', async () => {
    const user = userEvent.setup();
    const notify = vi.spyOn(toast, 'success');
    render(
      <ExternalApiBuilder
        externalApi={{
          ...existingExternalApi,
          expressionVariables: [{ name: 'campus_code', type: 'string', required: true }],
        }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'steps.test' }));
    const input = screen.getByLabelText('campus_code');
    await user.type(input, 'north');
    expect(screen.getByRole('button', { name: 'actions.save' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'actions.test' }));
    expect(await screen.findByText('badges.passed')).toBeInTheDocument();
    await user.clear(input);
    expect(screen.queryByText('badges.passed')).not.toBeInTheDocument();

    let finish!: (result: typeof testResponse) => void;
    externalApiMutationState.testMutate.mockReturnValueOnce(
      new Promise<typeof testResponse>((resolve) => {
        finish = resolve;
      }),
    );
    await user.type(input, 'west');
    await user.click(screen.getByRole('button', { name: 'actions.test' }));
    expect(await screen.findByRole('button', { name: 'actions.testing' })).toBeDisabled();
    await user.clear(input);
    await act(async () => finish(testResponse));
    await user.type(input, 'south');
    expect(screen.queryByText('badges.passed')).not.toBeInTheDocument();
    expect(notify).toHaveBeenCalledTimes(1);
  });
});

describe('live testing', () => {
  it('shares the real test result between step 4 and the schema modal', async () => {
    const user = userEvent.setup();

    render(
      <ExternalApiBuilder
        externalApi={{
          ...existingExternalApi,
          id: 'api-2',
          params: [{ name: 'user_id', type: 'string', required: false, locations: ['body'] }],
          responseValidation: {
            mode: 'both',
            http: { mode: 'any_2xx', codes: [] },
            body: {
              expression: 'response.body.approved == true',
              schema: {},
              sampleResponseText: '',
            },
          },
        }}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'steps.test' }));
    await user.click(screen.getByRole('button', { name: 'actions.test' }));

    expect(await screen.findByText('actions.useResponseAsSchema')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'steps.validation' }));
    await user.click(screen.getByRole('button', { name: 'actions.configureSchema' }));
    await user.click(screen.getByRole('button', { name: 'schemaModal.tabs.test' }));

    expect(screen.getAllByText('actions.useResponseAsSchema').length).toBeGreaterThan(0);
    expect(screen.getByText(/https:\/\/api\.example\.com\/check/)).toBeInTheDocument();
  });
});

describe('schema testing', () => {
  it('does not report a successful schema fetch as a passed validation', async () => {
    const user = userEvent.setup();
    const notify = vi.spyOn(toast, 'success');
    render(<ExternalApiBuilder externalApi={existingExternalApi} />);
    await user.click(screen.getByRole('button', { name: 'steps.validation' }));
    await user.click(screen.getByRole('button', { name: 'actions.configureSchema' }));
    await user.click(screen.getByRole('button', { name: 'schemaModal.tabs.test' }));
    await user.click(screen.getByRole('button', { name: 'actions.test' }));
    expect(await screen.findByText('actions.useResponseAsSchema')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'steps.test' }));
    expect(screen.queryByText('badges.passed')).not.toBeInTheDocument();
    expect(notify).not.toHaveBeenCalledWith('messages.testPassed');
  });

  it('runs schema test without requiring a response expression', async () => {
    const user = userEvent.setup();

    render(
      <ExternalApiBuilder
        externalApi={{
          ...existingExternalApi,
          id: 'api-4',
          params: [{ name: 'user_id', type: 'string', required: false, locations: ['body'] }],
          responseValidation: {
            mode: 'both',
            http: { mode: 'any_2xx', codes: [] },
            body: {
              expression: '',
              schema: {},
              sampleResponseText: '',
            },
          },
        }}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'steps.validation' }));
    await user.click(screen.getByRole('button', { name: 'actions.configureSchema' }));
    await user.click(screen.getByRole('button', { name: 'schemaModal.tabs.test' }));
    await user.click(screen.getByRole('button', { name: 'actions.test' }));

    expect(externalApiMutationState.testMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        responseValidation: {
          mode: 'httpCode',
          http: { mode: 'any_2xx', codes: [] },
          body: {
            expression: '',
            schema: { type: 'object' },
            sampleResponseText: '{}',
          },
        },
      }),
      expect.any(Object),
    );
  });
});

describe('CodeMirror mounting', () => {
  it('mounts the CodeMirror expression editor with the current expression', async () => {
    const user = userEvent.setup();

    render(
      <ExternalApiBuilder
        externalApi={{
          ...existingExternalApi,
          id: 'api-5',
          params: [],
          responseValidation: {
            mode: 'both',
            http: { mode: 'any_2xx', codes: [] },
            body: {
              expression: 'response.body.results.campus_premium_pack.',
              schema: {
                type: 'object',
                properties: {
                  results: {
                    type: 'object',
                    properties: {
                      campus_premium_pack: { type: 'boolean' },
                    },
                  },
                },
              },
              sampleResponseText: '{\n  "results": {\n    "campus_premium_pack": true\n  }\n}',
            },
          },
        }}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'steps.validation' }));

    await waitFor(() => {
      expect(document.querySelector('.cm-content')).not.toBeNull();
    });

    const editor = document.querySelector('.cm-content') as HTMLElement;
    await user.click(editor);

    expect(editor.textContent).toContain('response.body.results.campus_premium_pack.');
  });
});

describe('expression validation', () => {
  it('shows inline validation errors from the expression validator', async () => {
    const user = userEvent.setup();

    render(
      <ExternalApiBuilder
        externalApi={{
          ...existingExternalApi,
          id: 'api-6',
          params: [],
          responseValidation: {
            mode: 'both',
            http: { mode: 'any_2xx', codes: [] },
            body: {
              expression: 'response.body.results ==',
              schema: {
                type: 'object',
                properties: {
                  results: { type: 'object' },
                },
              },
              sampleResponseText: '{\n  "results": {}\n}',
            },
          },
        }}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'steps.validation' }));

    expect(await screen.findByText('invalid response condition')).toBeInTheDocument();
  });
});

describe('test variable serialization', () => {
  it('includes manual variables in test inputs and serializes them separately from params', async () => {
    const user = userEvent.setup();

    render(
      <ExternalApiBuilder
        externalApi={{
          ...existingExternalApi,
          id: 'api-7',
          request: {
            method: 'POST',
            urlTemplate: 'https://api.example.com/check',
            headers: [],
            bodyTemplate: {
              user_id: '{{user_id}}',
            },
          },
          params: [{ name: 'user_id', type: 'string', required: false, locations: ['body'] }],
          expressionVariables: [{ name: 'campus_code', type: 'string', required: true }],
          responseValidation: {
            mode: 'both',
            http: { mode: 'any_2xx', codes: [] },
            body: {
              expression: 'vars.campus_code == "north"',
              schema: { type: 'object' },
              sampleResponseText: '{}',
            },
          },
        }}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'steps.test' }));

    expect(screen.getByText(/campus_code/)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/campus_code/), 'north');
    await user.click(screen.getByRole('button', { name: 'actions.test' }));

    expect(externalApiMutationState.testMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        params: [{ name: 'user_id', type: 'string', required: false, locations: ['body'] }],
        expressionVariables: [{ name: 'campus_code', type: 'string', required: true }],
        paramValues: { campus_code: 'north' },
      }),
      expect.any(Object),
    );
  });
});

describe('request secrets', () => {
  it('masks a stored secret and sends an explicit replacement', async () => {
    const user = userEvent.setup();
    const api = {
      ...existingExternalApi,
      hasSecrets: true,
      request: {
        ...existingExternalApi.request,
        headers: [{ keyTemplate: 'Authorization', valueTemplate: 'Bearer {{secret.token}}' }],
      },
    };
    render(<ExternalApiBuilder externalApi={api} />);
    await user.click(screen.getByRole('button', { name: 'steps.request' }));

    const secret = screen.getByLabelText('{{secret.token}}');
    expect(secret).toHaveValue('');
    expect(secret).toHaveAttribute('placeholder', '••••••••');
    const save = screen.getByRole('button', { name: 'actions.save' });
    expect(save).toBeDisabled();
    await user.type(secret, 'temporary');
    expect(save).toBeEnabled();
    await user.clear(secret);
    expect(save).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'fields.replaceSecrets' }));
    await user.type(secret, 'replacement-test-value');
    await user.click(screen.getByRole('button', { name: 'actions.save' }));
    expect(externalApiMutationState.updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          replaceSecret: true,
          secretPayload: { token: 'replacement-test-value' },
        }),
      }),
      expect.any(Object),
    );
  });
});

it('removes the request header identified by the accessible name', async () => {
  const user = userEvent.setup();
  render(
    <ExternalApiBuilder
      externalApi={{
        ...existingExternalApi,
        request: {
          ...existingExternalApi.request,
          headers: [
            { keyTemplate: 'X-Workspace', valueTemplate: 'test' },
            { keyTemplate: 'Accept', valueTemplate: 'application/json' },
          ],
        },
      }}
    />,
    { providerProps: { namespaces: ['external-apis', 'common'], useRealTranslations: true } },
  );

  await user.click(screen.getByRole('button', { name: '2. Solicitud' }));
  await user.click(screen.getByRole('button', { name: 'Eliminar encabezado X-Workspace' }));
  expect(
    screen.queryByRole('button', { name: 'Eliminar encabezado X-Workspace' }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Eliminar encabezado Accept' })).toBeEnabled();
});

it('keeps JSON formatting visible and usable by keyboard in the request editor', async () => {
  const user = userEvent.setup();
  render(<ExternalApiBuilder externalApi={existingExternalApi} />);

  await user.click(screen.getByRole('button', { name: 'steps.request' }));
  const body = screen.getByRole('textbox', { name: 'sections.body' });
  fireEvent.change(body, { target: { value: '{"customer":1}' } });

  const format = screen.getByRole('button', { name: 'actions.formatJson' });
  expect(format).toHaveTextContent('actions.formatJson');
  format.focus();
  await user.keyboard('{Enter}');
  expect(body).toHaveValue('{\n  "customer": 1\n}');
});
