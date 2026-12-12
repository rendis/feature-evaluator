import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from '@testing-library/react';

import { PendingSchedules } from './pending-schedules';

import type { ScheduledChange } from '@/api/schedules';

import { schedulesApi } from '@/api/schedules';
import { scheduleQueries } from '@/queries/schedule-queries';
import { render, screen } from '@/test/test-utils';

const initial: ScheduledChange = {
  id: 'schedule-1',
  featureKey: 'checkout',
  workspaceKey: 'workspace',
  changeType: 'toggle',
  payload: { enabled: true },
  scheduledAt: '2030-01-01T09:00:00Z',
  status: 'pending',
  createdAt: '2029-12-26T16:00:00Z',
  createdBy: 'owner',
};

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ can: () => true }),
}));

afterEach(() => vi.restoreAllMocks());

it.each([
  {
    locale: 'es',
    pending: 'Pendiente',
    failed: 'Fallido',
    failure: /^No se pudo aplicar el cambio \(/,
    cancel: 'Cancelar cambio programado',
  },
  {
    locale: 'en',
    pending: 'Pending',
    failed: 'Failed',
    failure: /^The change could not be applied \(/,
    cancel: 'Cancel scheduled change',
  },
] as const)('shows terminal schedule failures safely in $locale', async (labels) => {
  const queryClient = new QueryClient();
  const key = scheduleQueries.list(initial.featureKey).queryKey;
  const list = vi
    .spyOn(schedulesApi, 'list')
    .mockResolvedValueOnce([initial])
    .mockResolvedValue([
      {
        ...initial,
        status: 'failed',
        error: 'internal scheduler diagnostic',
        executedAt: '2030-01-01T09:01:00Z',
      },
      { ...initial, id: 'schedule-2', status: 'completed', createdBy: 'completed-only' },
      { ...initial, id: 'schedule-3', status: 'cancelled', createdBy: 'cancelled-only' },
    ]);
  render(
    <QueryClientProvider client={queryClient}>
      <PendingSchedules featureKey={initial.featureKey} />
    </QueryClientProvider>,
    {
      providerProps: {
        locale: labels.locale,
        namespaces: ['schedules'],
        useRealTranslations: true,
      },
    },
  );

  expect(await screen.findByText(labels.pending)).toBeVisible();
  expect(screen.getByRole('button', { name: labels.cancel })).toBeEnabled();
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: key });
  });

  expect(list).toHaveBeenCalledTimes(2);
  expect(list.mock.lastCall?.[0]).toBe(initial.featureKey);
  expect(await screen.findByText(labels.failed)).toBeVisible();
  expect(screen.getByText(labels.failure)).toBeVisible();
  expect(screen.queryByText('internal scheduler diagnostic')).not.toBeInTheDocument();
  expect(screen.queryByText(/completed-only|cancelled-only/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: labels.cancel })).not.toBeInTheDocument();
});
