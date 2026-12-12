import { useTranslation } from 'react-i18next';

import type { ListAuditErrorsParams } from '@/api/audit';

import { ActivityDates } from '@/components/shared/activity-dates';
import { Input } from '@/components/ui/input';

interface AuditFiltersProps {
  params: ListAuditErrorsParams;
  onChange: (params: ListAuditErrorsParams) => void;
}

export function AuditFilters({ params, onChange }: AuditFiltersProps) {
  const { t } = useTranslation('audit');

  const update = (patch: Partial<ListAuditErrorsParams>) => {
    onChange({ ...params, ...patch, page: 1 });
  };

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
      {(['featureKey', 'tenantId', 'errorType'] as const).map((key) => (
        <label key={key} className="grid min-w-0 gap-2 text-sm font-medium">
          {t(`filters.${key}`)}
          <Input
            type="search"
            value={params[key] ?? ''}
            onChange={(e) => update({ [key]: e.target.value })}
          />
        </label>
      ))}
      <ActivityDates namespace="audit" range={params} onChange={update} />
    </div>
  );
}
