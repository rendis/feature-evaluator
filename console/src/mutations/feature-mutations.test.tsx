import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';

import { useDeleteFeature, useToggleFeature, useUpdateFeature } from './feature-mutations';

import type {
  Feature,
  FeatureSummary,
  PaginatedResponse,
  ToggleFeatureResponse,
} from '@/api/types';
import type { QueryKey } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import { featuresApi } from '@/api/features';
import { experimentQueries } from '@/queries/experiment-queries';
import { expressionQueries } from '@/queries/expression-queries';
import { featureObservabilityQueries } from '@/queries/feature-observability-queries';
import { featureQueries } from '@/queries/feature-queries';
import { packQueries } from '@/queries/pack-queries';
import { scheduleQueries } from '@/queries/schedule-queries';

vi.mock('@/api/features', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/features')>();
  return {
    ...actual,
    featuresApi: {
      ...actual.featuresApi,
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      toggle: vi.fn(),
    },
  };
});

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

it('discards deleted feature data before its key can be reused', async () => {
  const queryClient = new QueryClient();
  const removedKeys: QueryKey[] = [
    featureQueries.detail('checkout').queryKey,
    featureObservabilityQueries.overview('checkout').queryKey,
    featureObservabilityQueries.traces('checkout').queryKey,
    scheduleQueries.list('checkout').queryKey,
    expressionQueries.featureSchema('checkout').queryKey,
    experimentQueries.list().queryKey,
    experimentQueries.detail('ab-1').queryKey,
    experimentQueries.results('ab-1').queryKey,
    packQueries.list().queryKey,
    packQueries.detail('starter').queryKey,
  ];
  const retainedKeys: QueryKey[] = [
    featureQueries.detail('signup').queryKey,
    featureObservabilityQueries.overview('signup').queryKey,
    scheduleQueries.list('signup').queryKey,
    packQueries.activations('starter', {}).queryKey,
  ];
  for (const key of [...removedKeys, ...retainedKeys]) {
    queryClient.setQueryData(key, 'cached');
  }
  vi.mocked(featuresApi.remove).mockResolvedValue(undefined);
  const { result } = renderHook(() => useDeleteFeature(), {
    wrapper: createWrapper(queryClient),
  });

  await act(async () => {
    await result.current.mutateAsync('checkout');
  });

  expect(featuresApi.remove).toHaveBeenCalledWith('checkout');
  for (const key of removedKeys) {
    expect(queryClient.getQueryState(key)).toBeUndefined();
  }
  for (const key of retainedKeys) {
    expect(queryClient.getQueryData(key)).toBe('cached');
  }
});

it('refreshes the catalog name and the expression schema after a feature edit', async () => {
  const queryClient = new QueryClient();
  const feature = {
    id: 'feature-1',
    key: 'checkout',
    name: 'New checkout name',
    description: '',
    valueType: 'boolean',
    enabled: true,
    defaultValue: false,
    metadata: {},
    tags: [],
    inputContract: { headers: [] },
    createdAt: '',
    updatedAt: '',
    createdBy: '',
    updatedBy: '',
  } satisfies Feature;
  const schemaKey: QueryKey = expressionQueries.featureSchema(feature.key).queryKey;
  queryClient.setQueryData(schemaKey, 'old schema');
  queryClient.setQueryData(featureQueries.catalog().queryKey, [
    { ...feature, name: 'Old checkout name', packCount: 1, ruleCount: 0 },
  ]);
  vi.mocked(featuresApi.update).mockResolvedValue(feature);
  const { result } = renderHook(() => useUpdateFeature(), {
    wrapper: createWrapper(queryClient),
  });

  await act(async () => {
    await result.current.mutateAsync({ key: feature.key, data: { name: feature.name } });
  });

  expect(queryClient.getQueryData(featureQueries.detail(feature.key).queryKey)).toEqual(feature);
  expect(queryClient.getQueryData(featureQueries.catalog().queryKey)?.[0]?.name).toBe(feature.name);
  expect(queryClient.getQueryState(schemaKey)?.isInvalidated).toBe(true);
});

describe('useToggleFeature', () => {
  it('patches detail and summary list caches optimistically without global invalidation', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const summaryParams = { page: 1, pageSize: 20 };
    const summaryFeature: FeatureSummary = {
      id: 'feat-1',
      key: 'checkout_v2',
      name: 'Checkout V2',
      description: 'new checkout',
      enabled: true,
      valueType: 'boolean',
      tags: [],
      packCount: 1,
      ruleCount: 2,
      createdAt: '2026-03-08T12:00:00Z',
      updatedAt: '2026-03-08T12:00:00Z',
      createdBy: 'tester',
      updatedBy: 'tester',
    };
    const detailFeature: Feature = {
      ...summaryFeature,
      defaultValue: false,
      metadata: {},
      inputContract: { headers: [] },
      packs: [{ key: 'starter', name: 'Starter' }],
      rules: [],
    };

    queryClient.setQueryData(featureQueries.summaryList(summaryParams).queryKey, {
      data: [summaryFeature],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
    });
    queryClient.setQueryData(featureQueries.catalog().queryKey, [summaryFeature]);
    queryClient.setQueryData(featureQueries.detail(detailFeature.key).queryKey, detailFeature);

    let resolveToggle: ((value: ToggleFeatureResponse) => void) | undefined;
    vi.mocked(featuresApi.toggle).mockImplementation(
      () =>
        new Promise<ToggleFeatureResponse>((resolve) => {
          resolveToggle = resolve;
        }),
    );

    const { result } = renderHook(() => useToggleFeature(), {
      wrapper: createWrapper(queryClient),
    });

    let mutationPromise: Promise<unknown> | undefined;
    act(() => {
      mutationPromise = result.current.mutateAsync({ key: detailFeature.key, enabled: false });
    });

    await waitFor(() => {
      expect(
        queryClient.getQueryData<Feature>(featureQueries.detail(detailFeature.key).queryKey)
          ?.enabled,
      ).toBe(false);
    });
    expect(
      queryClient.getQueryData<PaginatedResponse<FeatureSummary>>(
        featureQueries.summaryList(summaryParams).queryKey,
      )?.data[0]?.enabled,
    ).toBe(false);
    expect(queryClient.getQueryData(featureQueries.catalog().queryKey)?.[0]?.enabled).toBe(false);

    act(() => {
      resolveToggle?.({ message: 'feature toggled', enabled: false });
    });
    if (!mutationPromise) {
      throw new Error('mutation promise was not created');
    }
    await mutationPromise;

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: featureQueries.lists() });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: featureQueries.detail(detailFeature.key).queryKey,
      exact: true,
    });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: featureQueries.all() });
  });
});
