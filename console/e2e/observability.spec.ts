import { expect, test } from '@playwright/test';

import { openAppPath, primeAuthDisabledWorkspace, workspaceKey } from './support/app';
import { feature, rule } from './support/cache-config-harness';
import { mockObservability } from './support/observability-harness';

import type { RecordedRequest } from './support/network';
import type { Page } from '@playwright/test';

function expectRead(requests: RecordedRequest[]) {
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ method: 'GET', headers: { 'x-workspace': workspaceKey } });
}

async function expectSummary(page: Page) {
  const summary = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Observabilidad' }) });
  await expect(summary.getByText('128', { exact: true })).toBeVisible();
  await expect(summary.getByText(/^75\s*%$/)).toBeVisible();
  // The REST contract sends whole milliseconds; 1818 / 128 = 14.203125.
  await expect(summary.getByText('14,203 ms', { exact: true })).toBeVisible();
  await expect(summary.getByText('Errores', { exact: true })).toBeVisible();
  await expect(summary.getByText('4', { exact: true })).toBeVisible();
  await expect(summary.getByText(/p95/i)).toHaveCount(0);
}

async function expectRuleMetrics(page: Page) {
  const table = page
    .getByRole('table')
    .filter({ has: page.getByRole('columnheader', { name: 'Caché de compilación' }) });
  const hit = table.getByRole('row').filter({ hasText: rule.name });
  await expect(hit.getByText('Acierto', { exact: true })).toBeVisible();
  await expect(hit).toContainText('Aciertos 9 · Fallos 1');
  await expect(hit).toContainText('3,1 ms');
  await expect(hit).not.toContainText('p95');
  const computed = table.getByRole('row').filter({ hasText: 'Computed rule' });
  await expect(computed.getByText('Calculado', { exact: true })).toBeVisible();
  await expect(computed).toContainText('Aciertos 0 · Fallos 10');
  await expect(computed).toContainText('9,7 ms');
}

async function filterTraces(page: Page, requests: RecordedRequest[]) {
  const query = () => Object.fromEntries(new URL(requests[requests.length - 1].url).searchParams);
  const table = page
    .getByRole('table')
    .filter({ has: page.getByRole('columnheader', { name: 'Solicitud' }) });
  const matches = table.getByRole('row').filter({ hasText: 'req-' });
  await expect(matches).toHaveCount(2);
  await expect(table).toContainText('req-redis-hit');
  await expect(table).toContainText('req-computed');
  expectRead(requests);

  await page.getByRole('combobox', { name: 'Estado de caché' }).click();
  await page.getByRole('option', { name: 'Acierto' }).click();
  await expect.poll(query).toMatchObject({ cacheStatus: 'hit' });
  await expect(matches).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Uso de Redis' }).click();
  await page.getByRole('option', { name: 'Con Redis' }).click();
  await expect.poll(query).toMatchObject({ cacheStatus: 'hit', usedRedis: 'true' });
  await page.getByRole('textbox', { name: 'Buscar', exact: true }).fill('req-redis-hit');
  await expect
    .poll(query)
    .toMatchObject({ cacheStatus: 'hit', usedRedis: 'true', search: 'req-redis-hit' });
  await expect(matches).toHaveCount(1);
  await expect(matches).toContainText('req-redis-hit');
  await matches.getByRole('button', { name: rule.name }).click();
  await expect.poll(query).toMatchObject({ ruleId: rule.id, page: '1', pageSize: '10' });
}

test('smoke tests summary, rules and traces interactions', async ({ page }) => {
  await primeAuthDisabledWorkspace(page);
  const requests = await mockObservability(page);
  await openAppPath(page, '/features/' + feature.key + '/observability');
  await expectSummary(page);
  expectRead(requests.overview);
  await expectRuleMetrics(page);
  expectRead(requests.rules);
  await filterTraces(page, requests.traces);
  const drawer = page.getByRole('dialog', { name: rule.name });
  await expect(drawer).toContainText('req-redis-hit');
  await expect(drawer).toContainText('Con Redis');
  await expect(drawer).not.toContainText('req-computed');
  await expect(drawer).toContainText('payment-validator');
  await expect(drawer).toContainText('12,4 ms');
  expectRead(requests.detail);
});

test('shows unavailable latency and Redis usage for a feature with no samples', async ({
  page,
}) => {
  await primeAuthDisabledWorkspace(page);
  await mockObservability(page, { count: 0, usedRedisCount: 0, errorCount: 0, totalDurationMs: 0 });
  await openAppPath(page, '/features/' + feature.key + '/observability');
  const summary = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Observabilidad' }) });
  await expect(summary.getByLabel('No disponible')).toHaveText(['—', '—']);
  await expect(summary.getByText('0', { exact: true })).toHaveCount(2);
  await expect(summary.getByText(/p95|0 ms/i)).toHaveCount(0);
});
