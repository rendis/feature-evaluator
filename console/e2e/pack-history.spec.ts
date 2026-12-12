import { expect, test } from '@playwright/test';

import { openAppPath, paginated, primeAuthDisabledWorkspace } from './support/app';
import { recordJsonRequests } from './support/network';

test('pack assignments and removals have distinct, keyboard-accessible history entries', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await primeAuthDisabledWorkspace(page);
  const id = 'b25183bb-ffc9-4892-90b8-097f3976ad3d';
  const changes = [true, false].map((removed) => ({
    id: removed ? 'second' : 'first',
    entityType: 'pack',
    entityKey: 'ampliado',
    action: 'update',
    actor: 'admin@example.test',
    actorType: 'user',
    createdAt: '2026-09-11T18:30:00Z',
    fieldChanges: [
      { field: 'activation', oldValue: removed ? id : null, newValue: removed ? null : id },
    ],
  }));
  await recordJsonRequests(page, '**/admin/changelog?*', { body: paginated(changes) });
  await openAppPath(page, '/history');
  for (const label of ['Asignación creada', 'Asignación retirada']) {
    const entry = page.getByRole('button', { name: new RegExp(label) });
    await entry.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Detalle del cambio' });
    await expect(dialog).toContainText(label);
    await expect(dialog).toContainText('ID de la asignación');
    await expect(dialog).toContainText(id);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(entry).toBeFocused();
  }
});
