import * as Tabs from '@radix-ui/react-tabs';
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { DashboardQuery } from './dashboard-query';
import { MetricsOverview } from './metrics-overview';

import { Button } from '@/components/ui/button';
import { useLocaleFormatters } from '@/hooks/use-locale-formatters';
import { dashboardQueries } from '@/queries/dashboard-queries';

interface Entry {
  key: string;
  label: string;
  count: number;
}

function Ranking({ entries }: { entries: Entry[] }) {
  const { t } = useTranslation('dashboard');
  const { formatNumber } = useLocaleFormatters();
  const ordered = [...entries].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const peak = ordered[0]?.count;
  if (!peak)
    return <p className="text-muted-foreground py-10 text-center text-sm">{t('metrics.empty')}</p>;

  return (
    <ol className="max-h-64 space-y-2 overflow-y-auto pr-2 text-sm [scrollbar-width:thin]">
      {ordered.map(({ key, label, count }) => (
        <li key={key} className="flex items-center gap-3">
          <span className="w-2/5 wrap-anywhere" title={label}>
            {label}
          </span>
          <div className="bg-muted h-2 flex-1 overflow-hidden rounded-full">
            <div
              className="bg-primary h-full min-w-px rounded-full"
              style={{ width: `${(count / peak) * 100}%` }}
            />
          </div>
          <span className="font-semibold tabular-nums">{formatNumber(count)}</span>
        </li>
      ))}
    </ol>
  );
}

function TopFeatures() {
  const query = useQuery(dashboardQueries.metricsFeatures());
  return (
    <DashboardQuery query={query}>
      {(features) => (
        <Ranking
          entries={features.map(({ featureKey, count }) => ({
            key: featureKey,
            label: featureKey,
            count,
          }))}
        />
      )}
    </DashboardQuery>
  );
}

function Breakdown({ by }: { by: 'reasons' | 'environments' }) {
  const { t } = useTranslation('dashboard');
  const query = useQuery(
    by === 'reasons' ? dashboardQueries.metricsReasons() : dashboardQueries.metricsEnvironments(),
  );
  return (
    <DashboardQuery query={query}>
      {(counts) => (
        <Ranking
          entries={Object.entries(counts).map(([key, count]) => ({
            key,
            count,
            label:
              by === 'reasons'
                ? t(`evaluationReasons.${key}`, { ns: 'common', defaultValue: key })
                : key,
          }))}
        />
      )}
    </DashboardQuery>
  );
}

function Distributions() {
  const { t } = useTranslation('dashboard');
  return (
    <Tabs.Root defaultValue="features" className="bg-card min-w-0 rounded-xl border p-4">
      <Tabs.List
        className="bg-muted mb-4 flex flex-wrap gap-1 rounded-lg p-1"
        aria-label={t('metrics.distribution')}
      >
        {['features', 'reasons', 'environments'].map((view) => (
          <Tabs.Trigger
            key={view}
            value={view}
            className="text-muted-foreground data-[state=active]:bg-card data-[state=active]:text-foreground hover:text-foreground min-h-8 flex-1 rounded-md px-2 text-sm font-medium data-[state=active]:shadow-xs"
          >
            {t(`metrics.${view}Title`)}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <Tabs.Content value="features">
        <TopFeatures />
      </Tabs.Content>
      <Tabs.Content value="reasons">
        <Breakdown by="reasons" />
      </Tabs.Content>
      <Tabs.Content value="environments">
        <Breakdown by="environments" />
      </Tabs.Content>
    </Tabs.Root>
  );
}

export function MetricsSection() {
  const { t } = useTranslation('dashboard');
  const client = useQueryClient();
  const queryKey = dashboardQueries.all();
  const refreshing = useIsFetching({ queryKey }) > 0;

  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{t('metrics.title')}</h2>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => client.invalidateQueries({ queryKey })}
          disabled={refreshing}
          aria-label={t('metrics.refresh')}
        >
          <RefreshCw
            aria-hidden="true"
            className={refreshing ? 'motion-safe:animate-spin' : undefined}
          />
          <span className="hidden sm:inline">{t('metrics.refresh')}</span>
        </Button>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <MetricsOverview />
        <Distributions />
      </div>
    </section>
  );
}
