import { api } from './client';
import { buildQuery } from './query-string';

import type {
  FeatureObservabilityCacheStatus,
  FeatureObservabilityOverview,
  FeatureObservabilityRuleExternalCallMetric,
  FeatureObservabilityRuleMetric,
  FeatureObservabilityTrace,
  PaginatedResponse,
} from './types';

const BASE = '/admin/features';

export interface FeatureObservabilityTraceParams {
  page?: number;
  pageSize?: number;
  search?: string;
  ruleId?: string;
  usedRedis?: boolean;
  cacheStatus?: FeatureObservabilityCacheStatus | 'all';
}

interface RawObservabilityOverviewResponse {
  count: number;
  usedRedisCount: number;
  errorCount: number;
  totalDurationMs: number;
}

interface RawObservabilityExternalCallResponse {
  apiKey: string;
  count: number;
  totalDurationMs: number;
  hitCount: number;
  missCount: number;
  disabledCount: number;
  computedCount: number;
  notApplicableCount?: number;
}

interface RawObservabilityRuleResponse {
  ruleId: string;
  priority: number;
  count: number;
  matchedCount: number;
  totalDurationMs: number;
  expressionDurationMs: number;
  compileCacheHitCount: number;
  externalCalls: RawObservabilityExternalCallResponse[];
}

interface RawObservabilityTraceResponse {
  id?: string;
  requestId: string;
  usedRedis: boolean;
  cacheStatus?: FeatureObservabilityCacheStatus;
  totalDurationMs: number;
  resultReason?: string;
  errorCode?: string;
  createdAt: string;
  components: { cacheStatus: FeatureObservabilityCacheStatus }[];
  rules: { ruleId: string; matched: boolean }[];
}

function averageDuration(totalDurationMs: number, count: number) {
  return count > 0 ? totalDurationMs / count : 0;
}

function deriveCacheStatusFromCounts({
  hitCount,
  missCount,
  disabledCount,
  computedCount,
  notApplicableCount = 0,
}: {
  hitCount: number;
  missCount: number;
  disabledCount: number;
  computedCount: number;
  notApplicableCount?: number;
}): FeatureObservabilityCacheStatus {
  if (hitCount > 0) return 'hit';
  if (missCount > 0) return 'miss';
  if (disabledCount > 0) return 'disabled';
  if (computedCount > 0) return 'computed';
  if (notApplicableCount > 0) return 'not_applicable';
  return 'computed';
}

function deriveRuleCacheStatus(
  rule: RawObservabilityRuleResponse,
): FeatureObservabilityCacheStatus {
  const external = aggregateExternalCounts(rule.externalCalls);
  if (external.totalCalls > 0) {
    return deriveCacheStatusFromCounts(external);
  }
  if (rule.compileCacheHitCount > 0) {
    return 'hit';
  }
  return 'computed';
}

function aggregateExternalCounts(calls: RawObservabilityExternalCallResponse[]) {
  return calls.reduce(
    (acc, call) => ({
      totalCalls: acc.totalCalls + call.count,
      hitCount: acc.hitCount + call.hitCount,
      missCount: acc.missCount + call.missCount,
      disabledCount: acc.disabledCount + call.disabledCount,
      computedCount: acc.computedCount + call.computedCount,
      notApplicableCount: acc.notApplicableCount + (call.notApplicableCount ?? 0),
    }),
    {
      totalCalls: 0,
      hitCount: 0,
      missCount: 0,
      disabledCount: 0,
      computedCount: 0,
      notApplicableCount: 0,
    },
  );
}

function mapExternalCall(
  call: RawObservabilityExternalCallResponse,
): FeatureObservabilityRuleExternalCallMetric {
  const cacheStatus = deriveCacheStatusFromCounts(call);
  const cacheEnabled =
    call.hitCount > 0 || call.missCount > 0 || (call.disabledCount === 0 && call.count > 0);

  return {
    apiKey: call.apiKey,
    cacheEnabled,
    cacheStatus,
    durationMs: averageDuration(call.totalDurationMs, call.count),
    totalCalls: call.count,
    hitCount: call.hitCount,
    missCount: call.missCount,
  };
}

function mapRule(rule: RawObservabilityRuleResponse): FeatureObservabilityRuleMetric {
  return {
    ruleId: rule.ruleId,
    ruleName: rule.ruleId,
    priority: rule.priority,
    matchedCount: rule.matchedCount,
    totalCount: rule.count,
    averageDurationMs: averageDuration(rule.totalDurationMs, rule.count),
    cacheEnabled: rule.externalCalls.some((call) => call.hitCount > 0 || call.missCount > 0),
    cacheStatus: deriveRuleCacheStatus(rule),
    expressionDurationMs: averageDuration(rule.expressionDurationMs, rule.count),
    expressionCompileCacheHitCount: rule.compileCacheHitCount,
    expressionCompileCacheMissCount: Math.max(rule.count - rule.compileCacheHitCount, 0),
    externalCalls: rule.externalCalls.map(mapExternalCall),
  };
}

function deriveTraceCacheStatus(
  trace: RawObservabilityTraceResponse,
): FeatureObservabilityCacheStatus {
  if (trace.cacheStatus) {
    return trace.cacheStatus;
  }
  const steps = trace.components;
  if (steps.some((step) => step.cacheStatus === 'hit')) return 'hit';
  if (steps.some((step) => step.cacheStatus === 'miss')) return 'miss';
  if (steps.some((step) => step.cacheStatus === 'disabled')) return 'disabled';
  if (steps.some((step) => step.cacheStatus === 'computed')) return 'computed';
  return 'not_applicable';
}

function mapTrace(trace: RawObservabilityTraceResponse): FeatureObservabilityTrace {
  const rule = trace.rules.find((candidate) => candidate.matched);

  return {
    id: trace.id ?? `${trace.requestId || 'trace'}-${trace.createdAt}`,
    requestId: trace.requestId,
    createdAt: trace.createdAt,
    totalDurationMs: trace.totalDurationMs,
    usedRedis: trace.usedRedis,
    cacheStatus: deriveTraceCacheStatus(trace),
    matched: !!rule,
    ruleId: rule?.ruleId,
    reason: trace.resultReason || trace.errorCode || '',
  };
}

export const featureObservabilityApi = {
  async overview(featureKey: string, signal?: AbortSignal): Promise<FeatureObservabilityOverview> {
    const base = `${BASE}/${featureKey}/observability`;
    const [overview, rules] = await Promise.all([
      api.get<RawObservabilityOverviewResponse>(`${base}/overview`, signal),
      api.get<{ data: RawObservabilityRuleResponse[] }>(`${base}/rules`, signal),
    ]);

    return {
      totalEvaluations: overview.count,
      errorCount: overview.errorCount,
      usedRedisCount: overview.usedRedisCount,
      averageDurationMs: averageDuration(overview.totalDurationMs, overview.count),
      rules: rules.data.map(mapRule).sort((a, b) => a.priority - b.priority),
    };
  },
  async rule(featureKey: string, ruleId: string, signal?: AbortSignal) {
    const response = await api.get<RawObservabilityRuleResponse>(
      `${BASE}/${featureKey}/observability/rules/${ruleId}`,
      signal,
    );
    return mapRule(response);
  },
  async traces(
    featureKey: string,
    params: FeatureObservabilityTraceParams = {},
    signal?: AbortSignal,
  ) {
    const response = await api.get<PaginatedResponse<RawObservabilityTraceResponse>>(
      `${BASE}/${featureKey}/observability/traces${buildQuery({ ...params, cacheStatus: params.cacheStatus === 'all' ? undefined : params.cacheStatus })}`,
      signal,
    );

    return {
      data: response.data.map(mapTrace),
      pagination: response.pagination,
    };
  },
};
