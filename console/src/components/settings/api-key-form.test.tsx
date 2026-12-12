import userEvent from '@testing-library/user-event';

import { ApiKeyForm } from './api-key-form';

import type { CreateApiKeyResponse } from '@/api/types';

import { apiKeysApi } from '@/api/apikeys';
import { fireEvent, render, screen, waitFor } from '@/test/test-utils';

const created: CreateApiKeyResponse = {
  key: 'example-only',
  id: '1',
  name: 'automation',
  prefix: 'test',
  type: 'admin',
  description: '',
  permissions: ['features.read'],
  createdBy: 'admin@example.test',
  createdAt: '2024-01-01T00:00:00Z',
  expiresAt: null,
};

afterEach(() => vi.restoreAllMocks());

async function openForm() {
  const user = userEvent.setup();
  const onOpenChange = vi.fn();
  const onCreated = vi.fn();
  render(<ApiKeyForm open onOpenChange={onOpenChange} onCreated={onCreated} />);
  await user.type(screen.getByLabelText('apiKeys.name'), 'automation');
  await user.click(screen.getByRole('checkbox', { name: 'apiKeys.perm.features.read' }));
  return {
    user,
    onOpenChange,
    onCreated,
    submit: screen.getByRole('button', { name: 'apiKeys.create' }),
    cancel: screen.getByRole('button', { name: 'actions.cancel' }),
    expiration: screen.getByLabelText('apiKeys.expiration'),
  };
}

it('sends the end of the selected local expiration day as RFC3339', async () => {
  const create = vi.spyOn(apiKeysApi, 'create').mockResolvedValue(created);
  const { user, submit, expiration, onCreated } = await openForm();
  fireEvent.change(expiration, {
    target: { value: '2099-07-17' },
  });
  await user.click(submit);

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created.key));
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ expiresAt: new Date(2099, 6, 17, 23, 59, 59, 999).toISOString() }),
  );
});

it('rejects a past day and allows cancellation without creating a key', async () => {
  const create = vi.spyOn(apiKeysApi, 'create').mockResolvedValue(created);
  const { user, submit, expiration, cancel, onOpenChange } = await openForm();
  fireEvent.change(expiration, { target: { value: '2000-01-01' } });
  await user.click(submit);
  expect(await screen.findByRole('alert')).toHaveTextContent('apiKeys.expirationFuture');
  expect(expiration).toHaveAttribute('aria-invalid', 'true');
  expect(onOpenChange).not.toHaveBeenCalled();
  await user.click(cancel);
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(create).not.toHaveBeenCalled();
});

it('keeps the dialog open and prevents duplicate requests until creation finishes', async () => {
  let complete!: (value: CreateApiKeyResponse) => void;
  const pending = new Promise<CreateApiKeyResponse>((resolve) => {
    complete = resolve;
  });
  const create = vi.spyOn(apiKeysApi, 'create').mockReturnValue(pending);
  const { user, submit, cancel, onOpenChange, onCreated } = await openForm();
  await user.dblClick(submit);
  await waitFor(() => expect(submit).toBeDisabled());
  expect(cancel).toBeDisabled();
  expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
  await user.keyboard('{Escape}');
  expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(onCreated).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ expiresAt: null }));

  complete(created);
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created.key));
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('requires a permission and accepts both experiment permissions', async () => {
  const user = userEvent.setup();
  const create = vi.spyOn(apiKeysApi, 'create').mockResolvedValue(created);
  const onCreated = vi.fn();
  render(<ApiKeyForm open onOpenChange={vi.fn()} onCreated={onCreated} />, {
    providerProps: { useRealTranslations: true, namespaces: ['common', 'settings'], locale: 'en' },
  });
  await user.type(screen.getByLabelText('Name'), 'events');
  const submit = screen.getByRole('button', { name: 'Create API key' });
  await user.click(submit);
  expect(create).not.toHaveBeenCalled();
  expect(await screen.findByRole('alert')).toHaveTextContent('Select at least one permission');
  await user.click(screen.getByRole('checkbox', { name: 'Experiments read' }));
  await user.click(screen.getByRole('checkbox', { name: 'Experiments write' }));
  await user.click(submit);
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created.key));
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ permissions: ['experiments.read', 'experiments.write'] }),
  );
});
