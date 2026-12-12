import userEvent from '@testing-library/user-event';

import { ExperimentDetailHeader } from './experiment-detail-header';

import type { Experiment } from '@/api/types';

import { render, screen } from '@/test/test-utils';

const state = vi.hoisted(() => ({
  canWrite: true,
  pending: false,
  complete: vi.fn(),
  start: vi.fn(),
}));

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ can: () => state.canWrite }),
}));
vi.mock('@/mutations/experiment-mutations', () => ({
  useCompleteExperiment: () => ({ mutate: state.complete, isPending: state.pending }),
  useStartExperiment: () => ({ mutate: state.start, isPending: false }),
  usePauseExperiment: () => ({ mutate: vi.fn(), isPending: false }),
}));

const experiment: Experiment = {
  id: 'experiment',
  workspaceKey: 'default',
  name: 'Test',
  featureKey: 'flag',
  description: '',
  status: 'draft',
  variants: [],
  metrics: [],
  createdAt: '',
  updatedAt: '',
  createdBy: '',
};

afterEach(() => {
  state.canWrite = true;
  state.pending = false;
  state.complete.mockClear();
  state.start.mockClear();
});

it('blocks starting a draft with unsaved changes and hides write actions for viewers', () => {
  const { rerender } = render(<ExperimentDetailHeader experiment={experiment} draftBusy />);
  expect(screen.getByRole('button', { name: 'actions.start' })).toBeDisabled();
  expect(screen.getByText('actions.startRequiresSave')).toBeInTheDocument();
  state.canWrite = false;
  rerender(<ExperimentDetailHeader experiment={experiment} />);
  expect(screen.queryByRole('button', { name: 'actions.start' })).not.toBeInTheDocument();
});

it('lets the user confirm completion from paused and blocks competing actions while pending', async () => {
  const { rerender } = render(
    <ExperimentDetailHeader experiment={{ ...experiment, status: 'paused' }} />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'actions.complete' }));
  expect(state.complete).not.toHaveBeenCalled();
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('confirm.complete.description');
  await user.click(screen.getByRole('button', { name: 'actions.complete' }));
  expect(state.complete).toHaveBeenCalledWith(experiment.id, expect.any(Object));
  state.pending = true;
  rerender(<ExperimentDetailHeader experiment={{ ...experiment, status: 'paused' }} />);
  expect(screen.getByRole('button', { name: 'actions.resume' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'actions.complete' })).toBeDisabled();
});
