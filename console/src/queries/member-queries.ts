import { queryOptions } from '@tanstack/react-query';

import { membersApi } from '@/api/members';

export const memberQueries = {
  all: () => ['members'] as const,
  list: () =>
    queryOptions({
      queryKey: [...memberQueries.all(), 'list'],
      queryFn: ({ signal }) => membersApi.list(signal),
    }),
  me: (workspaceKey: string) =>
    queryOptions({
      queryKey: [...memberQueries.all(), 'me', workspaceKey],
      queryFn: ({ signal }) => membersApi.me(signal),
      staleTime: 5 * 60_000,
    }),
};
