import { ExperimentResultsTable } from './experiment-results-table';

import type { ExperimentResults } from '@/api/types';

import { render, screen } from '@/test/test-utils';

it('shows conversion statistics and significance only with a configured metric', () => {
  const results: ExperimentResults = {
    experimentId: 'experiment',
    totalExposures: 10,
    totalConversions: 5,
    isSignificant: true,
    variants: [
      {
        variantKey: 'control',
        exposures: 10,
        conversions: 5,
        conversionRate: 0.5,
        confidenceLow: 0.2,
        confidenceHigh: 0.8,
      },
    ],
  };
  const { rerender } = render(
    <ExperimentResultsTable results={results} winnerKey="control" showConversions />,
  );
  expect(screen.getByText('results.significant')).toBeInTheDocument();
  expect(screen.getByText(/results.totalConversions/)).toHaveTextContent('5');
  expect(screen.getByRole('rowheader')).toHaveTextContent('winner');
  expect(screen.getByRole('cell', { name: /50\s*%/ })).toBeInTheDocument();

  rerender(<ExperimentResultsTable results={results} showConversions={false} />);
  expect(screen.getByText(/results.totalExposures/)).toHaveTextContent('10');
  expect(screen.queryByText(/results.totalConversions/)).not.toBeInTheDocument();
  expect(screen.queryByText('results.significant')).not.toBeInTheDocument();
  expect(screen.getByRole('cell')).toHaveTextContent('10');
});
