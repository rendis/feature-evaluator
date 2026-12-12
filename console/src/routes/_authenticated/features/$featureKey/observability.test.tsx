import { Route } from './observability';

import type { ReactNode } from 'react';

import { fireEvent, render, screen } from '@/test/test-utils';

const queryState = vi.hoisted(() => ({
  canAuditRead: true,
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="#">{children}</a>,
  useNavigate: () => vi.fn(),
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: () => ({ featureKey: 'feature-a' }),
  }),
}));

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({
    can: (permission: string) => permission === 'audit.read' && queryState.canAuditRead,
    role: 'owner',
  }),
}));

vi.mock('@/components/features/feature-detail-header', () => ({
  FeatureDetailHeader: ({ feature }: { feature: { name: string } }) => (
    <div>Header: {feature.name}</div>
  ),
}));

const rule = {
  ruleId: 'rule-a',
  ruleName: 'Rule A',
  priority: 1,
  matchedCount: 6,
  totalCount: 8,
  averageDurationMs: 20,
  cacheEnabled: true,
  cacheStatus: 'hit',
  expressionDurationMs: 12,
  expressionCompileCacheHitCount: 5,
  expressionCompileCacheMissCount: 1,
  externalCalls: [],
};
const trace = {
  id: 'trace-1',
  requestId: 'req-1',
  createdAt: '2026-03-26T12:00:00.000Z',
  totalDurationMs: 42,
  usedRedis: true,
  cacheStatus: 'hit',
  matched: true,
  ruleId: 'rule-a',
  ruleName: 'Rule A',
  reason: 'matched rule',
};
const detail = {
  ...rule,
  externalCalls: [
    {
      apiKey: 'validator',
      cacheEnabled: true,
      cacheStatus: 'hit',
      durationMs: 18,
      totalCalls: 3,
      hitCount: 2,
      missCount: 1,
      computedCount: 0,
      ttlSeconds: 120,
      passedCount: 3,
      failedCount: 0,
      httpStatus: 200,
    },
  ],

  traces: [trace],
  generatedAt: '2026-03-26T12:00:00.000Z',
};

function queryData(key: unknown[]) {
  if (key.includes('overview'))
    return {
      totalEvaluations: 12,
      errorCount: 2,
      usedRedisCount: 9,
      averageDurationMs: 35,
      rules: [rule],
    };
  if (key.includes('rule')) return detail;
  if (key.includes('traces'))
    return { data: [trace], pagination: { page: 1, pageSize: 10, total: 1, totalPages: 1 } };
  return undefined;
}

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,

    useQuery: vi.fn((options?: { queryKey?: unknown[] }) => ({
      data: queryData(options?.queryKey ?? []),
      isLoading: false,
      error: null,
    })),
    useSuspenseQuery: vi.fn((options?: { queryKey?: unknown[] }) => {
      const key = options?.queryKey ?? [];
      if (key.includes('detail') && !key.includes('observability')) {
        return {
          data: {
            id: 'feature-1',
            key: 'feature-a',
            name: 'Feature A',
            description: 'Demo feature',
            enabled: true,
            valueType: 'boolean',
            defaultValue: true,
            metadata: {},
            tags: [],
            inputContract: { headers: [] },
            createdAt: '',
            updatedAt: '',
            createdBy: '',
            updatedBy: '',
          },
        };
      }

      return { data: undefined };
    }),
  };
});

if (!Route.options.component) throw new Error('Expected a route component');
const FeatureObservabilityPage = Route.options.component;

describe('FeatureObservabilityPage', () => {
  afterEach(() => {
    queryState.canAuditRead = true;
  });

  it('renders summary, rules and trace tables and opens the rule drawer', async () => {
    render(<FeatureObservabilityPage />, {
      providerProps: {
        locale: 'en',
        useRealTranslations: true,
        namespaces: ['features', 'common', 'auth'],
      },
    });

    expect(screen.getByText('Observability')).toBeInTheDocument();
    expect(screen.getByText('Total evaluations')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeVisible();
    expect(screen.getByText('Errors')).toBeVisible();
    expect(screen.getByText('2')).toBeVisible();
    expect(screen.getByText('75%')).toBeVisible();
    expect(screen.getByText('35 ms')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Rule A' })).toBeInTheDocument();
    expect(screen.getByText('req-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Rule A' }));

    expect(await screen.findByText('External calls')).toBeInTheDocument();
    expect(screen.getByText('External calls')).toBeInTheDocument();
    expect(screen.getByText('Recent traces')).toBeInTheDocument();
  });

  it('blocks users without audit.read', () => {
    queryState.canAuditRead = false;

    render(<FeatureObservabilityPage />, {
      providerProps: { namespaces: ['features', 'common', 'auth'] },
    });

    expect(screen.getByText('Access denied')).toBeInTheDocument();
    expect(
      screen.getByText('You do not have permission to view feature observability.'),
    ).toBeInTheDocument();
  });
});
