import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';

import { useCreateRule, useDeleteRule, useReorderRules, useToggleRule } from './rule-mutations';

import type { Feature, Rule } from '@/api/types';
import type { ReactNode } from 'react';

import { rulesApi } from '@/api/rules';
import { dashboardQueries } from '@/queries/dashboard-queries';
import { featureObservabilityQueries } from '@/queries/feature-observability-queries';
import { featureQueries } from '@/queries/feature-queries';

vi.mock('@/api/rules', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/rules')>();
  return {
    ...actual,
    rulesApi: {
      ...actual.rulesApi,
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      reorder: vi.fn(),
    },
  };
});

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function createRule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: 'rule-1',
    name: 'Rule A',
    priority: 1,
    enabled: true,
    expression: 'user.id == "u-1"',
    value: true,
    sourceBindings: { segments: [{ segmentKey: 'vip', lookupPath: 'user.id' }] },
    externalApiBindings: [
      {
        externalApiKey: 'identity-check',
        paramMappings: [{ paramName: 'userId', mode: 'input', inputPath: 'user.id' }],
        failMode: 'closed',
        cacheTTL: 60,
      },
    ],
    metadata: { source: 'test' },
    createdAt: '2026-03-26T00:00:00Z',
    updatedAt: '2026-03-26T00:00:00Z',
    ...overrides,
  };
}

function createFeature(featureKey: string, rules: Rule[]): Feature {
  return {
    id: 'feature-1',
    key: featureKey,
    name: 'Checkout V2',
    description: 'new checkout',
    enabled: true,
    valueType: 'boolean',
    defaultValue: false,
    metadata: {},
    tags: [],
    inputContract: { headers: [] },
    rules,
    createdAt: '2026-03-26T00:00:00Z',
    updatedAt: '2026-03-26T00:00:00Z',
    createdBy: 'tester',
    updatedBy: 'tester',
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

it('updates the rule optimistically and sends the full update payload', async () => {
  const featureKey = 'checkout_v2';
  const queryClient = createQueryClient();
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const rule = createRule();
  const detail = createFeature(featureKey, [rule]);

  queryClient.setQueryData(featureQueries.detail(featureKey).queryKey, detail);

  let resolveUpdate: ((value: Rule) => void) | undefined;
  vi.mocked(rulesApi.update).mockImplementation(
    () =>
      new Promise<Rule>((resolve) => {
        resolveUpdate = resolve;
      }),
  );

  const { result } = renderHook(() => useToggleRule(featureKey), {
    wrapper: createWrapper(queryClient),
  });

  let mutationPromise: Promise<unknown> | undefined;
  act(() => {
    mutationPromise = result.current.mutateAsync({ rule });
  });

  await waitFor(() => {
    expect(
      queryClient.getQueryData(featureQueries.detail(featureKey).queryKey)?.rules?.[0]?.enabled,
    ).toBe(false);
  });
  expect(queryClient.getQueryData(featureQueries.detail(featureKey).queryKey)?.rules).toEqual([
    { ...rule, enabled: false },
  ]);
  expect(rulesApi.update).toHaveBeenCalledWith(featureKey, rule.id, {
    expectedUpdatedAt: rule.updatedAt,
    name: rule.name,
    priority: rule.priority,
    enabled: false,
    expression: rule.expression,
    expressionMode: 'advanced',
    value: rule.value,
    sourceBindings: rule.sourceBindings,
    externalApiBindings: rule.externalApiBindings,
    metadata: rule.metadata,
    rolloutPercentage: null,
  });

  act(() => {
    resolveUpdate?.({ ...rule, enabled: false });
  });
  if (!mutationPromise) {
    throw new Error('mutation promise was not created');
  }
  await mutationPromise;

  expect(invalidateSpy).toHaveBeenCalledWith({
    queryKey: featureObservabilityQueries.all(featureKey),
  });
  expect(invalidateSpy).toHaveBeenCalledWith({
    queryKey: featureQueries.detail(featureKey).queryKey,
    exact: true,
  });
});

it('rolls back the optimistic cache when the toggle request fails', async () => {
  const featureKey = 'checkout_v2';
  const queryClient = createQueryClient();
  const rule = createRule();
  const detail = createFeature(featureKey, [rule]);

  queryClient.setQueryData(featureQueries.detail(featureKey).queryKey, detail);

  let rejectUpdate: ((reason?: unknown) => void) | undefined;
  vi.mocked(rulesApi.update).mockImplementation(
    () =>
      new Promise<Rule>((_resolve, reject) => {
        rejectUpdate = reject;
      }),
  );

  const { result } = renderHook(() => useToggleRule(featureKey), {
    wrapper: createWrapper(queryClient),
  });

  let mutationPromise: Promise<unknown> | undefined;
  act(() => {
    mutationPromise = result.current.mutateAsync({ rule });
  });

  await waitFor(() => {
    expect(
      queryClient.getQueryData(featureQueries.detail(featureKey).queryKey)?.rules?.[0]?.enabled,
    ).toBe(false);
  });

  act(() => {
    rejectUpdate?.(new Error('boom'));
  });

  await expect(mutationPromise).rejects.toThrow('boom');

  expect(
    queryClient.getQueryData(featureQueries.detail(featureKey).queryKey)?.rules?.[0]?.enabled,
  ).toBe(true);
  expect(queryClient.getQueryData(featureQueries.detail(featureKey).queryKey)).toEqual(detail);
});

it('refreshes feature counts and recent activity when rules are added or removed', async () => {
  const featureKey = 'checkout_v2';
  const client = createQueryClient();
  const rule = createRule();
  const summaryKey = featureQueries.summaryList().queryKey;
  const activityKey = dashboardQueries.activity().queryKey;
  const summaryPage = { data: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 } };
  vi.mocked(rulesApi.create).mockResolvedValue(rule);
  vi.mocked(rulesApi.remove).mockResolvedValue(undefined);
  const { result } = renderHook(
    () => ({
      create: useCreateRule(featureKey),
      remove: useDeleteRule(featureKey),
    }),
    { wrapper: createWrapper(client) },
  );

  for (const mutate of [
    () => result.current.create.mutateAsync(rule),
    () => result.current.remove.mutateAsync({ ruleId: rule.id, expectedUpdatedAt: rule.updatedAt }),
  ]) {
    client.setQueryData(summaryKey, summaryPage);
    client.setQueryData(activityKey, []);
    await act(async () => {
      await mutate();
    });
    expect(client.getQueryState(summaryKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(activityKey)?.isInvalidated).toBe(true);
  }
  expect(rulesApi.remove).toHaveBeenCalledWith(featureKey, rule.id, rule.updatedAt);
});

it('awaits the feature detail refetch before completing a reorder', async () => {
  const featureKey = 'checkout_v2';
  const client = createQueryClient();
  const initial = [createRule(), createRule({ id: 'rule-2', priority: 2 })];
  const [first, second] = initial;
  const reordered = [
    { ...second, priority: 1 },
    { ...first, priority: 2 },
  ];
  const detail = featureQueries.detail(featureKey);
  let resolveDetail: (feature: Feature) => void = () => undefined;
  const fetchDetail = vi.fn(
    () =>
      new Promise<Feature>((resolve) => {
        resolveDetail = resolve;
      }),
  );
  client.setQueryData(detail.queryKey, createFeature(featureKey, initial));
  const order = {
    ruleIds: reordered.map((rule) => rule.id),
    expectedUpdatedAt: '2026-03-26T00:00:00.123456Z',
  };
  const unsubscribe = new QueryObserver(client, {
    ...detail,
    queryFn: fetchDetail,
    staleTime: Infinity,
  }).subscribe(() => undefined);
  vi.mocked(rulesApi.reorder).mockResolvedValue(undefined);
  const { result } = renderHook(() => useReorderRules(featureKey), {
    wrapper: createWrapper(client),
  });

  try {
    let completed = false;
    let response: Promise<void> | undefined;
    act(() => {
      response = result.current.mutateAsync(order).then(() => {
        completed = true;
      });
    });
    await waitFor(() => expect(fetchDetail).toHaveBeenCalled());
    expect(completed).toBe(false);
    expect(client.getQueryData(detail.queryKey)?.rules).toEqual(reordered);
    expect(rulesApi.reorder).toHaveBeenCalledWith(featureKey, order);
    await act(async () => {
      resolveDetail(createFeature(featureKey, reordered));
      await response;
    });
    expect(completed).toBe(true);
    expect(client.getQueryData(detail.queryKey)?.rules).toEqual(reordered);
  } finally {
    unsubscribe();
  }
});

it('restores the rule order after an edit conflict', async () => {
  const featureKey = 'checkout_v2';
  const client = createQueryClient();
  const initial = createFeature(featureKey, [
    createRule(),
    createRule({ id: 'rule-2', priority: 2 }),
  ]);
  const key = featureQueries.detail(featureKey).queryKey;
  client.setQueryData(key, initial);
  vi.mocked(rulesApi.reorder).mockRejectedValue(new Error('changed'));
  const { result } = renderHook(() => useReorderRules(featureKey), {
    wrapper: createWrapper(client),
  });
  await act(async () => {
    await expect(
      result.current.mutateAsync({
        ruleIds: ['rule-2', 'rule-1'],
        expectedUpdatedAt: initial.updatedAt,
      }),
    ).rejects.toThrow('changed');
  });
  expect(client.getQueryData(key)).toEqual(initial);
  expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});
