import { queryOptions } from '@tanstack/react-query';

import { expressionApi } from '@/api/expression';

export const expressionQueries = {
  all: () => ['feature-expression-schema'] as const,
  featureSchema: (featureKey: string) =>
    queryOptions({
      queryKey: [...expressionQueries.all(), featureKey],
      queryFn: ({ signal }) => expressionApi.featureSchema(featureKey, signal),
      enabled: !!featureKey,
      staleTime: 10 * 60_000,
    }),
};
