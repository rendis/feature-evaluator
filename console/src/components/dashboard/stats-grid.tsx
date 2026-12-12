import { Layers, ListChecks, ToggleRight, UsersRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { DashboardStats } from '@/api/dashboard';

import { useLocaleFormatters } from '@/hooks/use-locale-formatters';

export function StatsGrid({ data }: { data: DashboardStats }) {
  const { t } = useTranslation('dashboard');
  const { formatNumber } = useLocaleFormatters();
  const cards = [
    {
      title: t('stats.totalFeatures'),
      value: data.totalFeatures,
      icon: Layers,
      tone: 'bg-accent-soft text-accent-soft-foreground',
    },
    {
      title: t('stats.activeFeatures'),
      value: data.activeFeatures,
      icon: ToggleRight,
      tone: 'bg-success-soft text-success-soft-foreground',
    },
    {
      title: t('stats.totalSegments'),
      value: data.totalSegments,
      icon: UsersRound,
      tone: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
    },
    {
      title: t('stats.totalMembers'),
      value: data.totalSegmentMembers,
      icon: ListChecks,
      tone: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
    },
  ];

  return (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {cards.map(({ title, value, icon: Icon, tone }) => (
        <div
          key={title}
          className="bg-card relative flex min-w-0 flex-col justify-between gap-1 rounded-xl border p-4"
        >
          <dt className="text-muted-foreground pr-5 text-sm font-medium sm:pr-10">
            {title}
            <span
              className={`absolute top-3.5 right-3 grid size-6 place-items-center rounded-lg sm:top-4 sm:right-4 sm:size-9 ${tone}`}
            >
              <Icon aria-hidden="true" className="size-4 sm:size-5" />
            </span>
          </dt>
          <dd className="text-content-strong text-2xl font-bold tracking-tight tabular-nums wrap-anywhere sm:text-3xl">
            {formatNumber(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}
