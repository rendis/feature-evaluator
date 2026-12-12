import userEvent from '@testing-library/user-event';

import { PendingSchedules } from './pending-schedules';
import { ScheduleDialog } from './schedule-dialog';

import type { Feature } from '@/api/types';

import { featuresApi } from '@/api/features';
import { schedulesApi } from '@/api/schedules';
import { fireEvent, render, screen, waitFor } from '@/test/test-utils';

const feature: Feature = {
  id: 'flag',
  key: 'flag',
  name: 'Flag',
  description: '',
  enabled: true,
  valueType: 'boolean',
  defaultValue: false,
  environments: ['dev'],
  metadata: {},
  tags: [],
  inputContract: { headers: [] },
  createdAt: '',
  updatedAt: '',
  createdBy: '',
  updatedBy: '',
};
const date = '2099-05-01T10:30';

beforeEach(() => {
  vi.spyOn(featuresApi, 'environments').mockResolvedValue(['dev', 'uat', 'production']);
  vi.spyOn(schedulesApi, 'create').mockImplementation(async (featureKey, data) => ({
    ...data,
    featureKey,
    id: 'change',
    workspaceKey: 'default',
    status: 'pending',
    createdAt: '',
    createdBy: '',
  }));
});
afterEach(() => vi.restoreAllMocks());

function openDialog(overrides: Partial<Feature> = {}) {
  const onOpenChange = vi.fn();
  render(
    <ScheduleDialog feature={{ ...feature, ...overrides }} open onOpenChange={onOpenChange} />,
    {
      providerProps: { useRealTranslations: true, namespaces: ['schedules', 'features', 'common'] },
    },
  );
  fireEvent.change(screen.getByLabelText('Fecha y hora'), { target: { value: date } });
  return onOpenChange;
}

async function choose(label: string) {
  fireEvent.keyDown(screen.getByLabelText('Tipo de cambio'), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('option', { name: label }));
}

function submit() {
  return userEvent.click(screen.getByRole('button', { name: 'Programar cambio' }));
}

it('sends a boolean toggle and converts local time to UTC', async () => {
  const close = openDialog();
  await submit();
  await waitFor(() => expect(close).toHaveBeenCalledWith(false));
  expect(schedulesApi.create).toHaveBeenCalledWith('flag', {
    changeType: 'toggle',
    payload: { enabled: false },
    scheduledAt: new Date(date).toISOString(),
  });
});

it('refreshes pending schedules only after a successful save', async () => {
  vi.spyOn(schedulesApi, 'list').mockResolvedValue([]);
  vi.mocked(schedulesApi.create).mockRejectedValueOnce(new Error('Rejected'));
  const close = vi.fn();
  render(
    <>
      <PendingSchedules featureKey={feature.key} />
      <ScheduleDialog feature={feature} open onOpenChange={close} />
    </>,
  );
  const dateField = screen.getByLabelText('form.scheduledAt');
  fireEvent.change(dateField, { target: { value: date } });
  const save = screen.getByRole('button', { name: 'scheduleChange' });
  await userEvent.click(save);
  await waitFor(() => expect(schedulesApi.create).toHaveBeenCalledTimes(1));
  expect(schedulesApi.list).toHaveBeenCalledTimes(1);
  expect(dateField).toHaveValue(date);
  expect(close).not.toHaveBeenCalled();
  await userEvent.click(save);
  await waitFor(() => expect(close).toHaveBeenCalledWith(false));
  expect(schedulesApi.list).toHaveBeenCalledTimes(2);
});

it('blocks past dates', async () => {
  openDialog();
  fireEvent.change(screen.getByLabelText('Fecha y hora'), {
    target: { value: '2000-01-01T00:00' },
  });
  await submit();
  expect(await screen.findByRole('alert')).toHaveTextContent('La fecha debe ser futura');
  expect(schedulesApi.create).not.toHaveBeenCalled();
});

it.each([
  { valueType: 'boolean', defaultValue: false },
  { valueType: 'number', defaultValue: 0 },
  { valueType: 'json', defaultValue: { active: true } },
  { valueType: 'string', defaultValue: 'false' },
] as const)('round-trips a $valueType default value', async (value) => {
  openDialog(value);
  await choose('Cambiar valor por defecto');
  await submit();
  await waitFor(() =>
    expect(schedulesApi.create).toHaveBeenCalledWith('flag', {
      changeType: 'default_value',
      payload: { defaultValue: value.defaultValue },
      scheduledAt: new Date(date).toISOString(),
    }),
  );
});

it('rejects malformed JSON without scheduling or closing', async () => {
  const close = openDialog({ valueType: 'json', defaultValue: { active: false } });
  await choose('Cambiar valor por defecto');
  fireEvent.change(screen.getByLabelText('Nuevo valor por defecto'), { target: { value: '{' } });
  await submit();
  expect(await screen.findByRole('alert')).toHaveTextContent('json');
  expect(schedulesApi.create).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it('requires explicit all after clearing the last environment', async () => {
  openDialog();
  await choose('Cambiar entornos');
  const dev = await screen.findByRole('checkbox', { name: 'dev' });
  expect(dev).toBeChecked();
  await userEvent.click(dev);
  await submit();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Selecciona uno o más entornos o elige todos.',
  );
  expect(schedulesApi.create).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Todos los entornos' }));
  await submit();
  await waitFor(() =>
    expect(schedulesApi.create).toHaveBeenCalledWith(
      'flag',
      expect.objectContaining({ changeType: 'environment', payload: { environments: [] } }),
    ),
  );
});

it('blocks environment scheduling until the environment list has loaded', async () => {
  vi.mocked(featuresApi.environments).mockRejectedValueOnce(new Error('Unavailable'));
  openDialog();
  await choose('Cambiar entornos');
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar');
  expect(screen.getByRole('button', { name: 'Programar cambio' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('checkbox', { name: 'dev' })).toBeChecked();
  expect(schedulesApi.create).not.toHaveBeenCalled();
});

it('schedules specific environments and clears the all option', async () => {
  openDialog({ environments: [] });
  await choose('Cambiar entornos');
  await userEvent.click(await screen.findByRole('checkbox', { name: 'uat' }));
  await userEvent.click(screen.getByRole('checkbox', { name: 'production' }));
  expect(screen.getByRole('checkbox', { name: 'Todos los entornos' })).not.toBeChecked();
  await submit();
  await waitFor(() =>
    expect(schedulesApi.create).toHaveBeenCalledWith(
      'flag',
      expect.objectContaining({ payload: { environments: ['uat', 'production'] } }),
    ),
  );
});
