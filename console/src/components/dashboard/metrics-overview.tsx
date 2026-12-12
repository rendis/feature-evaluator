import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { DashboardQuery } from './dashboard-query';

import type { MetricsOverview as Overview } from '@/api/dashboard';

import { useLocaleFormatters } from '@/hooks/use-locale-formatters';
import { dashboardQueries } from '@/queries/dashboard-queries';

type Day = Overview['trend'][number];

function DayColumn({
  day,
  peak,
  name,
  selected,
  onSelect,
}: {
  day: Day;
  peak: number;
  name: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const { formatDate, formatNumber } = useLocaleFormatters();
  const label = formatDate(day.date, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return (
    <label className="group relative flex min-w-0 cursor-pointer flex-col items-center gap-2 text-xs">
      <input
        type="radio"
        className="peer sr-only"
        name={name}
        aria-label={label}
        checked={selected}
        onChange={onSelect}
      />
      <span className="text-muted-foreground peer-checked:text-foreground max-w-full truncate font-medium tabular-nums">
        {formatNumber(day.total, { notation: 'compact', maximumFractionDigits: 1 })}
      </span>
      <span className="bg-primary/5 ring-ring flex h-24 w-full max-w-12 items-end overflow-hidden rounded-md peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2">
        <span
          className="bg-primary/55 group-hover:bg-primary/80 w-full rounded-t-md group-has-checked:bg-primary motion-safe:transition-[height,background-color]"
          style={{ height: `${(day.total / peak) * 100}%`, minHeight: day.total ? 2 : 0 }}
        />
      </span>
      <time
        className="text-muted-foreground peer-checked:text-primary text-center peer-checked:font-semibold"
        dateTime={day.date}
      >
        {label}
      </time>
    </label>
  );
}

export function DailyTrend({ trend }: Pick<Overview, 'trend'>) {
  const { t } = useTranslation('dashboard');
  const { formatNumber, formatDate } = useLocaleFormatters();
  const [selected, select] = useState<string>();
  const name = useId();
  const days = [...trend].sort((a, b) => a.date.localeCompare(b.date));
  const day = days.find(({ date }) => date === selected) ?? days.at(-1);
  const peak = Math.max(...days.map((d) => d.total));
  if (!day || peak === 0)
    return <p className="text-muted-foreground py-10 text-center text-sm">{t('metrics.empty')}</p>;
  return (
    <>
      <fieldset className="relative grid min-w-0 grid-flow-col auto-cols-fr gap-1 sm:gap-2">
        <legend className="sr-only">{t('metrics.selectDay')}</legend>
        {days.map((item) => (
          <DayColumn
            key={item.date}
            day={item}
            peak={peak}
            selected={item.date === day.date}
            onSelect={() => select(item.date)}
            name={name}
          />
        ))}
      </fieldset>
      <output className="text-muted-foreground mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-sm tabular-nums">
        <time dateTime={day.date}>
          {formatDate(day.date, { day: 'numeric', month: 'long', timeZone: 'UTC' })}
        </time>
        <span className="text-foreground font-semibold">
          {t('metrics.totalEvals', { total: formatNumber(day.total) })}
        </span>
        <span className={day.errors ? 'text-destructive font-semibold' : undefined}>
          {t('metrics.errorRate', {
            errors: formatNumber(day.errors),
            rate:
              day.total > 0
                ? formatNumber(day.errors / day.total, {
                    style: 'percent',
                    maximumFractionDigits: 2,
                  })
                : '—',
          })}
        </span>
      </output>
    </>
  );
}

export function MetricsOverview() {
  const { t } = useTranslation('dashboard');
  const query = useQuery(dashboardQueries.metricsOverview());
  return (
    <section className="bg-card min-w-0 rounded-xl border p-4">
      <h2 className="mb-4 text-sm font-semibold">{t('metrics.trend')}</h2>
      <DashboardQuery query={query}>{(data) => <DailyTrend trend={data.trend} />}</DashboardQuery>
    </section>
  );
}
