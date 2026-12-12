import userEvent from '@testing-library/user-event';
import { Suspense } from 'react';
import { toast } from 'sonner';

import { PackActivationsTab } from './pack-activations-tab';

import type { Pack, PackActivation } from '@/api/types';

import { packsApi } from '@/api/packs';
import { fireEvent, render, screen, waitFor } from '@/test/test-utils';

vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ can: () => true }) }));

const pack: Pack = {
  key: 'premium',
  name: 'Premium',
  enabled: true,
  id: '1',
  featureKeys: [],
  metadata: {},
  description: '',
  createdAt: '',
  updatedAt: '',
  createdBy: '',
  updatedBy: '',
};

const activation: PackActivation = {
  id: '540d60c6-6589-4fcb-b3bc-ad7dc83b361a',
  packKey: pack.key,
  targetId: '001',
  targetType: 'tenant',
  activatedBy: 'admin',
  activatedAt: '2025-01-01T00:00:00Z',
};

afterEach(() => {
  vi.restoreAllMocks();
});

it('makes leading and trailing spaces visible and revokes only that exact ID', async () => {
  const targetId = ' 001 ';
  vi.spyOn(packsApi, 'listActivations').mockResolvedValue({
    data: [{ ...activation, targetId }],
    pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
  });
  const remove = vi.spyOn(packsApi, 'deactivate').mockResolvedValue({ message: 'OK' });
  render(
    <Suspense>
      <PackActivationsTab pack={pack} />
    </Suspense>,
  );
  expect(await screen.findByText('" 001 "')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'activations.deactivate' }));
  fireEvent.click(screen.getByRole('button', { name: 'actions.confirm' }));
  await waitFor(() =>
    expect(remove).toHaveBeenCalledWith(pack.key, {
      targetId,
      targetType: 'tenant',
      expectedId: activation.id,
    }),
  );
});

it('confirms removal with the assignment ID and reports the completed mutation', async () => {
  vi.spyOn(packsApi, 'listActivations').mockResolvedValue({
    data: [activation],
    pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
  });
  const remove = vi.spyOn(packsApi, 'deactivate').mockResolvedValue({ message: 'OK' });
  const success = vi.spyOn(toast, 'success');

  render(
    <Suspense>
      <PackActivationsTab pack={pack} />
    </Suspense>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'activations.deactivate' }));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'actions.confirm' }));
  await waitFor(() =>
    expect(remove).toHaveBeenCalledWith(pack.key, {
      targetId: '001',
      targetType: 'tenant',
      expectedId: activation.id,
    }),
  );
  await waitFor(() => expect(success).toHaveBeenCalledWith('activations.deactivateSuccess'));
});

it.each([
  {
    locale: 'es',
    copy: 'Copiar ID de asignación de Organización «001»',
    field: 'ID de asignación de Organización «001»',
    success: 'ID de asignación copiado',
    failure: 'No se pudo copiar el ID de asignación. Copia el texto seleccionado.',
  },
  {
    locale: 'en',
    copy: 'Copy assignment ID for Tenant “001”',
    field: 'Assignment ID for Tenant “001”',
    success: 'Assignment ID copied',
    failure: 'Could not copy the assignment ID. Copy the selected text.',
  },
] as const)('copies the assignment ID with a keyboard fallback in $locale', async (labels) => {
  const user = userEvent.setup();
  const copy = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('Clipboard unavailable'));
  const toastSuccess = vi.spyOn(toast, 'success');
  vi.spyOn(packsApi, 'listActivations').mockResolvedValue({
    data: [activation, { ...activation, id: 'another-assignment', targetType: 'campus' }],
    pagination: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
  });
  render(
    <Suspense>
      <PackActivationsTab pack={pack} />
    </Suspense>,
    {
      providerProps: {
        locale: labels.locale,
        namespaces: ['packs', 'common'],
        useRealTranslations: true,
      },
    },
  );
  const button = await screen.findByRole('button', { name: labels.copy });
  button.focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(labels.success));
  expect(copy).toHaveBeenNthCalledWith(1, activation.id);
  expect(button).toHaveFocus();

  await user.keyboard(' ');
  const input = await screen.findByRole<HTMLInputElement>('textbox', { name: labels.field });
  expect(screen.getByRole('alert')).toHaveTextContent(labels.failure);
  expect(input).toHaveValue(activation.id);
  expect(input).toHaveFocus();
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(activation.id.length);
  expect(copy).toHaveBeenNthCalledWith(2, activation.id);
});
