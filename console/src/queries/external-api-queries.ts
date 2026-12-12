import { queryOptions } from '@tanstack/react-query';

import { externalApisApi } from '@/api/external-apis';

export const externalApiQueries = {
  all: () => ['external-apis'] as const,
  expressionProfile: () =>
    queryOptions({
      queryKey: [...externalApiQueries.all(), 'expression-profile'],
      queryFn: ({ signal }) => externalApisApi.expressionProfile(signal),
      staleTime: 5 * 60 * 1000,
    }),
  list: () =>
    queryOptions({
      queryKey: [...externalApiQueries.all(), 'list'],
      queryFn: ({ signal }) => externalApisApi.list(signal),
    }),
  detail: (key: string) =>
    queryOptions({
      queryKey: [...externalApiQueries.all(), 'detail', key],
      queryFn: ({ signal }) => externalApisApi.get(key, signal),
      enabled: !!key,
    }),
};
