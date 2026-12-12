import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  Database,
  Gauge,
  RefreshCw,
  ServerCog,
  ShieldAlert,
  Timer,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { DashboardOperations } from '@/api/dashboard';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useLocaleFormatters } from '@/hooks/use-locale-formatters';
import { getVisibleErrorMessage } from '@/lib/display-error';
import { dashboardQueries } from '@/queries/dashboard-queries';

type Status = DashboardOperations['overallStatus'];

const STATUS_VARIANT: Record<Status, 'success' | 'warning' | 'destructive'> = {
  healthy: 'success',
  degraded: 'warning',
  unhealthy: 'destructive',
};

function OperationsMetric({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon;
  label: string;
  value: string | null;
}) {
  const { t } = useTranslation('dashboard');
  return (
    <div className="flex min-w-0 flex-col justify-between px-4 py-3">
      <dt className="text-muted-foreground flex items-start gap-1.5 text-xs font-medium">
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        <span>{label}</span>
      </dt>
      <dd className="mt-1 text-base font-semibold tabular-nums wrap-anywhere">
        {value ?? (
          <>
            <span aria-hidden="true">—</span>
            <span className="sr-only">{t('operations.noSamples')}</span>
          </>
        )}
      </dd>
    </div>
  );
}

function DependencyCard({
  icon: Icon,
  title,
  status,
  latencyMs,
  detail,
}: {
  icon: LucideIcon;
  title: string;
  status: Status;
  latencyMs: number | null;
  detail?: string;
}) {
  const { formatMilliseconds } = useLocaleFormatters();
  const { t } = useTranslation('dashboard');

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
        <Icon aria-hidden="true" className="text-muted-foreground size-4" />
        <span>{title}</span>
        <span className="text-muted-foreground text-xs">
          <span className="sr-only">{t('operations.latency')} </span>
          {latencyMs === null ? t('operations.unavailable') : formatMilliseconds(latencyMs)}
        </span>
        <Badge variant={STATUS_VARIANT[status]}>{t(`operations.status.${status}`)}</Badge>
      </div>
      {detail ? <p className="text-muted-foreground mt-1 text-xs">{detail}</p> : null}
    </div>
  );
}

function PanelSkeleton() {
  return <Skeleton className="h-48 w-full rounded-xl" data-testid="system-operations-panel" />;
}

function RefreshButton({
  disabled,
  spinning,
  onRefresh,
}: {
  disabled?: boolean;
  spinning?: boolean;
  onRefresh: () => Promise<void>;
}) {
  const { t } = useTranslation('dashboard');

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={onRefresh}
      disabled={disabled}
      aria-label={t('operations.refresh')}
    >
      <RefreshCw className={`h-4 w-4 ${spinning ? 'animate-spin' : ''}`} />
    </Button>
  );
}

function buildMetrics(
  t: ReturnType<typeof useTranslation>['t'],
  data: DashboardOperations,
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string,
) {
  return [
    {
      label: t('operations.metrics.evaluationsToday'),
      value: formatNumber(data.metrics.evaluationsToday),
      icon: Activity,
    },
    {
      label: t('operations.metrics.errorsToday'),
      value: formatNumber(data.metrics.errorsToday),
      icon: AlertTriangle,
    },
    {
      label: t('operations.metrics.cacheHitRatio'),
      value:
        data.metrics.cacheAccesses > 0
          ? formatNumber(data.metrics.cacheHitRatio, {
              style: 'percent',
              maximumFractionDigits: 1,
            })
          : null,
      icon: Gauge,
    },
    {
      label: t('operations.metrics.rateLimitRejectsToday'),
      value: formatNumber(data.metrics.rateLimitRejectsToday),
      icon: ShieldAlert,
    },
    {
      label: t('operations.metrics.externalLatency'),
      value:
        data.metrics.externalLatencySamples > 0
          ? `p50 ${formatNumber(data.metrics.externalP50Ms)} / p95 ${formatNumber(data.metrics.externalP95Ms)} ms`
          : null,
      icon: Timer,
    },
    {
      label: t('operations.metrics.circuitBreakerEvents'),
      value: `${formatNumber(data.metrics.circuitBreakerOpenEvents)} / ${formatNumber(data.metrics.circuitBreakerCloseEvents)}`,
      icon: ServerCog,
    },
  ];
}

function OperationsErrorState({
  error,
  onRefresh,
}: {
  error: unknown;
  onRefresh: () => Promise<void>;
}) {
  const { t } = useTranslation('dashboard');

  return (
    <div className="rounded-lg border p-4" data-testid="system-operations-panel">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">{t('operations.title')}</h3>
          <p className="text-muted-foreground mt-1 text-sm">
            {getVisibleErrorMessage(error, t('operations.error'))}
          </p>
        </div>
        <RefreshButton onRefresh={onRefresh} />
      </div>
    </div>
  );
}

function OperationsContent({
  data,
  isFetching,
  onRefresh,
}: {
  data: DashboardOperations;
  isFetching: boolean;
  onRefresh: () => Promise<void>;
}) {
  const { t } = useTranslation('dashboard');
  const { formatNumber, formatTime } = useLocaleFormatters();

  const lastChecked = formatTime(data.checkedAt);
  const redisDetail =
    data.services.redis.circuitOpen && data.services.redis.openUntil
      ? t('operations.circuitOpenUntil', {
          time: formatTime(data.services.redis.openUntil),
        })
      : undefined;
  const metrics = buildMetrics(t, data, formatNumber);

  return (
    <section className="bg-card rounded-xl border" data-testid="system-operations-panel">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">{t('operations.title')}</h2>
          <Badge variant={STATUS_VARIANT[data.overallStatus]}>
            {t(`operations.status.${data.overallStatus}`)}
          </Badge>
          <span className="text-muted-foreground text-xs">{t('operations.globalLabel')}</span>
        </div>
        <div className="order-last flex w-full flex-wrap gap-x-5 gap-y-2 xl:order-none xl:w-auto">
          <DependencyCard
            icon={Database}
            title={t('operations.services.postgresql')}
            status={data.services.postgresql.status}
            latencyMs={data.services.postgresql.latencyMs}
          />
          <DependencyCard
            icon={ServerCog}
            title={t('operations.services.redis')}
            status={data.services.redis.status}
            latencyMs={data.services.redis.latencyMs}
            detail={redisDetail}
          />
        </div>
        <div className="flex items-center gap-1">
          <span className="text-muted-foreground text-xs">
            {t('operations.lastChecked', { time: lastChecked })}
          </span>
          <RefreshButton disabled={isFetching} spinning={isFetching} onRefresh={onRefresh} />
        </div>
      </div>

      <p className="text-muted-foreground px-4 pt-3 text-xs font-medium">
        {t('operations.globalScope')}
      </p>
      {data.services.redis.status === 'healthy' ? (
        <dl className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-[1fr_0.9fr_1fr_1fr_1.35fr_1.25fr]">
          {metrics.map((metric) => (
            <OperationsMetric key={metric.label} {...metric} />
          ))}
        </dl>
      ) : (
        <p className="px-4 py-3 text-sm" role="status">
          {t('operations.degradedMetrics')}
        </p>
      )}
    </section>
  );
}

export function SystemOperationsPanel() {
  const queryClient = useQueryClient();
  const operationsQuery = dashboardQueries.operations();
  const { data, error, isLoading, isFetching } = useQuery(operationsQuery);

  const handleRefresh = async () => {
    await queryClient.invalidateQueries({
      queryKey: operationsQuery.queryKey,
      exact: true,
    });
  };

  if (isLoading) {
    return <PanelSkeleton />;
  }

  if (!data) {
    return <OperationsErrorState error={error} onRefresh={handleRefresh} />;
  }

  return <OperationsContent data={data} isFetching={isFetching} onRefresh={handleRefresh} />;
}
