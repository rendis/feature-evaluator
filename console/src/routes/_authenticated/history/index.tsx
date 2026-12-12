import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { History } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListChangelogParams } from '@/api/changelog';

import { ChangeFilters } from '@/components/history/change-filters';
import { ChangeTimeline } from '@/components/history/change-timeline';
import { ActivityResults } from '@/components/shared/activity-results';
import { ApiErrorState } from '@/components/shared/error-state';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { PageHeader } from '@/components/shared/page-header';
import { useDebounce } from '@/hooks/use-debounce';
import { changelogQueries } from '@/queries/changelog-queries';

export const Route = createFileRoute('/_authenticated/history/')({
  component: HistoryPage,
  pendingComponent: () => <LoadingSkeleton rows={8} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function HistoryPage() {
  const { t } = useTranslation('history');
  const [params, setParams] = useState<ListChangelogParams>({ page: 1, pageSize: 20 });
  const filters = useDebounce(params, 250);
  const query = useQuery({ ...changelogQueries.list(filters), placeholderData: keepPreviousData });

  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} />
      <ChangeFilters params={params} onChange={setParams} />
      <ActivityResults
        query={query}
        namespace="history"
        icon={<History className="size-10" />}
        onPageChange={(page) => setParams((p) => ({ ...p, page }))}
      >
        {(entries) => <ChangeTimeline entries={entries} />}
      </ActivityResults>
    </div>
  );
}
