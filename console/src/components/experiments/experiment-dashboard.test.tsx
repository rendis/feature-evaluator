import userEvent from '@testing-library/user-event';

import { ExperimentDashboard } from './experiment-dashboard';

import type { Experiment } from '@/api/types';

import { render, screen } from '@/test/test-utils';

vi.mock('./experiment-results-chart', () => ({ ExperimentResultsChart: () => null }));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ can: () => true }) }));
const resultsQuery = vi.hoisted(() =>
  vi.fn(async () => ({
    totalExposures: 0,
    totalConversions: 0,
    variants: [],
    isSignificant: false,
  })),
);
vi.mock('@/api/experiments', () => ({ experimentsApi: { results: resultsQuery } }));

const experiment: Experiment = {
  id: 'experiment',
  workspaceKey: 'default',
  name: 'Test',
  featureKey: 'flag',
  description: '',
  status: 'running',
  variants: [
    { key: 'control', weight: 50, value: false },
    { key: 'treatment', weight: 50, value: true },
  ],
  metrics: [],
  createdAt: '',
  updatedAt: '',
  createdBy: '',
};

it('offers winner selection only after completion', async () => {
  const { rerender } = render(<ExperimentDashboard experiment={experiment} />);
  await screen.findByRole('table');
  expect(screen.queryByText('actions.declareWinner')).not.toBeInTheDocument();
  rerender(<ExperimentDashboard experiment={{ ...experiment, status: 'completed' }} />);
  expect(screen.getByRole('button', { name: 'treatment' })).toBeEnabled();
});

it('retries a failed results request and only shows exposures when no metric is configured', async () => {
  resultsQuery.mockRejectedValueOnce(new Error('failed'));
  render(<ExperimentDashboard experiment={experiment} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('results.error');
  await userEvent.click(screen.getByRole('button', { name: 'actions.retry' }));
  expect(await screen.findByRole('table')).toBeInTheDocument();
  expect(screen.getByText('results.noMetric')).toBeInTheDocument();
  expect(
    screen.queryByRole('columnheader', { name: 'results.conversions' }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'results.title' })).toHaveAttribute('tabindex', '0');
});
