import { paginated } from './app';
import { recordJsonRequests } from './network';

import type { Feature, Rule } from '../../src/api/types';
import type { Page } from '@playwright/test';

const date = '2026-03-26T00:00:00.000Z';
export const feature: Feature = {
  id: 'feature-1',
  key: 'checkout_flow',
  name: 'Checkout flow',
  description: '',
  enabled: true,
  valueType: 'boolean',
  defaultValue: false,
  metadata: {},
  tags: [],
  accessPolicy: 'public',
  inputContract: { headers: [] },
  evalCacheEnabled: true,
  evalCacheTTLSeconds: 180,
  createdAt: date,
  updatedAt: date,
  createdBy: 'e2e',
  updatedBy: 'e2e',
};

export const binding = {
  externalApiKey: 'payment-validator',
  failMode: 'open' as const,
  paramMappings: [],
};

export const rule: Rule = {
  id: 'rule-redis-hit',
  name: 'Redis hit rule',
  priority: 1,
  enabled: true,
  expression: 'externalApi("payment-validator")',
  value: true,
  externalApiBindings: [{ ...binding, cacheEnabled: true, cacheTTL: 90 }],
  sourceBindings: { segments: [] },
  metadata: {
    conditionsBuilder: {
      version: 2,
      root: {
        id: 'root',
        kind: 'group',
        connector: 'and',
        items: [
          {
            id: 'external',
            kind: 'condition',
            conditionKind: 'externalApi',
            externalApiKey: binding.externalApiKey,
            externalApiName: 'Payment Validator',
            cacheEnabled: true,
            cacheTTL: 90,
            paramMappings: [],
            negate: false,
          },
        ],
      },
    },
  },
  createdAt: date,
  updatedAt: date,
};

export const featureEndpoint = '**/admin/features/' + feature.key;

export async function mockFeatureEditor(page: Page, edit: boolean) {
  await recordJsonRequests(page, '**/admin/auth-profiles', { body: { data: [] } });
  await recordJsonRequests(page, '**/admin/tags*', { body: { data: [] } });
  await recordJsonRequests(page, '**/admin/changelog/**', { body: paginated([]) });
  const detail = await recordJsonRequests(page, featureEndpoint, { body: feature });
  return edit
    ? detail
    : recordJsonRequests(page, '**/admin/features', {
        body: { ...feature, evalCacheTTLSeconds: 300 },
      });
}

export async function mockRuleEditor(page: Page, edit: boolean) {
  await recordJsonRequests(page, featureEndpoint, {
    body: { ...feature, rules: edit ? [rule] : [] },
  });
  await recordJsonRequests(page, featureEndpoint + '/expression-schema', {
    body: { headers: [], requestBody: [], derived: [], advancedMode: false },
  });
  await recordJsonRequests(page, '**/admin/segments?*', { body: paginated([]) });
  await recordJsonRequests(page, '**/admin/external-apis', {
    body: {
      data: [{ key: binding.externalApiKey, name: 'Payment Validator', params: [], active: true }],
    },
  });
  await recordJsonRequests(page, '**/admin/changelog/**', { body: paginated([]) });
  const rules = await recordJsonRequests(page, featureEndpoint + '/rules', ({ method }) => ({
    body: method === 'GET' ? { data: edit ? [rule] : [] } : rule,
  }));
  return edit
    ? recordJsonRequests(page, featureEndpoint + '/rules/' + rule.id, { body: rule })
    : rules;
}
