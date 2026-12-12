import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { Plus, ToggleLeft } from 'lucide-react';
import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';

import { ActivityFeed } from '@/components/dashboard/activity-feed';
import { ErrorSummaryCard } from '@/components/dashboard/error-summary-card';
import { MetricsSection } from '@/components/dashboard/metrics-section';
import { StatsGrid } from '@/components/dashboard/stats-grid';
import { SystemOperationsPanel } from '@/components/dashboard/system-operations-panel';
import { EmptyState } from '@/components/shared/empty-state';
import { ApiErrorState } from '@/components/shared/error-state';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { PageHeader } from '@/components/shared/page-header';
import { PermissionButton } from '@/components/shared/permission-button';
import { Skeleton } from '@/components/ui/skeleton';
import { dashboardQueries } from '@/queries/dashboard-queries';

export const Route = createFileRoute('/_authenticated/')({
  component: DashboardPage,
  pendingComponent: () => <LoadingSkeleton rows={6} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function StatsSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {Array.from({ length: 4 }).map((_, i) => (
        <Skeleton key={i} className="h-24 w-full rounded-lg" />
      ))}
    </div>
  );
}

function DashboardContent() {
  const { t } = useTranslation('dashboard');
  const { data } = useSuspenseQuery(dashboardQueries.stats());

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          data.totalFeatures > 0 ? (
            <PermissionButton permission="features.write" asChild>
              <Link to="/features/new">
                <Plus aria-hidden="true" />
                {t('empty.cta')}
              </Link>
            </PermissionButton>
          ) : undefined
        }
      />
      <StatsGrid data={data} />
      <SystemOperationsPanel />
      {data.totalFeatures === 0 ? (
        <EmptyState
          icon={<ToggleLeft className="h-10 w-10" />}
          title={t('empty.title')}
          description={t('empty.description')}
          action={
            <PermissionButton permission="features.write" asChild>
              <Link to="/features/new">{t('empty.cta')}</Link>
            </PermissionButton>
          }
        />
      ) : (
        <>
          <MetricsSection />
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1.6fr_1fr]">
            <ActivityFeed />
            <ErrorSummaryCard />
          </div>
        </>
      )}
    </>
  );
}

function DashboardPage() {
  return (
    <div className="space-y-5">
      <Suspense fallback={<StatsSkeleton />}>
        <DashboardContent />
      </Suspense>
    </div>
  );
}
