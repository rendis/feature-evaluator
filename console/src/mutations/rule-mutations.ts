import { useQueryClient } from '@tanstack/react-query';

import { isCurrentWorkspaceMutation, useWorkspaceMutation } from './workspace-mutation';

import type { CreateRuleRequest, ReorderRulesRequest, UpdateRuleRequest } from '@/api/rules';
import type { Feature, Rule } from '@/api/types';
import type { MutationFunctionContext } from '@tanstack/react-query';

import { ApiClientError } from '@/api/client';
import { rulesApi } from '@/api/rules';
import { extractBuilderRoot } from '@/components/rules/conditions-builder-types';
import { changelogQueries } from '@/queries/changelog-queries';
import { dashboardQueries } from '@/queries/dashboard-queries';
import { featureObservabilityQueries } from '@/queries/feature-observability-queries';
import { featureQueries } from '@/queries/feature-queries';
import { invalidateQueryKeys } from '@/queries/invalidate';

function invalidateRuleCaches(client: ReturnType<typeof useQueryClient>, featureKey: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: featureQueries.detail(featureKey).queryKey, exact: true }),
    invalidateQueryKeys(
      client,
      featureObservabilityQueries.all(featureKey),
      featureQueries.lists(),
      dashboardQueries.activity().queryKey,
      changelogQueries.all(),
    ),
  ]);
}

function toUpdateRuleRequest(rule: Rule, enabled: boolean): UpdateRuleRequest {
  return {
    expectedUpdatedAt: rule.updatedAt,
    name: rule.name,
    priority: rule.priority,
    enabled,
    expression: rule.expression,
    expressionMode: extractBuilderRoot(rule.metadata) ? 'guided' : 'advanced',
    value: rule.value,
    sourceBindings: rule.sourceBindings,
    externalApiBindings: rule.externalApiBindings,
    metadata: rule.metadata,
    rolloutPercentage: rule.rolloutPercentage ?? null,
  };
}

export function useCreateRule(featureKey: string) {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: CreateRuleRequest) => rulesApi.create(featureKey, data),
    onSuccess: () => invalidateRuleCaches(qc, featureKey),
  });
}

export function useUpdateRule(featureKey: string) {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ ruleId, data }: { ruleId: string; data: UpdateRuleRequest }) =>
      rulesApi.update(featureKey, ruleId, data),
    onError: (error) => {
      if (error instanceof ApiClientError && error.status === 409)
        return invalidateRuleCaches(qc, featureKey);
    },
    onSuccess: () => invalidateRuleCaches(qc, featureKey),
  });
}

// The feature detail response already contains the complete, ordered rule list.
// Roll back only our own update if a newer response has not replaced it.
async function previewRules(
  featureKey: string,
  context: MutationFunctionContext,
  change: (rules: Rule[]) => Rule[],
) {
  const { client } = context;
  const key = featureQueries.detail(featureKey).queryKey;
  await client.cancelQueries({ queryKey: key, exact: true });
  if (!isCurrentWorkspaceMutation(context)) return;
  const previous = client.getQueryData<Feature>(key);
  if (!previous?.rules) return;
  const next = client.setQueryData(key, { ...previous, rules: change(previous.rules) });
  return () => {
    if (client.getQueryData(key) === next) client.setQueryData(key, previous);
  };
}

export function useToggleRule(featureKey: string) {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ rule }: { rule: Rule }) =>
      rulesApi.update(featureKey, rule.id, toUpdateRuleRequest(rule, !rule.enabled)),
    onMutate: ({ rule }, context) =>
      previewRules(featureKey, context, (rules) =>
        rules.map((current) =>
          current.id === rule.id ? { ...current, enabled: !rule.enabled } : current,
        ),
      ),
    onError: (_error, _variables, rollback) => rollback?.(),
    onSettled: () => invalidateRuleCaches(qc, featureKey),
  });
}

export function useDeleteRule(featureKey: string) {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ ruleId, expectedUpdatedAt }: { ruleId: string; expectedUpdatedAt: string }) =>
      rulesApi.remove(featureKey, ruleId, expectedUpdatedAt),
    onSettled: () => invalidateRuleCaches(qc, featureKey),
  });
}

export function useReorderRules(featureKey: string) {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (order: ReorderRulesRequest) => rulesApi.reorder(featureKey, order),
    onMutate: ({ ruleIds }, context) =>
      previewRules(featureKey, context, (rules) => {
        const byId = new Map(rules.map((rule) => [rule.id, rule]));
        const sorted: Rule[] = [];
        for (const id of ruleIds) {
          const rule = byId.get(id);
          if (!rule) return rules;
          sorted.push({ ...rule, priority: sorted.length + 1 });
        }
        return sorted.length === rules.length ? sorted : rules;
      }),
    onError: (_error, _variables, rollback) => rollback?.(),
    onSettled: () => invalidateRuleCaches(qc, featureKey),
  });
}
