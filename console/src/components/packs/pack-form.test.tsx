import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { Suspense } from 'react';

import { PackFeaturesTab } from './pack-features-tab';
import { PackForm } from './pack-form';

import type { Pack } from '@/api/types';

import { featuresApi } from '@/api/features';
import { MAX_PACK_FEATURES, packsApi } from '@/api/packs';
import { fireEvent, render, screen, waitFor } from '@/test/test-utils';

vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ can: () => true }) }));

const pack: Pack = {
  id: '1',
  key: 'premium',
  name: 'Premium',
  enabled: true,
  description: 'Description',
  featureKeys: ['feature'],
  inheritsFrom: ['basic'],
  metadata: { region: 'south' },
  trialUntil: '2099-01-01T12:00:43.123Z',
  tierKey: null,
  createdBy: 'admin',
  updatedBy: 'admin',
  createdAt: '2024-01-02T03:04:05Z',
  updatedAt: '2025-01-02T03:04:05.123456Z',
};

beforeEach(() => {
  const empty = { data: [], pagination: { page: 1, pageSize: 100, total: 0, totalPages: 0 } };
  vi.spyOn(featuresApi, 'list').mockResolvedValue(empty);
  vi.spyOn(packsApi, 'list').mockResolvedValue(empty);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('counts direct keys missing from the catalog toward the feature limit', async () => {
  const featureKeys = Array.from({ length: MAX_PACK_FEATURES }, (_, i) => `key_${i}`);
  render(
    <Suspense>
      <PackFeaturesTab pack={{ ...pack, featureKeys }} />
    </Suspense>,
  );
  expect(await screen.findByRole('button', { name: 'features.add' })).toBeDisabled();
});

it('submits the version, metadata, unknown selections and exact trial deadline on an unrelated edit', async () => {
  const update = vi.spyOn(packsApi, 'update').mockResolvedValue(pack);
  render(<PackForm open pack={pack} onOpenChange={vi.fn()} />);
  const name = await screen.findByLabelText('fields.name');
  expect(screen.getByLabelText('fields.key')).toHaveAttribute('readonly');
  fireEvent.change(name, { target: { value: 'Renamed' } });
  fireEvent.click(screen.getByRole('button', { name: 'actions.save' }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith('premium', {
      expectedUpdatedAt: pack.updatedAt,
      featureKeys: ['feature'],
      inheritsFrom: ['basic'],
      metadata: pack.metadata,
      enabled: true,
      name: 'Renamed',
      description: 'Description',
      trialUntil: pack.trialUntil,
      tierKey: null,
    }),
  );
});

it('loads tiers only on demand and saves the key from the server catalog', async () => {
  const user = userEvent.setup();
  const tiers = vi
    .spyOn(packsApi, 'tiers')
    .mockResolvedValue([
      { key: 'nuevo', name: 'Nuevo', color: '#2255BB', icon: 'tier-basic', category: 'growth' },
    ]);
  const update = vi.spyOn(packsApi, 'update').mockResolvedValue(pack);
  const previous = { key: 'anterior', name: 'Anterior', color: '#DD8833' };
  render(
    <PackForm
      open
      pack={{ ...pack, tierKey: previous.key, tier: previous }}
      onOpenChange={vi.fn()}
    />,
    {
      providerProps: { useRealTranslations: true, namespaces: ['common', 'packs'] },
    },
  );
  const picker = await screen.findByRole('combobox', { name: 'Nivel del plan' });
  expect(picker).toHaveTextContent('Anterior');
  expect(tiers).not.toHaveBeenCalled();
  await user.click(picker);
  expect(await screen.findByText('Crecimiento')).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Buscar nivel…' })).toBeVisible();
  await user.click(screen.getByRole('option', { name: 'Nuevo' }));
  expect(picker).toHaveTextContent('Nuevo');
  await user.click(picker);
  await user.keyboard('{Escape}');
  expect(tiers).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: 'Guardar' }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith('premium', expect.objectContaining({ tierKey: 'nuevo' })),
  );
});

it('keeps a manually edited key when the name changes and creates packs disabled', async () => {
  const create = vi.spyOn(packsApi, 'create').mockResolvedValue(pack);
  render(<PackForm open onOpenChange={vi.fn()} />);
  const name = await screen.findByLabelText('fields.name');
  const key = screen.getByLabelText('fields.key');
  fireEvent.change(name, { target: { value: 'Plan Básico' } });
  expect(key).toHaveValue('plan_basico');
  fireEvent.change(key, { target: { value: 'Custom Plan' } });
  fireEvent.change(name, { target: { value: 'New name' } });
  fireEvent.click(screen.getByRole('button', { name: 'actions.save' }));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'New name',
        key: 'custom_plan',
        enabled: false,
      }),
    ),
  );
});

it('keeps the pack draft and its revision when the open form receives newer server data', async () => {
  const update = vi.spyOn(packsApi, 'update').mockResolvedValue(pack);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onOpenChange = vi.fn();
  const dialog = (value: Pack) => (
    <QueryClientProvider client={client}>
      <PackForm open pack={value} onOpenChange={onOpenChange} />
    </QueryClientProvider>
  );
  const { rerender } = render(dialog(pack));

  const name = await screen.findByLabelText('fields.name');
  fireEvent.change(name, { target: { value: 'My draft name' } });
  rerender(
    dialog({
      ...pack,
      description: 'Changed by another editor',
      updatedAt: '2025-01-02T03:05:05.123456Z',
    }),
  );

  expect(name).toHaveValue('My draft name');
  fireEvent.click(screen.getByRole('button', { name: 'actions.save' }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      pack.key,
      expect.objectContaining({
        name: 'My draft name',
        description: pack.description,
        expectedUpdatedAt: pack.updatedAt,
      }),
    ),
  );
});
