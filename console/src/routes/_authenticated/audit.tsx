import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListAuditErrorsParams } from '@/api/audit';

import { AuditFilters } from '@/components/audit/audit-filters';
import { AuditTable } from '@/components/audit/audit-table';
import { ActivityResults } from '@/components/shared/activity-results';
import { ApiErrorState } from '@/components/shared/error-state';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { PageHeader } from '@/components/shared/page-header';
import { useDebounce } from '@/hooks/use-debounce';
import { auditQueries } from '@/queries/audit-queries';

export const Route = createFileRoute('/_authenticated/audit')({
  component: AuditPage,
  pendingComponent: () => <LoadingSkeleton rows={8} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function AuditPage() {
  const { t } = useTranslation('audit');
  const [params, setParams] = useState<ListAuditErrorsParams>({
    page: 1,
    pageSize: 25,
  });
  const filters = useDebounce(params, 250);
  const query = useQuery({ ...auditQueries.errors(filters), placeholderData: keepPreviousData });

  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} />
      <AuditFilters params={params} onChange={setParams} />
      <ActivityResults
        query={query}
        namespace="audit"
        icon={<AlertTriangle className="size-10" />}
        onPageChange={(page) => setParams((p) => ({ ...p, page }))}
      >
        {(errors) => <AuditTable errors={errors} />}
      </ActivityResults>
    </div>
  );
}
