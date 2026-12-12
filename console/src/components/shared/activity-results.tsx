import { useTranslation } from 'react-i18next';

import type { PaginatedResponse } from '@/api/types';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import { EmptyState } from '@/components/shared/empty-state';
import { ApiErrorState } from '@/components/shared/error-state';
import { ListPagination } from '@/components/shared/list-pagination';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';

interface ActivityResultsProps<T> {
  query: UseQueryResult<PaginatedResponse<T>>;
  namespace: 'audit' | 'history';
  icon: ReactNode;
  onPageChange: (page: number) => void;
  children: (items: T[]) => ReactNode;
}

export function ActivityResults<T>({
  query,
  namespace,
  icon,
  onPageChange,
  children,
}: ActivityResultsProps<T>) {
  const { t } = useTranslation(namespace);
  if (query.error)
    return <ApiErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <LoadingSkeleton rows={5} />;

  const { data, pagination } = query.data;
  return (
    <section aria-busy={query.isFetching} className="space-y-4 aria-busy:opacity-60">
      {data.length ? (
        children(data)
      ) : (
        <EmptyState icon={icon} title={t('empty.title')} description={t('empty.description')} />
      )}
      <ListPagination
        page={pagination.page}
        totalPages={pagination.totalPages}
        onPageChange={onPageChange}
      />
    </section>
  );
}
