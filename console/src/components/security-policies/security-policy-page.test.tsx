import { waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { SecurityPolicyPage, SecurityPolicyRoutePage } from './security-policy-page';

import type { ReactNode } from 'react';

import { ApiClientError } from '@/api/client';
import { render, screen } from '@/test/test-utils';

interface MockSecurityPolicy {
  corsOrigins: {
    managed: string[] | null;
    inherited: string[] | null;
    effective: string[] | null;
  };
  updatedAt?: string;
  updatedBy: string;
}

function currentOrigin() {
  return window.location.origin;
}

const state = vi.hoisted(
  (): {
    canManageSecurity: boolean;
    policy: MockSecurityPolicy;
    mutate: ReturnType<typeof vi.fn>;
    refetch: ReturnType<typeof vi.fn>;
    toastSuccess: ReturnType<typeof vi.fn>;
    toastError: ReturnType<typeof vi.fn>;
  } => ({
    canManageSecurity: true,
    policy: {
      corsOrigins: {
        managed: ['http://localhost'],
        inherited: ['https://inherited.example.com'],
        effective: ['https://inherited.example.com', 'http://localhost'],
      },
      updatedAt: '2026-03-23T12:00:00Z',
      updatedBy: 'owner@example.com',
    },
    mutate: vi.fn(),
    refetch: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
  }),
);

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useSuspenseQuery: vi.fn(() => ({ data: state.policy, refetch: state.refetch })),
  };
});

vi.mock('@tanstack/react-router', () => ({
  Navigate: ({ to }: { to: string }) => <div>redirect:{to}</div>,
}));

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({
    can: (permission: string) => permission === 'security.manage' && state.canManageSecurity,
  }),
}));

vi.mock('@/mutations/security-policy-mutations', () => ({
  useUpdateSecurityPolicy: () => ({
    mutate: state.mutate,
    isPending: false,
  }),
}));

vi.mock('@/components/shared/page-header', () => ({
  PageHeader: ({
    title,
    description,
    actions,
  }: {
    title: string;
    description: string;
    actions: ReactNode;
  }) => (
    <div>
      <h1>{title}</h1>
      <p>{description}</p>
      {actions}
    </div>
  ),
}));

vi.mock('@/components/shared/confirm-dialog', () => ({
  ConfirmDialog: ({
    open,
    title,
    description,
    onConfirm,
  }: {
    open: boolean;
    title?: string;
    description?: string;
    onConfirm: () => void;
  }) =>
    open ? (
      <div>
        <p>{title}</p>
        <p>{description}</p>
        <button type="button" onClick={onConfirm}>
          confirm-warning
        </button>
      </div>
    ) : null,
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi
      .fn()
      .mockImplementation((...args: unknown[]) =>
        (state.toastSuccess as (...a: unknown[]) => void)(...args),
      ),
    error: vi
      .fn()
      .mockImplementation((...args: unknown[]) =>
        (state.toastError as (...a: unknown[]) => void)(...args),
      ),
  },
}));

beforeEach(() => {
  state.canManageSecurity = true;
  state.policy = {
    corsOrigins: {
      managed: [currentOrigin()],
      inherited: [],
      effective: [currentOrigin()],
    },
    updatedAt: '2026-03-23T12:00:00Z',
    updatedBy: 'owner@example.com',
  };
  state.mutate.mockReset();
  state.refetch.mockReset().mockResolvedValue({});
  state.toastSuccess.mockReset();
  state.toastError.mockReset();
});

describe('SecurityPolicyRoutePage', () => {
  it('redirects non-owners to access denied', () => {
    state.canManageSecurity = false;

    render(<SecurityPolicyRoutePage />, {
      providerProps: { namespaces: ['security-policies', 'common'] },
    });

    expect(screen.getByText('redirect:/auth/access-denied')).toBeInTheDocument();
  });
});

describe('Editing CORS origins', () => {
  it('renders inherited values disabled and excludes them from the mutation payload', async () => {
    const user = userEvent.setup();
    state.policy = {
      corsOrigins: {
        managed: [currentOrigin()],
        inherited: ['https://inherited.example.com'],
        effective: ['https://inherited.example.com', currentOrigin()],
      },
      updatedAt: '2026-03-23T12:00:00Z',
      updatedBy: 'owner@example.com',
    };

    render(<SecurityPolicyPage />, {
      providerProps: { namespaces: ['security-policies', 'common'] },
    });

    expect(screen.getByRole('button', { name: 'https://inherited.example.com' })).toBeDisabled();

    await user.type(screen.getByPlaceholderText('cors.placeholder'), 'https://billing.example.com');
    await user.click(screen.getByRole('button', { name: 'cors.add' }));
    await user.click(screen.getByRole('button', { name: 'actions.save' }));

    expect(state.mutate).toHaveBeenCalledWith(
      {
        corsOrigins: [currentOrigin(), 'https://billing.example.com'],
        expectedUpdatedAt: state.policy.updatedAt,
      },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('shows a destructive warning before removing the current browser origin', async () => {
    const user = userEvent.setup();

    render(<SecurityPolicyPage />, {
      providerProps: { namespaces: ['security-policies', 'common'] },
    });

    await user.click(
      screen.getAllByRole('button', {
        name: 'managed.removeValue',
      })[0],
    );
    await user.click(screen.getByRole('button', { name: 'actions.save' }));

    expect(screen.getByText('warning.title')).toBeInTheDocument();
    expect(state.mutate).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'confirm-warning' }));
    expect(state.mutate).toHaveBeenCalledWith(
      { corsOrigins: [], expectedUpdatedAt: state.policy.updatedAt },
      expect.anything(),
    );
  });

  it('surfaces mutation errors through toast', async () => {
    const user = userEvent.setup();

    render(<SecurityPolicyPage />, {
      providerProps: { namespaces: ['security-policies', 'common'] },
    });

    await user.type(screen.getByPlaceholderText('cors.placeholder'), 'https://billing.example.com');
    await user.click(screen.getByRole('button', { name: 'cors.add' }));
    await user.click(screen.getByRole('button', { name: 'actions.save' }));

    const [, options] = state.mutate.mock.calls[0];
    options.onError(new Error('boom'));

    expect(state.toastError).toHaveBeenCalledWith('messages.saveError');
  });
});

describe('Loading policy', () => {
  it('preserves an unsaved origin across a policy refetch with the same managed origins', async () => {
    const user = userEvent.setup();
    const view = render(<SecurityPolicyPage />, {
      providerProps: { namespaces: ['security-policies', 'common'] },
    });
    await user.type(screen.getByPlaceholderText('cors.placeholder'), 'https://billing.example.com');
    await user.click(screen.getByRole('button', { name: 'cors.add' }));

    const corsOrigins = state.policy.corsOrigins;
    state.policy = {
      ...state.policy,
      corsOrigins: { ...corsOrigins, managed: [...(corsOrigins.managed ?? [])] },
    };
    view.rerender(<SecurityPolicyPage />);

    await user.click(screen.getByRole('button', { name: 'actions.save' }));
    expect(state.mutate).toHaveBeenCalledWith(
      {
        corsOrigins: [currentOrigin(), 'https://billing.example.com'],
        expectedUpdatedAt: state.policy.updatedAt,
      },
      expect.anything(),
    );
  });

  it('handles null lists from the API without crashing', () => {
    state.policy = {
      corsOrigins: {
        managed: null,
        inherited: null,
        effective: null,
      },
      updatedAt: undefined,
      updatedBy: '',
    };

    render(<SecurityPolicyPage />, {
      providerProps: { namespaces: ['security-policies', 'common'] },
    });

    expect(screen.getAllByText('managed.empty')[0]).toBeInTheDocument();
  });
});

it('preserves pending and added origins if a refetch changes the saved list', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<SecurityPolicyPage />, {
    providerProps: { namespaces: ['security-policies', 'common'] },
  });
  const input = screen.getByPlaceholderText('cors.placeholder');
  await user.type(input, 'https://local.example.com');
  await user.click(screen.getByRole('button', { name: 'cors.add' }));
  await user.type(input, 'https://unfinished.example.com');
  const incoming = 'https://remote.example.com';
  state.policy = {
    ...state.policy,
    corsOrigins: { managed: [incoming], inherited: [], effective: [incoming] },
  };
  rerender(<SecurityPolicyPage />);

  expect(screen.getByRole('alert')).toHaveTextContent('conflict.message');
  expect(screen.getAllByText('https://local.example.com')).not.toHaveLength(0);
  expect(input).toHaveValue('https://unfinished.example.com');
  expect(screen.getByRole('button', { name: 'actions.save' })).toBeDisabled();
  expect(state.mutate).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'conflict.reload' }));
  await user.click(screen.getByRole('button', { name: 'confirm-warning' }));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(state.refetch).toHaveBeenCalledWith({ throwOnError: true });
  expect(input).toHaveValue('');
  expect(screen.getAllByText(incoming)).not.toHaveLength(0);
});

it('uses a create-only revision and preserves the draft after a write conflict or failed reload', async () => {
  state.policy.updatedAt = undefined;
  state.mutate.mockImplementation((_payload, options) => {
    options.onError(
      new ApiClientError(409, {
        code: 'CONFLICT',
        message: 'Security policy changed',
        messageKey: 'error.securityPolicyConflict',
        requestId: 'test',
      }),
    );
  });
  state.refetch.mockRejectedValueOnce(new Error('Network error'));
  const user = userEvent.setup();
  render(<SecurityPolicyPage />, {
    providerProps: { namespaces: ['security-policies', 'common'] },
  });
  const input = screen.getByPlaceholderText('cors.placeholder');
  await user.type(input, 'https://local.example.com');
  await user.click(screen.getByRole('button', { name: 'cors.add' }));
  await user.type(input, 'https://unfinished.example.com');
  await user.click(screen.getByRole('button', { name: 'actions.save' }));

  expect(state.mutate).toHaveBeenCalledWith(
    {
      corsOrigins: [currentOrigin(), 'https://local.example.com'],
      expectedUpdatedAt: '0001-01-01T00:00:00Z',
    },
    expect.anything(),
  );
  expect(screen.getByRole('alert')).toHaveTextContent('conflict.message');
  await user.click(screen.getByRole('button', { name: 'conflict.reload' }));
  await user.click(screen.getByRole('button', { name: 'confirm-warning' }));

  await waitFor(() => expect(state.toastError).toHaveBeenCalledWith('conflict.reloadError'));
  expect(screen.getByRole('alert')).toHaveTextContent('conflict.message');
  expect(screen.getByRole('button', { name: 'actions.save' })).toBeDisabled();
  expect(input).toHaveValue('https://unfinished.example.com');
  expect(screen.getAllByText('https://local.example.com')).not.toHaveLength(0);
});
