import { useTranslation } from 'react-i18next';

import type { ListChangelogParams } from '@/api/changelog';

import { ActivityDates } from '@/components/shared/activity-dates';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface ChangeFiltersProps {
  params: ListChangelogParams;
  onChange: (params: ListChangelogParams) => void;
}

const ENTITY_TYPES = ['feature', 'rule', 'segment', 'pack', 'experiment'] as const;
const ACTIONS = ['create', 'update', 'delete', 'toggle', 'reorder'] as const;

export function ChangeFilters({ params, onChange }: ChangeFiltersProps) {
  const { t } = useTranslation('history');

  const update = (patch: Partial<ListChangelogParams>) => {
    onChange({ ...params, ...patch, page: 1 });
  };

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
      <div className="grid min-w-0 gap-2 text-sm font-medium">
        <label htmlFor="change-entityType">{t('filters.entityType')}</label>
        <Select
          value={params.entityType ?? '_all'}
          onValueChange={(v) => update({ entityType: v === '_all' ? undefined : v })}
        >
          <SelectTrigger id="change-entityType">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="_all">{t('filters.allEntities')}</SelectItem>
            {ENTITY_TYPES.map((et) => (
              <SelectItem key={et} value={et}>
                {t(`entityType.${et}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid min-w-0 gap-2 text-sm font-medium">
        <label htmlFor="change-action">{t('filters.action')}</label>
        <Select
          value={params.action ?? '_all'}
          onValueChange={(v) => update({ action: v === '_all' ? undefined : v })}
        >
          <SelectTrigger id="change-action">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="_all">{t('filters.allActions')}</SelectItem>
            {ACTIONS.map((a) => (
              <SelectItem key={a} value={a}>
                {t(`action.${a}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <label className="grid min-w-0 gap-2 text-sm font-medium">
        {t('filters.actor')}
        <Input
          type="search"
          value={params.actor ?? ''}
          onChange={(e) => update({ actor: e.target.value })}
        />
      </label>
      <ActivityDates namespace="history" range={params} onChange={update} />
    </div>
  );
}
