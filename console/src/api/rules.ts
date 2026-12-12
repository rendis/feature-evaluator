import { api } from './client';

import type { ExternalApiBinding, Rule, SourceBindings } from './types';

export interface CreateRuleRequest {
  name: string;
  priority: number;
  enabled: boolean;
  expression: string;
  expressionMode?: 'guided' | 'advanced';
  value: unknown;
  sourceBindings?: SourceBindings;
  externalApiBindings?: ExternalApiBinding[];
  metadata?: Record<string, unknown>;
  rolloutPercentage?: number | null;
}

export interface UpdateRuleRequest extends CreateRuleRequest {
  expectedUpdatedAt?: string;
}

export interface ReorderRulesRequest {
  ruleIds: string[];
  expectedUpdatedAt: string;
}

const rulesBase = (featureKey: string) => `/admin/features/${featureKey}/rules`;

export const rulesApi = {
  create: (featureKey: string, data: CreateRuleRequest) =>
    api.post<Rule>(rulesBase(featureKey), data),
  update: (featureKey: string, ruleId: string, data: UpdateRuleRequest) =>
    api.put<Rule>(`${rulesBase(featureKey)}/${ruleId}`, data),
  remove: (featureKey: string, ruleId: string, expectedUpdatedAt: string) =>
    api.delete<undefined>(
      `${rulesBase(featureKey)}/${ruleId}?${new URLSearchParams({ expectedUpdatedAt })}`,
    ),
  reorder: (featureKey: string, order: ReorderRulesRequest) =>
    api.put<undefined>(`${rulesBase(featureKey)}/reorder`, order),
};
