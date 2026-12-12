import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { FlaskConical, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ExperimentList } from '@/components/experiments/experiment-list';
import { EmptyState } from '@/components/shared/empty-state';
import { ApiErrorState } from '@/components/shared/error-state';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { usePermissions } from '@/hooks/use-permissions';
import { experimentQueries } from '@/queries/experiment-queries';

export const Route = createFileRoute('/_authenticated/experiments/')({
  component: ExperimentsPage,
  pendingComponent: () => <LoadingSkeleton rows={5} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function ExperimentsPage() {
  const { t } = useTranslation('experiments');
  const { can } = usePermissions();
  const canCreate = can('experiments.write');
  const { data: experiments } = useSuspenseQuery(experimentQueries.list());

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          canCreate && (
            <Button asChild>
              <Link to="/experiments/new">
                <Plus className="mr-2 h-4 w-4" />
                {t('create')}
              </Link>
            </Button>
          )
        }
      />

      {experiments.length === 0 ? (
        <EmptyState
          icon={<FlaskConical className="h-10 w-10" />}
          title={t('empty.title')}
          description={canCreate ? t('empty.description') : undefined}
        />
      ) : (
        <ExperimentList experiments={experiments} />
      )}
    </div>
  );
}
