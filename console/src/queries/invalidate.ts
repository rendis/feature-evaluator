import type { QueryClient, QueryKey } from '@tanstack/react-query';

export function invalidateQueryKeys(client: QueryClient, ...keys: QueryKey[]) {
  return Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })));
}
