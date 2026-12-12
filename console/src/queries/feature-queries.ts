import { queryOptions } from '@tanstack/react-query';

import { loadCatalog } from './catalog';

import type { ListFeaturesParams } from '@/api/features';
import type { FeatureSummary } from '@/api/types';

import { featuresApi } from '@/api/features';

export const featureQueries = {
  all: () => ['features'] as const,
  lists: () => [...featureQueries.all(), 'list'] as const,
  details: () => [...featureQueries.all(), 'detail'] as const,
  catalog: () =>
    queryOptions({
      queryKey: [...featureQueries.lists(), 'catalog'],
      queryFn: ({ signal }) =>
        loadCatalog(
          (params, requestSignal) =>
            featuresApi.list<FeatureSummary>({ ...params, view: 'summary' }, requestSignal),
          signal,
        ),
    }),
  list: (params: ListFeaturesParams = {}) =>
    queryOptions({
      queryKey: [...featureQueries.lists(), params],
      queryFn: ({ signal }) => featuresApi.list(params, signal),
    }),
  summaryList: (params: Omit<ListFeaturesParams, 'view'> = {}) =>
    queryOptions({
      queryKey: [...featureQueries.lists(), { ...params, view: 'summary' as const }],
      queryFn: ({ signal }) =>
        featuresApi.list<FeatureSummary>({ ...params, view: 'summary' }, signal),
    }),
  detail: (key: string) =>
    queryOptions({
      queryKey: [...featureQueries.details(), key],
      queryFn: ({ signal }) => featuresApi.get(key, signal),
      enabled: !!key,
    }),
  environments: () =>
    queryOptions({
      queryKey: [...featureQueries.all(), 'environments'],
      queryFn: ({ signal }) => featuresApi.environments(signal),
      staleTime: 5 * 60 * 1000,
    }),
};
