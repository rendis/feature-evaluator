import { recordJsonRequests } from './network';

import type { Page } from '@playwright/test';

export const workspaceKey = 'e2e-workspace';

export async function primeAuthDisabledWorkspace(page: Page) {
  // Playwright tries the most recently registered route first. Never let
  // an unregistered admin request reach a real server.
  await page.route('**/admin/**', (route) => route.abort());
  await recordJsonRequests(page, '**/admin/workspaces*', {
    body: {
      data: [
        {
          id: 'workspace-e2e',
          key: workspaceKey,
          name: 'E2E Workspace',
          description: 'Workspace used by browser tests',
          createdAt: '2026-03-26T00:00:00.000Z',
          updatedAt: '2026-03-26T00:00:00.000Z',
          createdBy: 'e2e',
          membershipRole: 'owner',
          archivedAt: null,
        },
      ],
      canBootstrap: false,
    },
  });
}

export async function openAppPath(page: Page, path: string) {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
}

export function paginated(data: unknown[]) {
  return {
    data,
    pagination: { page: 1, pageSize: 20, total: data.length, totalPages: data.length ? 1 : 0 },
  };
}
