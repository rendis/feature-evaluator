import { within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { FeatureObservabilityView } from './feature-observability-view';

import type { Feature } from '@/api/types';

import { ApiClientError, api } from '@/api/client';
import { featureObservabilityApi } from '@/api/feature-observability';
import { render, screen, waitFor } from '@/test/test-utils';

const feature: Feature = {
  id: 'demo',
  key: 'demo',
  name: 'Demo',
  description: '',
  enabled: true,
  valueType: 'boolean',
  defaultValue: false,
  metadata: {},
  tags: [],
  inputContract: { headers: [] },
  createdAt: '',
  updatedAt: '',
  createdBy: '',
  updatedBy: '',
};

function observeRequests({
  errorFor,
  withTraces = false,
  matched = true,
  count = 4,
}: {
  errorFor?: (url: string) => Error | undefined;
  withTraces?: boolean;
  matched?: boolean;
  count?: number;
} = {}) {
  const rule = {
    ruleId: 'rule-a',
    priority: 1,
    count: 4,
    matchedCount: 3,
    totalDurationMs: 12,
    expressionDurationMs: 8,
    compileCacheHitCount: 2,
    externalCalls: [],
  };
  const empty = { data: [], pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 } };
  return vi.spyOn(api, 'get').mockImplementation(async (url) => {
    const error = errorFor?.(url);
    if (error) throw error;
    if (url.endsWith('/overview')) {
      return {
        featureKey: feature.key,
        count,
        usedRedisCount: count ? 2 : 0,
        errorCount: count ? 1 : 0,
        totalDurationMs: count ? 20 : 0,
        components: [],
      };
    }
    if (url.endsWith('/rules')) return { data: count ? [rule] : [] };
    if (url.endsWith('/rules/rule-a')) return rule;
    if (url.includes('/traces?')) {
      if (!withTraces) return empty;
      return {
        data: [
          {
            featureKey: feature.key,
            requestId: url.includes('ruleId=rule-a') ? 'stored-rule-trace' : 'stored-feature-trace',
            usedRedis: false,
            totalDurationMs: 0,
            createdAt: '2026-04-20T18:00:00Z',
            components: [],
            resultReason: matched ? 'matched_rule' : 'default_value',
            rules: [{ ruleId: 'rule-a', matched }],
          },
        ],
        pagination: { page: 1, pageSize: 10, total: 1, totalPages: 1 },
      };
    }
    throw new Error('Unexpected endpoint: ' + url);
  });
}

function renderObservability() {
  const get = observeRequests();
  render(<FeatureObservabilityView feature={feature} featureKey={feature.key} />, {
    providerProps: { namespaces: ['features', 'common'], useRealTranslations: true },
  });
  return get;
}

afterEach(() => vi.restoreAllMocks());

const unavailable = new ApiClientError(503, {
  code: 'UNAVAILABLE',
  messageKey: 'error.metricsUnavailable',
  message: 'Metrics backend diagnostic',
  requestId: 'request-1',
});

it('keeps rule counts when the overview is requested without the table', async () => {
  const get = observeRequests();
  await expect(featureObservabilityApi.overview(feature.key)).resolves.toMatchObject({
    rules: [{ ruleId: 'rule-a', matchedCount: 3, totalCount: 4 }],
    errorCount: 1,
    totalEvaluations: 4,
  });
  expect(get).toHaveBeenCalledTimes(2);
});

it('shares one rules request and returns focus to the rule after Escape', async () => {
  const user = userEvent.setup();
  const get = renderObservability();
  const rule = await screen.findByRole('button', { name: /rule-a/ });
  expect(get.mock.calls.filter(([path]) => path.endsWith('/rules'))).toHaveLength(1);
  expect(screen.getByText('Errores')).toBeVisible();
  expect(screen.getByText('5 ms')).toBeVisible();
  expect(screen.getByText('3 ms')).toBeVisible();
  expect(screen.queryByText(/p95/i)).not.toBeInTheDocument();
  rule.focus();
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('dialog', { name: 'rule-a' })).toBeInTheDocument();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(rule).toHaveFocus());
});

it('never attributes the default value to the first evaluated rule', async () => {
  observeRequests({ withTraces: true, matched: false });
  render(<FeatureObservabilityView feature={feature} featureKey={feature.key} />, {
    providerProps: { namespaces: ['features', 'common'], useRealTranslations: true },
  });
  const row = within(await screen.findByRole('row', { name: /stored-feature-trace/ }));
  expect(row.getByText('Valor por defecto')).toBeVisible();
  expect(row.getByText('< 1 ms')).toBeVisible();
  expect(row.queryByRole('button')).not.toBeInTheDocument();
});

it('distinguishes zero counts from missing latency and usage samples', async () => {
  observeRequests({ count: 0 });
  render(<FeatureObservabilityView feature={feature} featureKey={feature.key} />, {
    providerProps: { namespaces: ['features', 'common'], useRealTranslations: true },
  });
  expect(await screen.findByText('Errores')).toBeVisible();
  expect(screen.getAllByText('0')).toHaveLength(2);
  const missing = screen.getAllByLabelText('No disponible');
  expect(missing).toHaveLength(2);
  for (const value of missing) expect(value).toHaveTextContent('—');
  expect(screen.queryByText(/p95|0 ms/i)).not.toBeInTheDocument();
});

it('keeps focus on the trace search while changing the query', async () => {
  const user = userEvent.setup();
  const get = renderObservability();
  const search = await screen.findByRole('textbox', { name: 'Buscar' });
  expect(screen.getByRole('combobox', { name: 'Regla' })).toBeInTheDocument();
  await user.type(search, 'req-42');
  await waitFor(() =>
    expect(get.mock.calls.some(([path]) => path.includes('search=req-42'))).toBe(true),
  );
  await screen.findByText('Aún no hay trazas');
  expect(search).toHaveFocus();
});

it('keeps stored traces and configured rule filters visible and retries only the aggregates', async () => {
  const user = userEvent.setup();
  let recovered = false;
  const get = observeRequests({
    withTraces: true,
    errorFor: (path) =>
      !recovered && (path.endsWith('/overview') || path.endsWith('/rules'))
        ? unavailable
        : undefined,
  });
  const configuredRule = {
    id: 'rule-a',
    name: 'Persisted rule',
    priority: 1,
    enabled: true,
    expression: 'true',
    value: true,
    sourceBindings: { segments: [] },
    externalApiBindings: [],
    metadata: {},
    createdAt: '',
    updatedAt: '',
  };
  render(
    <FeatureObservabilityView
      feature={{ ...feature, rules: [configuredRule] }}
      featureKey={feature.key}
    />,
    {
      providerProps: { namespaces: ['features', 'common'], useRealTranslations: true },
    },
  );

  expect(await screen.findByRole('alert')).toHaveTextContent('Las métricas no están disponibles');
  expect(await screen.findByText('stored-feature-trace')).toBeVisible();
  expect(
    screen.getByRole('button', { name: 'Persisted rule · Solicitud stored-feature-trace' }),
  ).toBeVisible();
  expect(screen.queryByText('Errores')).not.toBeInTheDocument();
  expect(screen.queryByText('Metrics backend diagnostic')).not.toBeInTheDocument();
  await user.click(screen.getByRole('combobox', { name: 'Regla' }));
  expect(screen.getByRole('option', { name: '1. Persisted rule' })).toBeVisible();
  await user.keyboard('{Escape}');
  expect(get.mock.calls.filter(([path]) => path.endsWith('/rules'))).toHaveLength(1);
  expect(get.mock.calls.filter(([path]) => path.endsWith('/overview'))).toHaveLength(1);

  recovered = true;
  await user.click(screen.getByRole('button', { name: 'Reintentar métricas' }));
  expect(await screen.findByText('Errores')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByText('stored-feature-trace')).toBeVisible();
  expect(get.mock.calls.filter(([path]) => path.endsWith('/rules'))).toHaveLength(2);
  expect(get.mock.calls.filter(([path]) => path.endsWith('/overview'))).toHaveLength(2);
  expect(get.mock.calls.filter(([path]) => path.includes('/traces?'))).toHaveLength(1);
});

it('keeps recent rule traces visible while retrying only the unavailable rule metrics', async () => {
  const user = userEvent.setup();
  let recovered = false;
  const get = observeRequests({
    withTraces: true,
    errorFor: (path) => (!recovered && path.endsWith('/rules/rule-a') ? unavailable : undefined),
  });
  render(<FeatureObservabilityView feature={feature} featureKey={feature.key} />, {
    providerProps: { locale: 'en', namespaces: ['features', 'common'], useRealTranslations: true },
  });
  await user.click(await screen.findByRole('button', { name: 'rule-a' }));
  const drawer = within(await screen.findByRole('dialog'));
  expect(await drawer.findByRole('alert')).toHaveTextContent(
    'Metrics are temporarily unavailable.',
  );
  expect(await drawer.findByText('stored-rule-trace')).toBeVisible();
  expect(get.mock.calls.filter(([path]) => path.endsWith('/rules/rule-a'))).toHaveLength(1);

  recovered = true;
  await user.click(drawer.getByRole('button', { name: 'Retry metrics' }));
  expect(await drawer.findByText('External calls')).toBeVisible();
  expect(drawer.queryByRole('alert')).not.toBeInTheDocument();
  expect(drawer.getByText('stored-rule-trace')).toBeVisible();
  expect(get.mock.calls.filter(([path]) => path.endsWith('/rules/rule-a'))).toHaveLength(2);
  expect(get.mock.calls.filter(([path]) => path.includes('ruleId=rule-a'))).toHaveLength(1);
});
