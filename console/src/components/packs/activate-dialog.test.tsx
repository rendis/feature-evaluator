import { ActivateDialog } from './activate-dialog';

import { ApiClientError } from '@/api/client';
import { packsApi } from '@/api/packs';
import { fireEvent, render, screen, waitFor } from '@/test/test-utils';

const can = vi.hoisted(() => vi.fn(() => true));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ can }) }));

afterEach(() => {
  vi.restoreAllMocks();
  can.mockReturnValue(true);
});

function setup() {
  const activate = vi.spyOn(packsApi, 'activate').mockImplementation(async (packKey, data) => ({
    ...data,
    packKey,
    id: 'id',
    activatedAt: '2025-01-01T00:00:00Z',
    activatedBy: 'admin',
  }));
  const props = { packKey: 'pro', open: true, onOpenChange: vi.fn() };
  const { rerender } = render(<ActivateDialog {...props} />);
  fireEvent.change(screen.getByLabelText('activations.targetIdLabel.tenant'), {
    target: { value: '001' },
  });
  return {
    activate,
    props,
    rerender,
    save: screen.getByRole('button', { name: 'activations.activate' }),
  };
}

function setExpiry(value: string) {
  fireEvent.click(screen.getByLabelText('activations.setExpiration'));
  fireEvent.change(screen.getByLabelText('activations.expires'), { target: { value } });
}

it('drops the old ID on a target change and submits the new ID without an expiration', async () => {
  const { activate, save } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'targetTypes.campus' }));
  const campus = screen.getByLabelText('activations.targetIdLabel.campus');
  expect(campus).toHaveValue('');
  expect(save).toBeDisabled();
  fireEvent.change(campus, { target: { value: ' 002 ' } });
  fireEvent.click(save);
  await waitFor(() =>
    expect(activate).toHaveBeenCalledWith('pro', {
      targetType: 'campus',
      targetId: '002',
      expiresAt: null,
    }),
  );
});

it('lets the operator keep literal spaces and never allows a whitespace-only ID', async () => {
  const { activate, save } = setup();
  const input = screen.getByLabelText('activations.targetIdLabel.tenant');
  fireEvent.change(input, { target: { value: '  ' } });
  expect(save).toBeDisabled();
  fireEvent.change(input, { target: { value: ' 001 ' } });
  fireEvent.click(screen.getByLabelText('activations.keepSpaces'));
  fireEvent.click(save);
  await waitFor(() =>
    expect(activate).toHaveBeenCalledWith('pro', {
      targetType: 'tenant',
      targetId: ' 001 ',
      expiresAt: null,
    }),
  );
});

it('rejects empty and past dates and submits a future local time as UTC', async () => {
  const { activate, save } = setup();
  setExpiry('invalid');
  expect(save).toBeDisabled();
  const input = screen.getByLabelText('activations.expires');
  fireEvent.change(input, { target: { value: '2001-01-01T12:00' } });
  expect(screen.getByRole('alert')).toHaveTextContent('activations.invalidExpiry');
  expect(save).toBeDisabled();
  expect(activate).not.toHaveBeenCalled();
  const future = '2099-01-01T12:15';
  fireEvent.change(input, { target: { value: future } });
  fireEvent.click(save);
  await waitFor(() =>
    expect(activate).toHaveBeenCalledWith('pro', {
      targetType: 'tenant',
      targetId: '001',
      expiresAt: new Date(future).toISOString(),
    }),
  );
});

it('rechecks the deadline on submission if the expiry timer has not fired', () => {
  const { activate, save } = setup();
  const value = '2099-01-01T12:15';
  setExpiry(value);
  expect(save).toBeEnabled();
  vi.spyOn(Date, 'now').mockReturnValue(new Date(value).getTime());
  fireEvent.click(save);
  expect(screen.getByRole('alert')).toHaveTextContent('activations.invalidExpiry');
  expect(activate).not.toHaveBeenCalled();
});

it('discards the old target and date after closing from the parent', () => {
  const { props, rerender } = setup();
  setExpiry('2099-01-01T12:15');
  rerender(<ActivateDialog {...props} open={false} />);
  rerender(<ActivateDialog {...props} />);
  expect(screen.getByLabelText('activations.targetIdLabel.tenant')).toHaveValue('');
  expect(screen.getByLabelText('activations.setExpiration')).not.toBeChecked();
});

it('explains server-side expiration without losing the target', async () => {
  const { activate, save } = setup();
  activate.mockRejectedValueOnce(
    new ApiClientError(400, {
      code: 'BAD_REQUEST',
      messageKey: 'error.invalidExpiresAt',
      message: 'Expired',
      requestId: '1',
    }),
  );
  setExpiry('2099-01-01T12:15');
  fireEvent.click(save);
  expect(await screen.findByRole('alert')).toHaveTextContent('activations.invalidExpiry');
  expect(screen.getByLabelText('activations.targetIdLabel.tenant')).toHaveValue('001');
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByLabelText('activations.setExpiration'));
  expect(save).toBeEnabled();
});

it('closes the assignment editor if write permission is lost', () => {
  const { props, rerender } = setup();
  can.mockReturnValue(false);
  rerender(<ActivateDialog {...props} />);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
