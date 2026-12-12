import { queryOptions } from '@tanstack/react-query';

import { securityPoliciesApi } from '@/api/security-policies';

export const securityPolicyQueries = {
  all: () => ['security-policy'] as const,
  detail: () =>
    queryOptions({
      queryKey: [...securityPolicyQueries.all(), 'detail'],
      queryFn: ({ signal }) => securityPoliciesApi.get(signal),
      staleTime: 30_000,
    }),
};
