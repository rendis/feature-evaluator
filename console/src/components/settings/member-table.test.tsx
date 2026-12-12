import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';

import { MemberTable } from './member-table';

import type { Member } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { membersApi } from '@/api/members';
import { render, screen, waitFor } from '@/test/test-utils';

const current: Member = {
  id: '1',
  email: 'admin@example.test',
  displayName: '',
  role: 'admin',
  addedBy: '',
  createdAt: '',
  updatedAt: '',
};
const members: Member[] = [
  current,
  { ...current, id: '2', email: 'owner@example.test', role: 'owner' },
  { ...current, id: '3', email: 'editor@example.test', role: 'editor' },
];
const can = vi.hoisted(() => vi.fn(() => true));
vi.mock('@/hooks/use-current-user', () => ({ useCurrentUser: () => current }));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ can }) }));

function renderTable() {
  return render(<MemberTable members={members} />, {
    providerProps: { useRealTranslations: true, namespaces: ['common', 'settings'], locale: 'en' },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  can.mockReturnValue(true);
});

it('keeps all member rows read-only for viewers', () => {
  can.mockReturnValue(false);
  renderTable();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('names the editable role and removal actions in both layouts, protecting self and owner', async () => {
  const user = userEvent.setup();
  const update = vi.spyOn(membersApi, 'updateRole').mockRejectedValue(new Error('offline'));
  const error = vi.spyOn(toast, 'error');
  renderTable();
  const roles = screen.getAllByRole('combobox');
  expect(roles).toHaveLength(2);
  for (const role of roles) expect(role).toHaveAccessibleName('Role for editor@example.test');
  expect(screen.getByRole('button', { name: 'Remove editor@example.test' })).toBeInTheDocument();
  roles[0].focus();
  await user.keyboard('{Enter}');
  expect(screen.queryByRole('option', { name: 'Owner' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('option', { name: 'Viewer' }));
  await waitFor(() => expect(error).toHaveBeenCalledWith('Could not update the role'));
  expect(update).toHaveBeenCalledWith('3', { role: 'viewer' });
});

it('shows the API error when removal fails', async () => {
  const user = userEvent.setup();
  const error = vi.spyOn(toast, 'error');
  vi.spyOn(membersApi, 'remove').mockRejectedValue(
    new ApiClientError(403, {
      code: 'FORBIDDEN',
      messageKey: 'error.forbidden',
      requestId: '1',
      message: 'Protected member',
    }),
  );
  renderTable();
  await user.click(screen.getByRole('button', { name: 'Remove editor@example.test' }));
  await user.click(screen.getByRole('button', { name: 'Confirm' }));
  await waitFor(() => expect(error).toHaveBeenCalledWith('Protected member'));
});
