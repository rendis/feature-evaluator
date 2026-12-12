import { act, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense } from 'react';

import type { Workspace } from '@/api/workspaces';

import { ApiClientError } from '@/api/client';
import { workspacesApi } from '@/api/workspaces';
import { Route } from '@/routes/_authenticated/settings/workspaces';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { fireEvent, render, screen, waitFor } from '@/test/test-utils';

const can = vi.hoisted(() => vi.fn(() => false));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ can }) }));

if (!Route.options.component) throw new Error('Expected a route component');
const WorkspacesPage = Route.options.component;

const owned: Workspace = {
  id: '1',
  key: 'beta',
  name: 'Beta',
  description: 'My workspace',
  metadata: { level: 7 },
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-02T13:01:07.124678Z',
  createdBy: 'admin',
  membershipRole: 'owner',
};
const active: Workspace = {
  ...owned,
  id: '2',
  key: 'alpha',
  name: 'Alpha',
  membershipRole: 'viewer',
};
const archived: Workspace = {
  ...owned,
  id: '3',
  key: 'old',
  name: 'Old',
  archivedAt: owned.updatedAt,
};

function setup() {
  const access = vi.spyOn(workspacesApi, 'access').mockResolvedValue({
    data: [active, owned, archived],
    canBootstrap: false,
  });
  useWorkspaceStore.setState({ workspaceKey: active.key });
  render(
    <Suspense>
      <WorkspacesPage />
    </Suspense>,
    {
      providerProps: {
        locale: 'en',
        namespaces: ['common', 'workspaces'],
        useRealTranslations: true,
      },
    },
  );
  return { access, user: userEvent.setup() };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  can.mockReturnValue(false);
  useWorkspaceStore.getState().setWorkspace('');
});

it('uses the target role and restores keyboard focus after cancelling either action', async () => {
  const { user } = setup();
  const edit = await screen.findByRole('button', { name: 'Edit Beta (beta)' });
  const archive = screen.getByRole('button', { name: 'Archive Beta (beta)' });
  expect(screen.queryByRole('button', { name: /Alpha/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Create workspace' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Restore Old (old)' })).toBeEnabled();
  await user.click(edit);
  const name = screen.getByLabelText('Name');
  expect(name).toHaveFocus();
  fireEvent.change(name, { target: { value: 'Unsaved' } });
  await user.keyboard('{Escape}');
  await waitFor(() => expect(edit).toHaveFocus());
  await user.click(edit);
  expect(screen.getByLabelText('Name')).toHaveValue('Beta');
  await user.keyboard('{Escape}');
  await user.click(archive);
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Beta');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(archive).toHaveFocus());
});

it('keeps the draft on conflict and reopens with the latest workspace version', async () => {
  const { access } = setup();
  const edit = await screen.findByRole('button', { name: 'Edit Beta (beta)' });
  const fresh = { ...owned, name: 'Latest', updatedAt: '2025-03-01T00:00:00Z' };
  const update = vi
    .spyOn(workspacesApi, 'update')
    .mockRejectedValueOnce(
      new ApiClientError(409, {
        code: 'CONFLICT',
        messageKey: 'error.workspaceVersionConflict',
        message: 'Conflict',
        requestId: '1',
      }),
    )
    .mockResolvedValue(fresh);
  fireEvent.click(edit);
  access.mockResolvedValue({ data: [active, fresh, archived], canBootstrap: false });
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/Someone changed/);
  expect(update).toHaveBeenCalledWith('beta', {
    name: 'Draft',
    description: owned.description,
    expectedUpdatedAt: owned.updatedAt,
  });
  expect(screen.getByLabelText('Name')).toHaveValue('Draft');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Latest (beta)' }));
  expect(screen.getByLabelText('Name')).toHaveValue('Latest');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(update).toHaveBeenLastCalledWith('beta', {
      name: 'Latest',
      description: owned.description,
      expectedUpdatedAt: fresh.updatedAt,
    }),
  );
});

it('archives only after confirmation and switches to the restored workspace', async () => {
  const { access } = setup();
  const archive = vi.spyOn(workspacesApi, 'archive').mockResolvedValue(undefined);
  const restore = vi.spyOn(workspacesApi, 'restore').mockResolvedValue(undefined);
  fireEvent.click(await screen.findByRole('button', { name: 'Archive Beta (beta)' }));
  expect(archive).not.toHaveBeenCalled();
  access.mockResolvedValue({
    data: [active, { ...owned, archivedAt: owned.updatedAt }, archived],
    canBootstrap: false,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  const restoreButton = await screen.findByRole('button', { name: 'Restore Beta (beta)' });
  expect(archive).toHaveBeenCalledWith('beta');
  expect(useWorkspaceStore.getState().workspaceKey).toBe('alpha');
  access.mockResolvedValue({ data: [active, owned, archived], canBootstrap: false });
  await waitFor(() => expect(restoreButton).toBeEnabled());
  fireEvent.click(restoreButton);
  await waitFor(() => expect(useWorkspaceStore.getState().workspaceKey).toBe('beta'));
  expect(restore).toHaveBeenCalledWith('beta');
});

it('does not let a late restore callback override a subsequent workspace selection', async () => {
  setup();
  let complete!: (value: undefined) => void;
  const pending = new Promise<undefined>((resolve) => {
    complete = resolve;
  });
  const restore = vi.spyOn(workspacesApi, 'restore').mockReturnValue(pending);
  fireEvent.click(await screen.findByRole('button', { name: 'Restore Old (old)' }));
  await waitFor(() => expect(restore).toHaveBeenCalledWith('old'));
  act(() => useWorkspaceStore.getState().setWorkspace('beta'));
  await act(async () => {
    complete(undefined);
    await pending;
  });
  expect(useWorkspaceStore.getState().workspaceKey).toBe('beta');
});

it('allows the current owner to create and sends only the editable fields', async () => {
  can.mockReturnValue(true);
  setup();
  const create = vi.spyOn(workspacesApi, 'create').mockResolvedValue(owned);
  fireEvent.click(await screen.findByRole('button', { name: 'Create workspace' }));
  const name = screen.getByLabelText('Name');
  fireEvent.change(name, { target: { value: 'New space' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith({
      key: 'new_space',
      name: 'New space',
      description: '',
    }),
  );
});
