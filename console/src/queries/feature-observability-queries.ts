import { queryOptions } from '@tanstack/react-query';

import type { FeatureObservabilityTraceParams } from '@/api/feature-observability';

import { ApiClientError } from '@/api/client';
import { featureObservabilityApi } from '@/api/feature-observability';

export function isFeatureMetricsUnavailable(error: unknown) {
  return (
    error instanceof ApiClientError &&
    error.status === 503 &&
    error.messageKey === 'error.metricsUnavailable'
  );
}

const retryMetrics = (failureCount: number, error: Error) =>
  failureCount < 1 && !isFeatureMetricsUnavailable(error);

export const featureObservabilityQueries = {
  all: (featureKey: string) => ['features', 'detail', featureKey, 'observability'] as const,
  overview: (featureKey: string) =>
    queryOptions({
      queryKey: [...featureObservabilityQueries.all(featureKey), 'overview'],
      queryFn: ({ signal }) => featureObservabilityApi.overview(featureKey, signal),
      enabled: !!featureKey,
      retry: retryMetrics,
    }),
  rule: (featureKey: string, ruleId: string) =>
    queryOptions({
      queryKey: [...featureObservabilityQueries.all(featureKey), 'rule', ruleId],
      queryFn: ({ signal }) => featureObservabilityApi.rule(featureKey, ruleId, signal),
      enabled: !!featureKey && !!ruleId,
      retry: retryMetrics,
    }),
  traces: (featureKey: string, params: FeatureObservabilityTraceParams = {}) =>
    queryOptions({
      queryKey: [...featureObservabilityQueries.all(featureKey), 'traces', params],
      queryFn: ({ signal }) => featureObservabilityApi.traces(featureKey, params, signal),
      enabled: !!featureKey,
    }),
};
