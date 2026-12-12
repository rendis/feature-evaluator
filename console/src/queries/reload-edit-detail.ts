import type { FetchQueryOptions, QueryClient, QueryKey } from '@tanstack/react-query';

import { useWorkspaceStore } from '@/stores/workspace-store';

export async function reloadEditDetail<TData, TKey extends QueryKey>(
  queryClient: QueryClient,
  options: FetchQueryOptions<TData, Error, TData, TKey>,
) {
  const { workspaceGeneration } = useWorkspaceStore.getState();
  await queryClient.cancelQueries({ queryKey: options.queryKey, exact: true });

  if (workspaceGeneration !== useWorkspaceStore.getState().workspaceGeneration) {
    throw new DOMException('The active workspace changed.', 'AbortError');
  }

  const latest = await queryClient.fetchQuery({ ...options, staleTime: 0 });
  if (workspaceGeneration !== useWorkspaceStore.getState().workspaceGeneration) {
    throw new DOMException('The active workspace changed.', 'AbortError');
  }
  return latest;
}
