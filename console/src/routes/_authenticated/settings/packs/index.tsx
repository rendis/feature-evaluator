import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { Package, Plus, Search } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PackForm } from '@/components/packs/pack-form';
import { PackList } from '@/components/packs/pack-list';
import { EmptyState } from '@/components/shared/empty-state';
import { ApiErrorState } from '@/components/shared/error-state';
import { ListPagination } from '@/components/shared/list-pagination';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { PageHeader } from '@/components/shared/page-header';
import { PermissionButton } from '@/components/shared/permission-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useDebounce } from '@/hooks/use-debounce';
import { packQueries } from '@/queries/pack-queries';

export const Route = createFileRoute('/_authenticated/settings/packs/')({
  component: PacksPage,
  pendingComponent: () => <LoadingSkeleton rows={5} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function PacksPage() {
  const { t } = useTranslation('packs');
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);

  const debounced = useDebounce(search.trim(), 250);
  const querySearch = useDeferredValue(debounced);
  const queryPage = useDeferredValue(page);
  const filtered = !!querySearch || queryPage > 1;
  const { data } = useSuspenseQuery(
    packQueries.list({ search: querySearch, page: queryPage, pageSize: 20 }),
  );
  const packs = data.data;
  const pagination = data.pagination;

  return (
    <div className="space-y-5" aria-busy={queryPage !== page || querySearch !== debounced}>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <PermissionButton permission="packs.write" onClick={() => setFormOpen(true)}>
            <Plus className="mr-2 h-4 w-4" />
            {t('createPack')}
          </PermissionButton>
        }
      />

      <div className="relative">
        <Search className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2" />
        <Input
          type="search"
          className="pl-9"
          aria-label={t('search')}
          placeholder={t('search')}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
      </div>

      {packs.length === 0 ? (
        <EmptyState
          icon={<Package className="size-10" />}
          title={filtered ? t('empty.noMatches', { ns: 'common' }) : t('empty.title')}
          description={filtered ? t('empty.hint', { ns: 'common' }) : t('empty.description')}
          action={
            filtered && (
              <Button
                variant="outline"
                onClick={() => {
                  setSearch('');
                  setPage(1);
                }}
              >
                {t('actions.clearFilters', { ns: 'common' })}
              </Button>
            )
          }
        />
      ) : (
        <>
          <PackList packs={packs} />
          <ListPagination
            page={pagination.page}
            totalPages={pagination.totalPages}
            onPageChange={setPage}
          />
        </>
      )}

      <PackForm
        open={formOpen}
        onOpenChange={setFormOpen}
        onSuccess={(key) => navigate({ to: '/settings/packs/$packKey', params: { packKey: key } })}
      />
    </div>
  );
}
