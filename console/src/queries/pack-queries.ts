import { queryOptions } from '@tanstack/react-query';

import type { ListPacksParams } from '@/api/packs';

import { packsApi } from '@/api/packs';

export const packQueries = {
  all: () => ['packs'] as const,
  tiers: () =>
    queryOptions({
      queryKey: ['tiers'],
      queryFn: ({ signal }) => packsApi.tiers(signal),
      staleTime: Infinity,
    }),
  list: (params: ListPacksParams = {}) =>
    queryOptions({
      queryKey: [...packQueries.all(), 'list', params],
      queryFn: ({ signal }) => packsApi.list(params, signal),
    }),
  detail: (key: string) =>
    queryOptions({
      queryKey: [...packQueries.all(), 'detail', key],
      queryFn: ({ signal }) => packsApi.getByKey(key, signal),
      enabled: !!key,
    }),
  activations: (key: string, params: ListPacksParams) =>
    queryOptions({
      queryKey: [...packQueries.all(), 'activations', key, params],
      queryFn: ({ signal }) => packsApi.listActivations(key, params, signal),
      enabled: !!key,
    }),
};
