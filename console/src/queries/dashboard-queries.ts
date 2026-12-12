import { queryOptions } from '@tanstack/react-query';

import { dashboardApi } from '@/api/dashboard';

export const dashboardQueries = {
  all: () => ['dashboard'] as const,
  stats: () =>
    queryOptions({
      queryKey: [...dashboardQueries.all(), 'stats'],
      queryFn: ({ signal }) => dashboardApi.stats(signal),
      staleTime: 60_000,
    }),
  activity: () =>
    queryOptions({
      queryKey: [...dashboardQueries.all(), 'activity'],
      queryFn: ({ signal }) => dashboardApi.activity(signal),
      staleTime: 30_000,
    }),
  operations: () =>
    queryOptions({
      queryKey: [...dashboardQueries.all(), 'operations'],
      queryFn: ({ signal }) => dashboardApi.operations(signal),
      staleTime: 30_000,
      refetchInterval: 30_000,
    }),
  errorSummary: () =>
    queryOptions({
      queryKey: [...dashboardQueries.all(), 'error-summary'],
      queryFn: ({ signal }) => dashboardApi.errorSummary(signal),
      staleTime: 60_000,
    }),
  metricsOverview: (days?: number) =>
    queryOptions({
      queryKey: [...dashboardQueries.all(), 'metrics-overview', days ?? 7],
      queryFn: ({ signal }) => dashboardApi.metricsOverview(days, signal),
      staleTime: 60_000,
    }),
  metricsFeatures: (limit?: number) =>
    queryOptions({
      queryKey: [...dashboardQueries.all(), 'metrics-features', limit ?? 10],
      queryFn: ({ signal }) => dashboardApi.metricsFeatures(limit, signal),
      staleTime: 60_000,
    }),
  metricsReasons: () =>
    queryOptions({
      queryKey: [...dashboardQueries.all(), 'metrics-reasons'],
      queryFn: ({ signal }) => dashboardApi.metricsReasons(signal),
      staleTime: 60_000,
    }),
  metricsEnvironments: () =>
    queryOptions({
      queryKey: [...dashboardQueries.all(), 'metrics-environments'],
      queryFn: ({ signal }) => dashboardApi.metricsEnvironments(signal),
      staleTime: 60_000,
    }),
};
