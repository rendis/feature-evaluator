import { queryOptions } from '@tanstack/react-query';

import { experimentsApi } from '@/api/experiments';

export const experimentQueries = {
  all: () => ['experiments'] as const,
  list: () =>
    queryOptions({
      queryKey: [...experimentQueries.all(), 'list'],
      queryFn: ({ signal }) => experimentsApi.list(signal),
    }),
  detail: (id: string) =>
    queryOptions({
      queryKey: [...experimentQueries.all(), 'detail', id],
      queryFn: ({ signal }) => experimentsApi.get(id, signal),
      enabled: !!id,
    }),
  results: (id: string) =>
    queryOptions({
      queryKey: [...experimentQueries.all(), 'results', id],
      queryFn: ({ signal }) => experimentsApi.results(id, signal),
      enabled: !!id,
      refetchInterval: 30_000,
    }),
};
