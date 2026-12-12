import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { FolderOpen, Plus } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListSegmentsParams } from '@/api/segments';

import { SegmentForm } from '@/components/segments/segment-form';
import { SegmentList } from '@/components/segments/segment-list';
import { EmptyState } from '@/components/shared/empty-state';
import { ApiErrorState } from '@/components/shared/error-state';
import { ListPagination } from '@/components/shared/list-pagination';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { PageHeader } from '@/components/shared/page-header';
import { PermissionButton } from '@/components/shared/permission-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useDebounce } from '@/hooks/use-debounce';
import { segmentQueries } from '@/queries/segment-queries';

export const Route = createFileRoute('/_authenticated/segments/')({
  component: SegmentsPage,
  pendingComponent: () => <LoadingSkeleton rows={5} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function SegmentsPage() {
  const { t } = useTranslation('segments');
  const navigate = useNavigate();
  const [params, setParams] = useState<ListSegmentsParams>({ page: 1, pageSize: 20 });
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search.trim(), 300);
  const filters = useDeferredValue(params);
  const querySearch = useDeferredValue(debouncedSearch);
  const filtered = !!querySearch || (filters.page ?? 1) > 1;
  const reset = () => {
    setSearch('');
    setParams({ page: 1, pageSize: 20 });
  };
  const [formOpen, setFormOpen] = useState(false);
  const { data } = useSuspenseQuery(
    segmentQueries.list({ ...filters, search: querySearch || undefined }),
  );

  const segments = data.data;
  const pagination = data.pagination;
  const openCreateForm = () => setFormOpen(true);
  const handlePageChange = (page: number) => {
    setParams((previous) => ({ ...previous, page }));
  };

  return (
    <div className="space-y-5" aria-busy={filters !== params || querySearch !== debouncedSearch}>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <PermissionButton permission="segments.write" onClick={openCreateForm}>
            <Plus className="size-4" />
            {t('createSegment')}
          </PermissionButton>
        }
      />

      <Input
        aria-label={t('actions.search', { ns: 'common' })}
        placeholder={t('actions.search', { ns: 'common' })}
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
          if (params.page !== 1) setParams({ ...params, page: 1 });
        }}
        className="max-w-xs"
      />

      {segments.length === 0 ? (
        <EmptyState
          icon={<FolderOpen className="h-10 w-10" />}
          title={filtered ? t('empty.noMatches', { ns: 'common' }) : t('empty.title')}
          description={filtered ? t('empty.hint', { ns: 'common' }) : t('empty.description')}
          action={
            filtered && (
              <Button variant="outline" onClick={reset}>
                {t('actions.clearFilters', { ns: 'common' })}
              </Button>
            )
          }
        />
      ) : (
        <>
          <SegmentList segments={segments} />
          {pagination.totalPages > 1 ? (
            <ListPagination
              page={pagination.page}
              totalPages={pagination.totalPages}
              onPageChange={handlePageChange}
            />
          ) : null}
        </>
      )}

      <SegmentForm
        open={formOpen}
        onOpenChange={setFormOpen}
        onSuccess={(key) => navigate({ to: '/segments/$segmentKey', params: { segmentKey: key } })}
      />
    </div>
  );
}
