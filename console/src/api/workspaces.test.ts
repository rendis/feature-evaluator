import { chooseActiveWorkspace } from './workspaces';

import type { Workspace } from './workspaces';

it('selects the invited workspace when the previous workspace is archived or unavailable', () => {
  const base = {
    id: '',
    name: '',
    description: '',
    createdAt: '',
    updatedAt: '',
    createdBy: '',
  };
  const workspaces: Workspace[] = [
    { ...base, key: 'archived', archivedAt: '2026-01-01T00:00:00Z', membershipRole: 'owner' },
    { ...base, key: 'unclaimed', bootstrapAvailable: true },
    { ...base, key: 'invited', membershipRole: 'editor' },
  ];

  expect(chooseActiveWorkspace(workspaces, 'archived')?.key).toBe('invited');
  expect(chooseActiveWorkspace(workspaces, 'missing')?.key).toBe('invited');
  expect(chooseActiveWorkspace(workspaces, 'unclaimed')?.key).toBe('unclaimed');
});
