import userEvent from '@testing-library/user-event';

import { AuthProfileBuilder } from './auth-profile-builder';

import { render, screen } from '@/test/test-utils';

const state = vi.hoisted(() => ({
  create: vi.fn(),
  test: vi.fn(),
  toastError: vi.fn(),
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

vi.mock('@/mutations/auth-profile-mutations', () => ({
  useCreateAuthProfile: () => ({ mutate: state.create, isPending: false }),
  useUpdateAuthProfile: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteAuthProfile: () => ({ mutate: vi.fn(), isPending: false }),
  useTestAuthProfile: () => ({ mutate: state.test, isPending: false }),
}));

vi.mock('sonner', () => ({
  toast: { error: state.toastError, success: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

async function enterAPIKey() {
  const user = userEvent.setup();
  render(<AuthProfileBuilder />, {
    providerProps: { namespaces: ['settings', 'common'] },
  });
  await user.type(screen.getByLabelText('authProfiles.name'), 'Local profile');
  await user.click(screen.getByRole('button', { name: 'authProfiles.steps.config' }));
  await user.type(screen.getByLabelText('authProfiles.apiKeyForm.secret'), 'synthetic-test-value');
  return user;
}

it('masks the API key in the preview and sends it when saving', async () => {
  const user = await enterAPIKey();

  await user.click(screen.getByText('authProfiles.advancedTitle'));

  expect(screen.queryByText(/synthetic-test-value/)).not.toBeInTheDocument();
  expect(screen.getByText(/"apiKey": "\*\*\*"/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'actions.save' }));
  expect(state.create).toHaveBeenCalledWith(
    expect.objectContaining({
      secretPayload: { apiKey: 'synthetic-test-value' },
    }),
    expect.anything(),
  );
});

it('rejects non-string headers before sending a draft test', async () => {
  const user = await enterAPIKey();
  await user.click(screen.getByRole('button', { name: 'authProfiles.steps.test' }));
  const headers = screen.getByLabelText('authProfiles.testHeadersLabel');
  await user.clear(headers);
  await user.click(headers);
  await user.paste('{"X-Api-Key":123}');
  await user.click(screen.getByRole('button', { name: 'authProfiles.test' }));

  expect(state.toastError).toHaveBeenCalledWith('authProfiles.testInvalidRequest');
  expect(state.test).not.toHaveBeenCalled();

  await user.clear(headers);
  await user.click(headers);
  await user.paste('{"X-Api-Key":"synthetic-test-value"}');
  await user.click(screen.getByRole('button', { name: 'authProfiles.test' }));
  expect(state.test).toHaveBeenCalledWith(
    expect.objectContaining({
      testRequest: expect.objectContaining({ headers: { 'X-Api-Key': 'synthetic-test-value' } }),
    }),
    expect.anything(),
  );
});

it('clears a draft test result when the request is edited', async () => {
  const user = await enterAPIKey();
  state.test.mockImplementationOnce((_, { onSuccess }) => onSuccess({ ok: true, attempted: true }));

  await user.click(screen.getByRole('button', { name: 'authProfiles.steps.test' }));
  await user.click(screen.getByRole('button', { name: 'authProfiles.test' }));
  expect(screen.getByText('authProfiles.testOkBadge')).toBeInTheDocument();

  await user.clear(screen.getByLabelText('authProfiles.testHeadersLabel'));

  expect(screen.queryByText('authProfiles.testOkBadge')).not.toBeInTheDocument();
});
