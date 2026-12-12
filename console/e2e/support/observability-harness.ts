import { paginated } from './app';
import { feature, featureEndpoint, rule } from './cache-config-harness';
import { recordJsonRequests } from './network';

import type { Page } from '@playwright/test';

const computedRule = { ...rule, id: 'rule-computed', name: 'Computed rule', priority: 2 };
const hitMetric = {
  ruleId: rule.id,
  priority: 1,
  count: 10,
  matchedCount: 8,
  totalDurationMs: 31,
  expressionDurationMs: 12,
  compileCacheHitCount: 9,
  externalCalls: [
    {
      apiKey: 'payment-validator',
      count: 5,
      totalDurationMs: 62,
      hitCount: 4,
      missCount: 1,
      disabledCount: 0,
      computedCount: 0,
    },
  ],
};
const computedMetric = {
  ruleId: computedRule.id,
  priority: 2,
  count: 10,
  matchedCount: 0,
  totalDurationMs: 97,
  expressionDurationMs: 20,
  compileCacheHitCount: 0,
  externalCalls: [
    {
      apiKey: 'fraud-validator',
      count: 1,
      totalDurationMs: 19,
      hitCount: 0,
      missCount: 0,
      disabledCount: 0,
      computedCount: 1,
    },
  ],
};

function trace(hit: boolean) {
  const metric = hit ? hitMetric : computedMetric;
  const cacheStatus = hit ? 'hit' : 'computed';
  return {
    id: hit ? 'trace-hit' : 'trace-computed',
    featureKey: feature.key,
    requestId: hit ? 'req-redis-hit' : 'req-computed',
    cacheStatus,
    usedRedis: hit,
    resultReason: hit ? 'matched_rule' : 'default_value',
    totalDurationMs: hit ? 18 : 43,
    createdAt: '2026-03-26T01:00:00Z',
    components: [
      {
        name: 'feature',
        cacheBackend: hit ? 'redis' : 'none',
        cacheEnabled: hit,
        cacheStatus,
        durationMs: hit ? 1 : 2,
      },
    ],
    rules: [
      {
        ruleId: metric.ruleId,
        priority: metric.priority,
        matched: hit,
        durationMs: hit ? 3 : 10,
        expressionDurationMs: 1,
        compileCacheHit: hit,
        externalCalls: [
          {
            apiKey: metric.externalCalls[0].apiKey,
            cacheStatus,
            durationMs: hit ? 12 : 19,
            passed: hit,
            httpStatus: hit ? 200 : 204,
          },
        ],
      },
    ],
  };
}

function traceResponse(url: string) {
  const query = new URL(url).searchParams;
  const records = [trace(true), trace(false)].filter(
    (item) =>
      (!query.has('search') || item.requestId.includes(query.get('search') ?? '')) &&
      (!query.has('cacheStatus') || item.cacheStatus === query.get('cacheStatus')) &&
      (!query.has('usedRedis') || String(item.usedRedis) === query.get('usedRedis')) &&
      (!query.has('ruleId') || item.rules[0].ruleId === query.get('ruleId')),
  );
  return { body: paginated(records) };
}

export async function mockObservability(
  page: Page,
  summary = { count: 128, usedRedisCount: 96, errorCount: 4, totalDurationMs: 1818 },
) {
  const base = featureEndpoint + '/observability';
  await recordJsonRequests(page, featureEndpoint, {
    body: { ...feature, rules: [rule, computedRule] },
  });
  const overview = await recordJsonRequests(page, base + '/overview', {
    body: {
      featureKey: feature.key,
      ...summary,
      components: [],
    },
  });
  const rules = await recordJsonRequests(page, base + '/rules', {
    body: { data: [hitMetric, computedMetric] },
  });
  const detail = await recordJsonRequests(page, base + '/rules/' + rule.id, { body: hitMetric });
  const traces = await recordJsonRequests(page, base + '/traces*', ({ url }) => traceResponse(url));
  return { overview, rules, detail, traces };
}
