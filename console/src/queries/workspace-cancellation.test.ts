import { isCancelledError } from '@tanstack/react-query';

import { dashboardQueries } from './dashboard-queries';
import { featureObservabilityQueries } from './feature-observability-queries';
import { featureQueries } from './feature-queries';

import { queryClient } from '@/config/query-client';
import { useWorkspaceStore } from '@/stores/workspace-store';

it('aborts pending workspace requests when switching to another workspace', async () => {
  const { workspaceKey, setWorkspace } = useWorkspaceStore.getState();
  const signals: (AbortSignal | null | undefined)[] = [];
  vi.stubGlobal(
    'fetch',
    (_url: string, options?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = options?.signal;
        signals.push(signal);
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
  try {
    setWorkspace('first');
    const requests = Promise.allSettled([
      queryClient.fetchQuery(featureQueries.summaryList({ search: 'search' })),
      queryClient.fetchQuery(featureQueries.detail('chat')),
      queryClient.fetchQuery(dashboardQueries.stats()),
      queryClient.fetchQuery(featureObservabilityQueries.overview('chat')),
      queryClient.fetchQuery(featureObservabilityQueries.rule('chat', 'r1')),
      queryClient.fetchQuery(
        featureObservabilityQueries.traces('chat', { ruleId: 'r1', page: 1, pageSize: 10 }),
      ),
    ]);
    await vi.waitFor(() => expect(signals).toHaveLength(7));
    expect(signals.every((signal) => signal && !signal.aborted)).toBe(true);
    setWorkspace('second');
    const results = await requests;
    expect(results.every((r) => r.status === 'rejected' && isCancelledError(r.reason))).toBe(true);
    expect(signals).toHaveLength(7);
    expect(signals.every((signal) => signal?.aborted)).toBe(true);
    expect(queryClient.getQueryData(featureQueries.detail('chat').queryKey)).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
    queryClient.clear();
    setWorkspace(workspaceKey);
  }
});
