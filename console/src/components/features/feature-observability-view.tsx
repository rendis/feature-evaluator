import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, BarChart3, Clock3, Database, ShieldCheck, ToggleLeft } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  Feature,
  FeatureObservabilityCacheStatus,
  FeatureObservabilityOverview,
  FeatureObservabilityRuleMetric,
  FeatureObservabilityTrace,
} from '@/api/types';

import { EmptyState } from '@/components/shared/empty-state';
import { ApiErrorState } from '@/components/shared/error-state';
import { ListPagination } from '@/components/shared/list-pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useDebounce } from '@/hooks/use-debounce';
import { useLocaleFormatters } from '@/hooks/use-locale-formatters';
import {
  featureObservabilityQueries,
  isFeatureMetricsUnavailable,
} from '@/queries/feature-observability-queries';

interface FeatureObservabilityViewProps {
  feature: Feature;
  featureKey: string;
}

interface TraceFiltersState {
  search: string;
  ruleId: string;
  cacheStatus: FeatureObservabilityCacheStatus | 'all';
  usedRedis: 'all' | 'true' | 'false';
  page: number;
  pageSize: number;
}

type SelectRule = (ruleId: string, trigger: HTMLButtonElement) => void;

export function FeatureObservabilityView({ feature, featureKey }: FeatureObservabilityViewProps) {
  const [selectedRuleId, setSelectedRuleId] = useState<string | null>(null);

  const trigger = useRef<HTMLButtonElement | null>(null);
  const onSelectRule: SelectRule = (ruleId, button) => {
    trigger.current = button;
    setSelectedRuleId(ruleId);
  };
  const ruleNameById = useMemo(
    () => new Map((feature.rules ?? []).map((rule) => [rule.id, rule.name])),
    [feature.rules],
  );
  const metrics = useQuery(featureObservabilityQueries.overview(featureKey));
  const rules = useMemo(
    () =>
      (metrics.data?.rules ?? []).map((rule) => ({
        ...rule,
        ruleName: ruleNameById.get(rule.ruleId) ?? rule.ruleName,
      })),
    [metrics.data?.rules, ruleNameById],
  );
  const traces = useTracePage(featureKey, ruleNameById);
  if (metrics.error && !isFeatureMetricsUnavailable(metrics.error)) {
    return <ApiErrorState error={metrics.error} />;
  }

  return (
    <div className="min-w-0 space-y-8">
      <OverviewSection overview={metrics.error ? undefined : metrics.data} />
      {metrics.error ? (
        <MetricsUnavailable retrying={metrics.isFetching} onRetry={() => void metrics.refetch()} />
      ) : metrics.isLoading ? (
        <FeatureObservabilitySkeleton />
      ) : (
        <RuleMetrics rules={rules} onSelectRule={onSelectRule} />
      )}
      <TraceSection
        featureKey={featureKey}
        page={traces}
        configuredRules={feature.rules}
        rules={rules}
        onSelectRule={onSelectRule}
      />
      <RuleDetailDrawer
        featureKey={featureKey}
        ruleId={selectedRuleId}
        ruleNameById={ruleNameById}
        restoreFocus={() => trigger.current?.focus()}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedRuleId(null);
          }
        }}
      />
    </div>
  );
}

function MetricsUnavailable({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  const { t } = useTranslation('features');
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
      <p role="alert" className="text-sm">
        {t('errors.metricsUnavailable', { ns: 'common' })}
      </p>
      <Button type="button" variant="outline" onClick={onRetry} disabled={retrying}>
        {t('observability.retryMetrics')}
      </Button>
    </div>
  );
}

function OverviewSection({ overview }: { overview?: FeatureObservabilityOverview }) {
  const { t } = useTranslation('features');
  const { formatNumber, formatMilliseconds } = useLocaleFormatters();
  const count = overview?.totalEvaluations;
  const cards = overview && [
    { label: t('observability.summary.total'), value: formatNumber(overview.totalEvaluations) },
    { label: t('observability.summary.errors'), value: formatNumber(overview.errorCount) },
    {
      label: t('observability.summary.redis'),
      value: count
        ? formatNumber(overview.usedRedisCount / count, {
            style: 'percent',
            maximumFractionDigits: 1,
          })
        : undefined,
    },
    {
      label: t('observability.summary.average'),
      value: count ? formatMilliseconds(overview.averageDurationMs) : undefined,
    },
  ];
  return (
    <section className="space-y-4">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <BarChart3 className="text-primary size-5" aria-hidden="true" />
        {t('observability.title', { defaultValue: 'Observability' })}
      </h2>
      {cards && (
        <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {cards.map(({ label, value }) => (
            <div
              key={label}
              className="bg-card flex flex-col justify-between rounded-xl border p-4"
            >
              <dt className="text-muted-foreground text-sm font-medium">{label}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums wrap-anywhere sm:text-2xl">
                {value ?? <span aria-label={t('observability.unavailable')}>—</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function RuleMetrics({
  rules,
  onSelectRule,
}: {
  rules: FeatureObservabilityRuleMetric[];
  onSelectRule: SelectRule;
}) {
  const { t } = useTranslation('features');
  return (
    <section className="space-y-4">
      <div className="flex items-center gap-2">
        <ToggleLeft className="text-primary h-5 w-5" />
        <h3 className="text-lg font-semibold">
          {t('observability.rules.title', { defaultValue: 'Rules' })}
        </h3>
      </div>

      {rules.length === 0 ? (
        <EmptyState
          icon={<AlertTriangle className="h-10 w-10" />}
          title={t('observability.rules.empty.title', { defaultValue: 'No rules metrics yet' })}
          description={t('observability.rules.empty.description', {
            defaultValue:
              'Run evaluations to see latency, hit ratio and external call metrics here.',
          })}
        />
      ) : (
        <RulesTable rules={rules} onSelectRule={onSelectRule} />
      )}
    </section>
  );
}

function useTracePage(featureKey: string, ruleNameById: Map<string, string>) {
  const [filters, setFilters] = useState<TraceFiltersState>({
    search: '',
    ruleId: 'all',
    cacheStatus: 'all',
    usedRedis: 'all',
    page: 1,
    pageSize: 10,
  });

  const debouncedSearch = useDebounce(filters.search, 300);
  const tracesQuery = useQuery(
    featureObservabilityQueries.traces(featureKey, {
      page: filters.page,
      pageSize: filters.pageSize,
      search: debouncedSearch.trim() || undefined,
      ruleId: filters.ruleId === 'all' ? undefined : filters.ruleId,
      cacheStatus: filters.cacheStatus,
      usedRedis: filters.usedRedis === 'all' ? undefined : filters.usedRedis === 'true',
    }),
  );
  const traces = useMemo(() => {
    return (tracesQuery.data?.data ?? []).map((trace) => ({
      ...trace,
      ruleName: trace.ruleId ? ruleNameById.get(trace.ruleId) : undefined,
    }));
  }, [ruleNameById, tracesQuery.data?.data]);
  const pagination = tracesQuery.data?.pagination;
  const onFilterChange = (patch: Partial<TraceFiltersState>) => {
    setFilters((current) => ({
      ...current,
      ...patch,
      page: patch.page ?? 1,
    }));
  };

  return {
    filters,
    onFilterChange,
    traces,
    pagination,
    isLoading: tracesQuery.isLoading,
    error: tracesQuery.error,
  };
}

function TraceSection({
  featureKey,
  page,
  configuredRules,
  rules,
  onSelectRule,
}: {
  featureKey: string;
  page: ReturnType<typeof useTracePage>;
  configuredRules: Feature['rules'];
  rules: FeatureObservabilityRuleMetric[];
  onSelectRule: SelectRule;
}) {
  const { t } = useTranslation('features');
  const { filters, onFilterChange, traces, pagination } = page;
  const traceRuleOptions = useMemo(() => {
    const labels = new Map(
      rules.map((rule) => [rule.ruleId, `${rule.priority}. ${rule.ruleName}`]),
    );
    for (const rule of configuredRules ?? []) {
      labels.set(rule.id, `${rule.priority}. ${rule.name}`);
    }
    return Array.from(labels, ([value, label]) => ({ value, label }));
  }, [configuredRules, rules]);

  return (
    <section className="space-y-4">
      <div className="flex items-center gap-2">
        <Clock3 className="text-primary h-5 w-5" />
        <h3 className="text-lg font-semibold">
          {t('observability.traces.title', { defaultValue: 'Traces' })}
        </h3>
      </div>

      <TraceFilters
        featureKey={featureKey}
        filters={filters}
        traceRuleOptions={traceRuleOptions}
        onChange={onFilterChange}
      />

      {page.isLoading ? (
        <Skeleton className="h-72 rounded-2xl" />
      ) : page.error ? (
        <ApiErrorState error={page.error} />
      ) : traces.length === 0 ? (
        <EmptyState
          icon={<Database className="h-10 w-10" />}
          title={t('observability.traces.empty.title', { defaultValue: 'No traces yet' })}
          description={t('observability.traces.empty.description', {
            defaultValue: 'Filtered traces will appear here once evaluations are recorded.',
          })}
        />
      ) : (
        <>
          <TracesTable traces={traces} onSelectRule={onSelectRule} />
          {pagination ? (
            <ListPagination
              page={pagination.page}
              totalPages={pagination.totalPages}
              onPageChange={(page) => onFilterChange({ page })}
            />
          ) : null}
        </>
      )}
    </section>
  );
}

function RulesTable({
  rules,
  onSelectRule,
}: {
  rules: FeatureObservabilityRuleMetric[];
  onSelectRule: SelectRule;
}) {
  const { formatNumber, formatMilliseconds } = useLocaleFormatters();
  const { t } = useTranslation('features');

  return (
    <div className="overflow-x-auto rounded-2xl border bg-card shadow-sm">
      <table className="w-full text-left">
        <thead className="border-b bg-muted/50">
          <tr>
            <th className="px-4 py-3 text-xs font-medium">{t('observability.columns.rule')}</th>
            <th className="px-4 py-3 text-xs font-medium">{t('observability.columns.priority')}</th>
            <th className="px-4 py-3 text-xs font-medium">{t('observability.columns.matched')}</th>
            <th className="px-4 py-3 text-xs font-medium">{t('observability.columns.duration')}</th>
            <th className="px-4 py-3 text-xs font-medium">{t('observability.columns.cache')}</th>
            <th className="px-4 py-3 text-xs font-medium">
              {t('observability.columns.compileCache')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rules.map((rule) => (
            <tr
              key={rule.ruleId}
              className="relative border-b last:border-0 hover:bg-muted/30 focus-within:bg-muted/30"
            >
              <td className="px-4 py-3">
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={rule.ruleName}
                  onClick={(event) => onSelectRule(rule.ruleId, event.currentTarget)}
                  className="block min-w-32 cursor-pointer space-y-1 rounded-sm text-left wrap-anywhere after:absolute after:inset-0 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="block font-medium">{rule.ruleName}</span>
                  {rule.ruleName !== rule.ruleId && (
                    <span className="text-muted-foreground block font-mono text-xs">
                      {rule.ruleId}
                    </span>
                  )}
                </button>
              </td>
              <td className="px-4 py-3 text-sm">{rule.priority}</td>
              <td className="px-4 py-3 text-sm">
                {formatNumber(rule.matchedCount)} / {formatNumber(rule.totalCount)}
              </td>
              <td className="px-4 py-3 text-sm">{formatMilliseconds(rule.averageDurationMs)}</td>
              <td className="px-4 py-3 text-sm">
                <Badge variant={rule.cacheEnabled ? 'default' : 'outline'}>
                  {t(`observability.cache.${rule.cacheStatus}`, rule.cacheStatus)}
                </Badge>
              </td>
              <td className="px-4 py-3 text-sm">
                {t('observability.cacheCounts', {
                  hits: formatNumber(rule.expressionCompileCacheHitCount),
                  misses: formatNumber(rule.expressionCompileCacheMissCount),
                })}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RuleDetailDrawer({
  featureKey,
  ruleId,
  ruleNameById,
  onOpenChange,
  restoreFocus,
}: {
  featureKey: string;
  ruleId: string | null;
  ruleNameById: Map<string, string>;
  onOpenChange: (open: boolean) => void;
  restoreFocus: () => void;
}) {
  const { t } = useTranslation('features');
  const metrics = useQuery(featureObservabilityQueries.rule(featureKey, ruleId ?? ''));
  const traces = useQuery({
    ...featureObservabilityQueries.traces(featureKey, {
      ruleId: ruleId ?? undefined,
      page: 1,
      pageSize: 10,
      cacheStatus: 'all',
    }),
    enabled: !!ruleId,
  });
  const unavailable = isFeatureMetricsUnavailable(metrics.error);
  const ruleName = ruleId && (ruleNameById.get(ruleId) ?? metrics.data?.ruleName ?? ruleId);

  return (
    <Dialog open={ruleId != null} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[85dvh] max-w-4xl overflow-y-auto wrap-anywhere"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {ruleName ?? t('observability.ruleDrawer.title', { defaultValue: 'Rule details' })}
          </DialogTitle>
          <DialogDescription className="font-mono text-xs">{ruleId}</DialogDescription>
        </DialogHeader>

        {metrics.error && !unavailable ? (
          <ApiErrorState error={metrics.error} />
        ) : (
          <div className="space-y-6">
            {unavailable ? (
              <MetricsUnavailable
                retrying={metrics.isFetching}
                onRetry={() => void metrics.refetch()}
              />
            ) : metrics.data ? (
              <RuleAggregateCards rule={metrics.data} />
            ) : (
              <div className="py-10 text-center text-sm text-muted-foreground">
                {t('observability.ruleDrawer.loading', { defaultValue: 'Loading rule details…' })}
              </div>
            )}
            <RecentRuleTraces
              traces={traces.data?.data ?? []}
              error={traces.error}
              loading={traces.isLoading}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RuleAggregateCards({ rule }: { rule: FeatureObservabilityRuleMetric }) {
  const { t } = useTranslation('features');
  const { formatNumber, formatMilliseconds } = useLocaleFormatters();
  return (
    <>
      <div className="grid gap-3 md:grid-cols-3">
        <InfoCard label={t('observability.columns.priority')} value={rule.priority} />
        <InfoCard
          label={t('observability.columns.matched')}
          value={`${formatNumber(rule.matchedCount)} / ${formatNumber(rule.totalCount)}`}
        />
        <InfoCard
          label={t('observability.columns.expression')}
          value={formatMilliseconds(rule.expressionDurationMs)}
        />
      </div>
      <ExternalCalls rule={rule} />
    </>
  );
}

function RecentRuleTraces({
  traces,
  error,
  loading,
}: {
  traces: FeatureObservabilityTrace[];
  error: unknown;
  loading: boolean;
}) {
  const { t } = useTranslation('features');
  return (
    <div className="rounded-2xl border bg-muted/10 p-4">
      <h4 className="mb-3 font-semibold">
        {t('observability.ruleDrawer.traces', { defaultValue: 'Recent traces' })}
      </h4>
      {loading ? (
        <Skeleton className="h-24" />
      ) : error ? (
        <ApiErrorState error={error} />
      ) : traces.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t('observability.ruleDrawer.noTraces', {
            defaultValue: 'No traces recorded for this rule yet.',
          })}
        </p>
      ) : (
        <div className="space-y-2">
          {traces.map((trace) => (
            <TracePreview key={trace.id} trace={trace} />
          ))}
        </div>
      )}
    </div>
  );
}

function ExternalCalls({ rule }: { rule: FeatureObservabilityRuleMetric }) {
  const { formatNumber, formatMilliseconds } = useLocaleFormatters();
  const { t } = useTranslation('features');
  return (
    <div className="rounded-2xl border bg-muted/10 p-4">
      <div className="mb-3 flex items-center gap-2">
        <ShieldCheck className="text-primary h-4 w-4" />
        <h4 className="font-semibold">
          {t('observability.ruleDrawer.externalCalls', { defaultValue: 'External calls' })}
        </h4>
      </div>
      {rule.externalCalls.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t('observability.ruleDrawer.noExternalCalls', {
            defaultValue: 'This rule does not call external validators.',
          })}
        </p>
      ) : (
        <div className="space-y-3">
          {rule.externalCalls.map((call) => (
            <div key={call.apiKey} className="rounded-xl border bg-background p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={call.cacheEnabled ? 'default' : 'outline'}>{call.apiKey}</Badge>
                <span className="text-muted-foreground text-sm">
                  {t(`observability.cache.${call.cacheStatus}`, call.cacheStatus)}
                </span>
                <span className="text-muted-foreground text-sm">
                  {formatMilliseconds(call.durationMs)}
                </span>
              </div>
              <div className="text-muted-foreground mt-2 text-xs">
                {t('observability.calls', { total: formatNumber(call.totalCalls) })} ·{' '}
                {t('observability.cacheCounts', {
                  hits: formatNumber(call.hitCount),
                  misses: formatNumber(call.missCount),
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TracePreview({ trace }: { trace: FeatureObservabilityTrace }) {
  const { formatMilliseconds, formatDateTime } = useLocaleFormatters();
  const { t } = useTranslation('features');

  return (
    <div className="rounded-xl border bg-background p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={trace.matched ? 'default' : 'outline'}>
          {t(trace.matched ? 'observability.match' : 'observability.noMatch')}
        </Badge>
        <span className="text-muted-foreground text-sm font-mono">{trace.requestId}</span>
        <span className="text-muted-foreground text-sm">{formatDateTime(trace.createdAt)}</span>
        <span className="text-muted-foreground text-sm">
          {formatMilliseconds(trace.totalDurationMs)}
        </span>
        <span className="text-muted-foreground text-sm">
          {t(trace.usedRedis ? 'observability.withRedis' : 'observability.noRedis')}
        </span>
      </div>
      {trace.reason ? (
        <p className="text-muted-foreground mt-2 text-sm">
          {t(`evaluationReasons.${trace.reason}`, { ns: 'common', defaultValue: trace.reason })}
        </p>
      ) : null}
    </div>
  );
}

function TraceFilters({
  featureKey,
  filters,
  traceRuleOptions,
  onChange,
}: {
  featureKey: string;
  filters: TraceFiltersState;
  traceRuleOptions: { value: string; label: string }[];
  onChange: (patch: Partial<TraceFiltersState>) => void;
}) {
  const { t } = useTranslation('features');

  return (
    <div className="grid min-w-0 gap-3 rounded-2xl border bg-card p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-4">
      <div className="space-y-2">
        <Label htmlFor={`trace-search-${featureKey}`}>
          {t('actions.search', { ns: 'common' })}
        </Label>
        <Input
          id={`trace-search-${featureKey}`}
          value={filters.search}
          onChange={(event) => onChange({ search: event.target.value })}
          placeholder={t('observability.traces.filters.search', {
            defaultValue: 'Search request id…',
          })}
        />
      </div>
      <TraceSelect
        id={`trace-rule-${featureKey}`}
        label={t('observability.traces.filters.rule', { defaultValue: 'Rule' })}
        value={filters.ruleId}
        onChange={(ruleId) => onChange({ ruleId })}
        options={traceRuleOptions}
      />
      <TraceSelect
        id={`trace-cacheStatus-${featureKey}`}
        label={t('observability.traces.filters.cacheStatus', { defaultValue: 'Cache status' })}
        value={filters.cacheStatus}
        onChange={(value) => onChange({ cacheStatus: value as TraceFiltersState['cacheStatus'] })}
        options={CACHE_OPTIONS.map((value) => ({
          value,
          label: t(`observability.cache.${value}`, value),
        }))}
      />
      <TraceSelect
        id={`trace-redis-${featureKey}`}
        label={t('observability.traces.filters.redis', { defaultValue: 'Used Redis' })}
        value={filters.usedRedis}
        onChange={(value) => onChange({ usedRedis: value as TraceFiltersState['usedRedis'] })}
        options={[
          { value: 'true', label: t('observability.withRedis') },
          { value: 'false', label: t('observability.noRedis') },
        ]}
      />
    </div>
  );
}

const CACHE_OPTIONS = ['hit', 'miss', 'disabled', 'computed', 'not_applicable'];

function TraceSelect({
  id,
  label,
  value,
  onChange,
  options,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  const { t } = useTranslation('features');
  const all = t('observability.traces.filters.all', { defaultValue: 'All' });
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}>
          <SelectValue placeholder={all} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{all}</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function TracesTable({
  traces,
  onSelectRule,
}: {
  traces: FeatureObservabilityTrace[];
  onSelectRule: SelectRule;
}) {
  const { formatMilliseconds, formatDateTime } = useLocaleFormatters();
  const { t } = useTranslation('features');

  return (
    <div className="overflow-x-auto rounded-2xl border bg-card shadow-sm">
      <table className="w-full text-left">
        <thead className="border-b bg-muted/50">
          <tr>
            <th className="px-4 py-3 text-xs font-medium">{t('observability.columns.request')}</th>
            <th className="px-4 py-3 text-xs font-medium">{t('observability.columns.rule')}</th>
            <th className="px-4 py-3 text-xs font-medium">{t('observability.columns.duration')}</th>
            <th className="px-4 py-3 text-xs font-medium">{t('observability.columns.cache')}</th>
            <th className="px-4 py-3 text-xs font-medium">Redis</th>
            <th className="px-4 py-3 text-xs font-medium">{t('observability.columns.date')}</th>
          </tr>
        </thead>
        <tbody>
          {traces.map((trace) => (
            <tr key={trace.id} className="border-b last:border-0 hover:bg-muted/30">
              <td className="min-w-36 max-w-52 px-4 py-3 text-sm font-mono wrap-anywhere">
                {trace.requestId}
              </td>
              <td className="px-4 py-3 text-sm">
                {trace.ruleId ? (
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    aria-label={`${trace.ruleName ?? trace.ruleId} · ${t('observability.columns.request')} ${trace.requestId}`}
                    className="text-primary min-h-9 min-w-24 text-left wrap-anywhere hover:underline"
                    onClick={(event) =>
                      trace.ruleId && onSelectRule(trace.ruleId, event.currentTarget)
                    }
                  >
                    {trace.ruleName ?? trace.ruleId}
                  </button>
                ) : trace.reason ? (
                  t(`evaluationReasons.${trace.reason}`, {
                    ns: 'common',
                    defaultValue: trace.reason,
                  })
                ) : (
                  t('observability.noMatch')
                )}
              </td>
              <td className="px-4 py-3 text-sm">{formatMilliseconds(trace.totalDurationMs)}</td>
              <td className="px-4 py-3 text-sm">
                <Badge variant="outline">
                  {t(`observability.cache.${trace.cacheStatus}`, trace.cacheStatus)}
                </Badge>
              </td>
              <td className="px-4 py-3 text-sm">
                <Badge variant={trace.usedRedis ? 'default' : 'outline'}>
                  {t(trace.usedRedis ? 'observability.yes' : 'observability.no')}
                </Badge>
              </td>
              <td className="px-4 py-3 text-sm">{formatDateTime(trace.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InfoCard({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-xl border bg-background p-4">
      <p className="text-muted-foreground text-xs uppercase tracking-wide">{label}</p>
      <p className="mt-1 text-base font-semibold">{value}</p>
    </div>
  );
}

function FeatureObservabilitySkeleton() {
  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <Skeleton key={index} className="h-28 rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-72 rounded-2xl" />
    </div>
  );
}
