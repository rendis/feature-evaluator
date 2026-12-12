import { queryOptions } from '@tanstack/react-query';

import { workspacesApi } from '@/api/workspaces';

export const workspaceQueries = {
  all: () => ['workspaces'] as const,
  access: () =>
    queryOptions({
      queryKey: [...workspaceQueries.all(), 'access'],
      queryFn: ({ signal }) => workspacesApi.access(signal),
      staleTime: 60_000,
    }),
  detail: (key: string) =>
    queryOptions({
      queryKey: [...workspaceQueries.all(), 'detail', key],
      queryFn: ({ signal }) => workspacesApi.get(key, signal),
      enabled: !!key,
    }),
};
