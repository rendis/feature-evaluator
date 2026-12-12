import userEvent from '@testing-library/user-event';

import { ApiKeyTable } from './api-key-table';

import type { ApiKey } from '@/api/types';

import { apiKeysApi } from '@/api/apikeys';
import { render, screen, waitFor } from '@/test/test-utils';

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ can: () => true }),
}));

const active: ApiKey = {
  id: '1',
  name: 'automation',
  type: 'admin',
  description: '',
  permissions: ['features.read'],
  prefix: 'test',
  createdBy: 'admin@example.test',
  createdAt: '2024-01-01T00:00:00Z',
  expiresAt: null,
  lastUsedAt: null,
  revoked: false,
};

it.each([
  { expiresAt: null, canRotate: true },
  { expiresAt: '2024-01-02T00:00:00Z', canRotate: false },
])('limits rotation by expiration ($expiresAt)', async ({ expiresAt, canRotate }) => {
  const user = userEvent.setup();
  render(<ApiKeyTable apiKeys={[{ ...active, expiresAt }]} />);
  await user.click(screen.getByRole('button', { name: 'apiKeys.actions' }));
  expect(await screen.findByRole('menuitem', { name: 'apiKeys.revoke' })).toBeInTheDocument();
  expect(!!screen.queryByRole('menuitem', { name: 'apiKeys.rotate' })).toBe(canRotate);
});

it('hides management actions for revoked keys', () => {
  render(<ApiKeyTable apiKeys={[{ ...active, revoked: true }]} />);
  expect(screen.getByText('apiKeys.status.revoked')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'apiKeys.actions' })).not.toBeInTheDocument();
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('drops the confirmation if the selected key is revoked while the dialog is open', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<ApiKeyTable apiKeys={[active]} />);
  await user.click(screen.getByRole('button', { name: 'apiKeys.actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'apiKeys.rotate' }));
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  rerender(<ApiKeyTable apiKeys={[{ ...active, revoked: true }]} />);
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

it('rotates only once and supports manual copy when clipboard access fails', async () => {
  const user = userEvent.setup();
  const rotate = vi
    .spyOn(apiKeysApi, 'rotate')
    .mockResolvedValue({ ...active, key: 'example-only' });
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('clipboard unavailable'));
  render(<ApiKeyTable apiKeys={[active]} />);
  await user.click(screen.getByRole('button', { name: 'apiKeys.actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'apiKeys.rotate' }));
  await user.dblClick(screen.getByRole('button', { name: 'actions.confirm' }));
  await user.click(await screen.findByRole('button', { name: 'apiKeys.copyKey' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('apiKeys.copyFailed');
  const field = screen.getByRole('textbox', { name: 'apiKeys.keyCreated' });
  expect(field).toHaveValue('example-only');
  expect(field).toHaveFocus();
  expect(rotate).toHaveBeenCalledTimes(1);
  await user.keyboard('{Escape}');
  expect(field).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'apiKeys.keyCopied' }));
  await waitFor(() => expect(field).not.toBeInTheDocument());
});

it('revokes only after confirmation', async () => {
  const user = userEvent.setup();
  const revoke = vi.spyOn(apiKeysApi, 'revoke').mockResolvedValue(undefined);
  render(<ApiKeyTable apiKeys={[active]} />);
  await user.click(screen.getByRole('button', { name: 'apiKeys.actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'apiKeys.revoke' }));
  expect(revoke).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'actions.confirm' }));
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('1'));
});
