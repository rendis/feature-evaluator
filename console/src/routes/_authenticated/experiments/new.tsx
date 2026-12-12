import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Navigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { ExperimentForm } from '@/components/experiments/experiment-form';
import { EmptyState } from '@/components/shared/empty-state';
import { ApiErrorState } from '@/components/shared/error-state';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { PageHeader } from '@/components/shared/page-header';
import { usePermissions } from '@/hooks/use-permissions';
import { featureQueries } from '@/queries/feature-queries';

export const Route = createFileRoute('/_authenticated/experiments/new')({
  component: NewExperimentPage,
  pendingComponent: () => <LoadingSkeleton rows={5} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function NewExperimentPage() {
  const { can } = usePermissions();
  return can('experiments.write') ? <NewExperimentForm /> : <Navigate to="/auth/access-denied" />;
}

function NewExperimentForm() {
  const { t } = useTranslation('experiments');
  const { data: features } = useSuspenseQuery(featureQueries.catalog());

  return (
    <div className="space-y-6">
      <PageHeader title={t('form.createTitle')} description={t('form.createDescription')} />
      {features.length ? (
        <ExperimentForm features={features} />
      ) : (
        <EmptyState title={t('form.noFeatures')} description={t('form.noFeaturesDescription')} />
      )}
    </div>
  );
}
