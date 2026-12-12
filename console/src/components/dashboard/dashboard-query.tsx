import { useTranslation } from 'react-i18next';

import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import { ApiClientError } from '@/api/client';
import { ApiErrorState, ErrorState } from '@/components/shared/error-state';
import { Skeleton } from '@/components/ui/skeleton';

export function DashboardQuery<T>({
  query,
  children,
}: {
  query: UseQueryResult<T>;
  children: (data: T) => ReactNode;
}) {
  const { t } = useTranslation('dashboard');
  if (query.isPending) return <Skeleton className="h-48 w-full rounded-xl" />;
  if (query.data === undefined) {
    if (
      query.error instanceof ApiClientError &&
      query.error.messageKey === 'error.metricsUnavailable'
    ) {
      return (
        <ErrorState
          message={t('operations.degradedMetrics')}
          onRetry={() => void query.refetch()}
        />
      );
    }
    return <ApiErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }
  return children(query.data);
}
