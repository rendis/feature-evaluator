import userEvent from '@testing-library/user-event';
import { useState } from 'react';

import { ConfirmDialog } from './confirm-dialog';

import { render, screen, waitFor } from '@/test/test-utils';

it('restores keyboard focus to a controlled confirmation opener after canceling', async () => {
  const user = userEvent.setup();
  const confirm = vi.fn();
  function Example() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Remove assignment
        </button>
        <ConfirmDialog
          open={open}
          onOpenChange={setOpen}
          onConfirm={confirm}
          title="Remove?"
          description="This action removes the assignment."
          cancelLabel="Cancel"
        />
      </>
    );
  }
  render(<Example />);
  const trigger = screen.getByRole('button', { name: 'Remove assignment' });
  await user.tab();
  expect(trigger).toHaveFocus();
  await user.keyboard('{Enter}');
  const cancel = await screen.findByRole('button', { name: 'Cancel' });
  await waitFor(() => expect(cancel).toHaveFocus());
  await user.keyboard('{Enter}');
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(confirm).not.toHaveBeenCalled();
});
