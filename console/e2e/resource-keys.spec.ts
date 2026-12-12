import { expect, test } from '@playwright/test';

import { openAppPath, paginated, primeAuthDisabledWorkspace } from './support/app';
import { feature } from './support/cache-config-harness';
import { recordJsonRequests } from './support/network';

test.beforeEach(async ({ page }) => {
  await primeAuthDisabledWorkspace(page);
});

test('a feature named new keeps its detail and nested routes on reload', async ({ page }) => {
  const item = { ...feature, key: 'new', name: 'Reserved name', ruleCount: 0, packCount: 0 };
  await recordJsonRequests(page, '**/admin/features?*', { body: paginated([item]) });
  await recordJsonRequests(page, '**/admin/auth-profiles', { body: { data: [] } });
  await recordJsonRequests(page, '**/admin/changelog/**', { body: paginated([]) });
  const gets = await recordJsonRequests(page, '**/admin/features/new', { body: item });
  await recordJsonRequests(page, '**/admin/features/new/rules', { body: { data: [] } });
  await recordJsonRequests(page, '**/admin/tags*', { body: { data: [] } });
  await recordJsonRequests(page, '**/admin/environments', { body: [] });
  await openAppPath(page, '/features');
  const link = page.getByRole('link', { name: item.name, exact: true });
  await expect(link).toHaveAttribute('href', '/features/~new');
  await link.click();
  await expect(page.getByRole('heading', { name: item.name })).toBeVisible();
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await expect(page).toHaveURL(/\/features\/~new\/edit$/);
  await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(item.name);
  await page.reload();
  await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(item.name);
  expect(gets.some((request) => request.method === 'GET')).toBe(true);
});

for (const resource of ['auth-profiles', 'external-apis']) {
  test(`${resource} edits the key new without opening the create form`, async ({ page }) => {
    const item = {
      id: 'reserved',
      key: 'new',
      name: 'Reserved name',
      active: true,
      version: 1,
      type: 'oidc',
      config: { issuer: 'https://issuer.example.com', audience: 'review' },
      request: { method: 'GET', urlTemplate: 'https://example.com', headers: [] },
      params: [],
      expressionVariables: [],
      responseValidation: { mode: 'httpCode', http: { mode: 'any_2xx' }, body: { expression: '' } },
      updatedAt: feature.updatedAt,
      createdAt: feature.createdAt,
    };
    await recordJsonRequests(page, `**/admin/${resource}`, { body: { data: [item] } });
    const requests = await recordJsonRequests(page, `**/admin/${resource}/new`, { body: item });
    await openAppPath(page, `/settings/${resource}`);
    await page.getByRole('button', { name: 'Editar Reserved name' }).click();
    await expect(page).toHaveURL(new RegExp(`/settings/${resource}/~new$`));
    await expect.poll(() => requests.some((request) => request.method === 'GET')).toBe(true);
    await expect(page.getByRole('textbox', { name: 'Nombre', exact: true })).toHaveValue(item.name);
  });
}
