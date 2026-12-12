import { expect, test } from '@playwright/test';

import { openAppPath, paginated, primeAuthDisabledWorkspace, workspaceKey } from './support/app';
import {
  binding,
  feature,
  mockFeatureEditor,
  mockRuleEditor,
  rule,
} from './support/cache-config-harness';
import { recordJsonRequests } from './support/network';
import { buttonByName, switchByLabel } from './support/selectors';

import type { RecordedRequest } from './support/network';

test.beforeEach(async ({ page }) => {
  await primeAuthDisabledWorkspace(page);
});

async function expectSave(requests: RecordedRequest[], method: 'POST' | 'PUT', body: object) {
  const writes = () =>
    requests.filter((request) => request.method !== 'GET' && request.method !== 'OPTIONS');
  await expect.poll(() => writes().length).toBe(1);
  expect(writes()[0]).toMatchObject({ method, headers: { 'x-workspace': workspaceKey }, body });
}

test('feature cache create flow sends the snapshot cache payload', async ({ page }) => {
  const requests = await mockFeatureEditor(page, false);
  await openAppPath(page, '/features/new');
  await page.getByLabel('Nombre', { exact: true }).fill(feature.name);
  await page.getByRole('combobox', { name: 'Acceso a la evaluación' }).click();
  await page.getByRole('option', { name: 'Público' }).click();
  await buttonByName(page, 'Configuración').click();
  const cache = switchByLabel(page, 'Caché de evaluación');
  await expect(cache).not.toBeChecked();
  await cache.click();
  const ttl = page.getByLabel('TTL de caché', { exact: true });
  await ttl.fill('300');
  await page.getByText('Detalles avanzados', { exact: true }).click();
  const preview = page.locator('details pre');
  await expect(preview).toContainText('"evalCacheEnabled": true');
  await expect(preview).toContainText('"evalCacheTTLSeconds": 300');
  await buttonByName(page, 'Guardar').click();
  await expectSave(requests, 'POST', {
    key: feature.key,
    evalCacheEnabled: true,
    evalCacheTTLSeconds: 300,
  });
  await expect(page.getByText('Feature guardada', { exact: true })).toBeVisible();
});

test('feature cache edit flow can disable the snapshot cache', async ({ page }) => {
  const requests = await mockFeatureEditor(page, true);
  await openAppPath(page, '/features/' + feature.key + '/edit');
  await buttonByName(page, 'Configuración').click();
  const ttl = page.getByLabel('TTL de caché', { exact: true });
  await expect(ttl).toHaveValue('180');
  const cache = switchByLabel(page, 'Caché de evaluación');
  await expect(cache).toBeChecked();
  await cache.click();
  await expect(ttl).toBeDisabled();
  await buttonByName(page, 'Guardar').click();
  await expectSave(requests, 'PUT', {
    expectedUpdatedAt: feature.updatedAt,
    evalCacheEnabled: false,
    evalCacheTTLSeconds: 0,
  });
});

for (const mode of ['closed', 'open'] as const) {
  test(`rule cache create flow serializes the external binding cache state (${mode})`, async ({
    page,
  }) => {
    const requests = await mockRuleEditor(page, false);
    await openAppPath(page, '/features/' + feature.key + '/rules/new');
    await page.getByLabel('Nombre', { exact: true }).fill(rule.name);
    await buttonByName(page, 'Expresión').click();
    await buttonByName(page, 'Agregar condición').click();
    await buttonByName(page, 'API externa').click();
    await buttonByName(page, 'Seleccionar API').click();
    await page.getByRole('option', { name: /Payment Validator/ }).click();
    const failure = page.getByRole('combobox', { name: 'Si la llamada falla' });
    await expect(failure).toHaveText('Devolver falso');
    if (mode === 'open') {
      await failure.click();
      await page.getByRole('option', { name: 'Devolver verdadero' }).click();
    }
    const cache = switchByLabel(page, 'Caché de API externa');
    await expect(cache).not.toBeChecked();
    await cache.click();
    await page.getByLabel('TTL (s)').fill('45');
    await buttonByName(page, 'Guardar').click();
    expect(requests.filter((request) => request.method === 'GET')).toHaveLength(0);
    await expectSave(requests, 'POST', {
      expression: rule.expression,
      externalApiBindings: [{ ...binding, failMode: mode, cacheEnabled: true, cacheTTL: 45 }],
    });
  });
}

test('rule cache edit flow can disable the external binding cache', async ({ page }) => {
  const requests = await mockRuleEditor(page, true);
  await openAppPath(page, '/features/' + feature.key + '/rules/' + rule.id + '/edit');
  await buttonByName(page, 'Expresión').click();
  await expect(page.getByRole('combobox', { name: 'Si la llamada falla' })).toHaveText(
    'Devolver verdadero',
  );
  const ttl = page.getByLabel('TTL (s)');
  await expect(ttl).toHaveValue('90');
  const cache = switchByLabel(page, 'Caché de API externa');
  await expect(cache).toBeChecked();
  await cache.click();
  await expect(ttl).toBeDisabled();
  await buttonByName(page, 'Guardar').click();
  await expectSave(requests, 'PUT', {
    expectedUpdatedAt: rule.updatedAt,
    expression: rule.expression,
    externalApiBindings: [{ ...binding, cacheEnabled: false, cacheTTL: 0 }],
  });
});

test('segment cache flow configures membership and record caches independently', async ({
  page,
}) => {
  await recordJsonRequests(page, '**/admin/segments?*', { body: paginated([]) });
  const segment = { key: 'loyal_customers', name: 'Loyal customers', recordCount: 0, metadata: {} };
  const requests = await recordJsonRequests(page, '**/admin/segments', { body: segment });
  await recordJsonRequests(page, '**/admin/segments/' + segment.key, { body: segment });
  await recordJsonRequests(page, '**/admin/segments/' + segment.key + '/schema', {
    body: { previewFields: [] },
  });

  await openAppPath(page, '/segments');
  await buttonByName(page, 'Crear segmento').click();
  await page.getByRole('dialog').getByLabel('Nombre').fill('Loyal customers');
  const membership = page.getByRole('spinbutton', { name: 'Caché de pertenencia TTL' });
  const record = page.getByRole('spinbutton', { name: 'Caché de registros TTL' });
  await switchByLabel(page, 'Caché de pertenencia').click();
  await membership.fill('300');
  await expect(record).toBeDisabled();
  await switchByLabel(page, 'Caché de registros').click();
  await record.fill('900');
  await expect(membership).toHaveValue('300');
  await buttonByName(page, 'Guardar').click();
  await expectSave(requests, 'POST', {
    key: segment.key,
    membershipCacheEnabled: true,
    membershipCacheTTLSeconds: 300,
    recordCacheEnabled: true,
    recordCacheTTLSeconds: 900,
  });
});

test('experiment cache flow configures the lookup cache', async ({ page }) => {
  await recordJsonRequests(page, '**/admin/features?*', {
    body: paginated([{ ...feature, valueType: 'number', defaultValue: 0 }]),
  });
  const requests = await recordJsonRequests(page, '**/admin/experiments', ({ method }) => ({
    body: method === 'GET' ? { data: [] } : { id: 'experiment-1' },
  }));
  await openAppPath(page, '/experiments/new');
  await page.getByLabel('Nombre', { exact: true }).fill('Checkout experiment');
  await page.getByLabel('Feature', { exact: true }).selectOption(feature.key);
  const values = page.getByLabel('Valor', { exact: true });
  await values.nth(0).fill('0');
  await values.nth(1).fill('5');
  await switchByLabel(page, 'Caché del experimento activo').click();
  await page.getByLabel('TTL de caché (s)').fill('240');
  await page.getByRole('button', { name: 'Crear', exact: true }).click();
  await expectSave(requests, 'POST', {
    featureKey: feature.key,
    lookupCacheEnabled: true,
    lookupCacheTTLSeconds: 240,
    variants: [
      { key: 'control', weight: 50, value: 0 },
      { key: 'treatment', weight: 50, value: 5 },
    ],
  });
});
