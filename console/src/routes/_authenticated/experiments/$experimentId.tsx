import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';

import { ExperimentDetail } from '@/components/experiments/experiment-detail';
import { ApiErrorState } from '@/components/shared/error-state';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { experimentQueries } from '@/queries/experiment-queries';

export const Route = createFileRoute('/_authenticated/experiments/$experimentId')({
  component: ExperimentDetailPage,
  pendingComponent: () => <LoadingSkeleton rows={8} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function ExperimentDetailPage() {
  const { experimentId } = Route.useParams();
  const { data: experiment } = useSuspenseQuery(experimentQueries.detail(experimentId));
  return <ExperimentDetail key={experimentId} experiment={experiment} />;
}
