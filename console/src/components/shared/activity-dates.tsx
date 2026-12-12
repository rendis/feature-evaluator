import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';

interface Range {
  from?: string;
  to?: string;
}

export function ActivityDates({
  namespace,
  range,
  onChange,
}: {
  namespace: 'audit' | 'history';
  range: Range;
  onChange: (patch: Range) => void;
}) {
  const { t } = useTranslation(namespace);
  return (
    <>
      <label className="grid min-w-0 gap-2 text-sm font-medium">
        {t('filters.from')}
        <Input
          type="date"
          max={range.to || undefined}
          value={range.from ?? ''}
          onChange={(e) => onChange({ from: e.target.value })}
        />
      </label>
      <label className="grid min-w-0 gap-2 text-sm font-medium">
        {t('filters.to')}
        <Input
          type="date"
          min={range.from || undefined}
          value={range.to ?? ''}
          onChange={(e) => onChange({ to: e.target.value })}
        />
      </label>
    </>
  );
}
