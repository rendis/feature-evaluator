import { expect, test } from '@playwright/test';

import { openAppPath, paginated, primeAuthDisabledWorkspace } from './support/app';
import { recordJsonRequests } from './support/network';

for (const sourceType of ['csv', 'json'] as const) {
  test(`imports large ${sourceType} data through the worker with nested string IDs`, async ({
    page,
  }) => {
    await primeAuthDisabledWorkspace(page);
    const segment = {
      key: 'customers',
      name: 'Customers',
      recordCount: 0,
      updatedAt: '2026-01-02T03:04:05.678901Z',
    };
    const base = '**/admin/segments/customers';
    await recordJsonRequests(page, base, { body: segment });
    await recordJsonRequests(page, base + '/schema', {
      body: { segmentKey: segment.key, schema: {}, recordKeyPath: '', previewFields: [] },
    });
    const records = Array.from({ length: 10_000 }, (_, index) => ({
      user: { id: String(index).padStart(6, '0') },
    }));
    const imports = await recordJsonRequests(page, base + '/data/import', {
      body: { inserted: records.length, datasetVersion: 'sample' },
    });
    await openAppPath(page, '/segments/customers');
    await page.getByRole('button', { name: 'Importar datos' }).click();
    if (sourceType === 'json') {
      await page.getByRole('combobox', { name: 'Tipo de fuente' }).click();
      await page.getByRole('option', { name: 'JSON' }).click();
    }
    const content =
      sourceType === 'csv'
        ? ['user.id', ...records.map(({ user }) => user.id)].join('\n')
        : JSON.stringify(records);
    await page.locator('input[type="file"]').setInputFiles({
      name: 'customers.' + sourceType,
      mimeType: sourceType === 'csv' ? 'text/csv' : 'application/json',
      buffer: Buffer.from(content),
    });
    const worker = page.waitForEvent('worker', (candidate) =>
      candidate.url().includes('segment-import'),
    );
    const next = page.getByRole('button', { name: 'Siguiente' });
    await next.click();
    await worker;
    await expect(page.getByRole('combobox', { name: 'Campo de la clave' })).toContainText(
      'user.id',
    );
    await next.click();
    await expect(page.getByRole('heading', { name: /Revisar esquema/ })).toBeVisible();
    await next.click();
    expect(imports).toHaveLength(0);
    await page.getByRole('button', { name: 'Iniciar importación' }).click();
    await expect(page.getByRole('heading', { name: 'Resultados' })).toBeVisible();
    expect(imports).toHaveLength(1);
    expect(imports[0].body).toMatchObject({
      recordKeyPath: 'user.id',
      expectedUpdatedAt: segment.updatedAt,
      sourceType,
      mode: 'replace',
      records,
    });
  });
}

test('filters the active records by key and opens a record with the keyboard', async ({ page }) => {
  await primeAuthDisabledWorkspace(page);
  const base = '**/admin/segments/customers';
  await recordJsonRequests(page, base, {
    body: { key: 'customers', name: 'Customers', recordCount: 2 },
  });
  await recordJsonRequests(page, base + '/schema', {
    body: { segmentKey: 'customers', schema: {}, recordKeyPath: 'id', previewFields: ['name'] },
  });
  const customers = ['user_01', 'user_02'].map((key) => ({
    id: key,
    recordKey: key,
    attributes: { name: key === 'user_01' ? 'Valentina' : 'Joaquín' },
    createdAt: '2026-01-01T00:00:00Z',
  }));
  await recordJsonRequests(page, base + '/records?*', ({ url }) => {
    const search = new URL(url).searchParams.get('q') ?? '';
    return { body: paginated(customers.filter((row) => row.recordKey.includes(search))) };
  });

  await openAppPath(page, '/segments/customers');
  await page.getByRole('button', { name: 'Datos', exact: true }).click();
  await expect(page.getByText('Valentina')).toBeVisible();
  await page.getByRole('textbox', { name: 'Buscar por clave…' }).fill('_02');
  await expect(page.getByText('Valentina')).toHaveCount(0);
  await page.getByRole('button', { name: 'Ver registro user_02' }).press('Enter');
  await expect(page.getByRole('dialog', { name: 'user_02' })).toContainText('Joaquín');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ver registro user_02' })).toBeFocused();
});

test('canceling a large import preserves the text and permits a corrected input', async ({
  page,
}) => {
  await primeAuthDisabledWorkspace(page);
  const base = '**/admin/segments/customers';
  await recordJsonRequests(page, base, {
    body: { key: 'customers', name: 'Customers', recordCount: 0 },
  });
  await recordJsonRequests(page, base + '/schema', {
    body: { segmentKey: 'customers', schema: {}, recordKeyPath: '', previewFields: [] },
  });
  const writes = await recordJsonRequests(page, base + '/data/import');
  let release: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Vite serves .ts in development and a hashed .js file in the compiled console.
  let workerRequested = false;
  await page.route('**/segment-import.worker*', async (route) => {
    workerRequested = true;
    await ready;
    await route.continue();
  });
  await openAppPath(page, '/segments/customers');
  await page.getByRole('button', { name: 'Importar datos' }).click();
  const text = page.getByRole('textbox', { name: 'Pegar contenido' });
  const sample = 'id\n' + ('a'.repeat(70) + '\n').repeat(1000);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'sample.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(sample),
  });
  try {
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await expect.poll(() => workerRequested).toBe(true);
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click({ timeout: 5000 });
    await expect(text).toBeEditable();
    expect(await text.inputValue()).toEqual(sample);
  } finally {
    release();
  }
  await text.fill('id,name\n0001,Elisa\n0002,Andrés');
  await page.getByRole('button', { name: 'Siguiente' }).click();
  await expect(page.getByRole('combobox', { name: 'Campo de la clave' })).toBeVisible();
  expect(writes).toHaveLength(0);
});
