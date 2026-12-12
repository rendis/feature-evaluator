import { extractBuilderRoot } from './conditions-builder-types';

import type { CreateRuleRequest } from '@/api/rules';
import type { ExternalApiBinding, Feature, Rule, SourceBindings, ValueType } from '@/api/types';
import type { TFunction } from 'i18next';

import { parseFeatureValue, stringifyFeatureValue } from '@/components/features/feature-value';

export interface RuleDraft {
  name: string;
  priority: number;
  legacyPriority?: number;
  enabled: boolean;
  value: string;
  expression: string;
  metadata: Record<string, unknown>;
  sourceBindings: SourceBindings;
  externalApiBindings: ExternalApiBinding[];
  rolloutEnabled: boolean;
  rolloutLimit: number;
}

// --- Draft lifecycle ---

export function createDraft(
  rule: Rule | undefined,
  feature: Feature,
  nextPriority: number,
): RuleDraft {
  const settings: Partial<Rule> = rule ?? {};
  return {
    name: settings.name ?? '',
    priority: settings.priority ?? nextPriority,
    legacyPriority: rule && !validPriority(rule.priority) ? rule.priority : undefined,
    enabled: settings.enabled ?? true,
    value: defaultRuleValue(rule, feature.valueType),
    expression: settings.expression ?? '',
    metadata: deepClone(settings.metadata ?? {}),
    sourceBindings: deepClone(settings.sourceBindings ?? { segments: [] }),
    externalApiBindings: deepClone(settings.externalApiBindings ?? []),
    rolloutEnabled: settings.rolloutPercentage != null,
    rolloutLimit: settings.rolloutPercentage ?? 100,
  };
}

export function createClonedDraft(
  rule: Rule,
  feature: Feature,
  nextPriority: number,
  clonedName: string,
): RuleDraft {
  const draft = createDraft(rule, feature, nextPriority);

  return {
    ...draft,
    name: clonedName,
    priority: nextPriority,
    legacyPriority: undefined,
  };
}

export function cloneRuleDraft(draft: RuleDraft): RuleDraft {
  return {
    ...draft,
    metadata: deepClone(draft.metadata),
    sourceBindings: deepClone(draft.sourceBindings),
    externalApiBindings: deepClone(draft.externalApiBindings),
  };
}

export function serializeSnapshot(draft: RuleDraft): string {
  return JSON.stringify({
    name: draft.name,
    priority: draft.priority,
    enabled: draft.enabled,
    value: draft.value,
    expression: draft.expression,
    metadata: draft.metadata,
    sourceBindings: draft.sourceBindings,
    externalApiBindings: draft.externalApiBindings,
    rolloutEnabled: draft.rolloutEnabled,
    rolloutLimit: draft.rolloutLimit,
  });
}

// --- Validation ---
export const MAX_RULE_PRIORITY = 10000;
export function validPriority(value: number, legacy?: number) {
  return (
    Number.isInteger(value) && (value === legacy || (value >= 0 && value <= MAX_RULE_PRIORITY))
  );
}

export function validateDraft(
  draft: RuleDraft,
  valueType: ValueType,
  t: TFunction<'rules'>,
): string | null {
  if (!validPriority(draft.priority, draft.legacyPriority)) return t('form.invalidPriority');
  if (!draft.name.trim()) return t('form.nameRequired');
  if (valueType !== 'string' && !draft.value.trim()) return t('form.valueRequired');
  if (parseFeatureValue(draft.value, valueType) === undefined) return t('form.valueInvalid');
  if (!draft.expression.trim()) {
    return t('form.invalidExpression', {
      defaultValue: 'Completa la condicion antes de guardar la regla.',
    });
  }
  return null;
}

// --- Payload builder ---

export function buildPayload(draft: RuleDraft, valueType: ValueType): CreateRuleRequest {
  return {
    name: draft.name,
    priority: draft.priority,
    enabled: draft.enabled,
    expression: draft.expression,
    expressionMode: extractBuilderRoot(draft.metadata) ? 'guided' : 'advanced',
    value: parseFeatureValue(draft.value, valueType),
    sourceBindings: draft.sourceBindings,
    externalApiBindings: draft.externalApiBindings,
    metadata: draft.metadata,
    rolloutPercentage: draft.rolloutEnabled ? draft.rolloutLimit : null,
  };
}

export function summarizeDraft(draft: RuleDraft, t: TFunction<'rules'>): string {
  const parts: string[] = [];
  parts.push(`${t('fields.name')}: ${draft.name || '—'}`);
  parts.push(`${t('fields.priority')}: ${Number.isFinite(draft.priority) ? draft.priority : '—'}`);
  parts.push(`${t('fields.enabled')}: ${draft.enabled ? '✓' : '✗'}`);
  if (draft.expression) {
    parts.push(
      `${t('fields.expression')}: ${draft.expression.slice(0, 40)}${draft.expression.length > 40 ? '…' : ''}`,
    );
  }
  if (draft.rolloutEnabled) {
    parts.push(`${t('form.rolloutSection')}: ${draft.rolloutLimit}%`);
  }
  if (draft.externalApiBindings.length > 0) {
    parts.push(`APIs: ${draft.externalApiBindings.map((b) => b.externalApiKey).join(', ')}`);
  }
  return parts.join(' · ');
}

// --- Helpers ---

function defaultRuleValue(rule: Rule | undefined, vt: ValueType): string {
  if (rule) return stringifyFeatureValue(rule.value, vt);
  return vt === 'boolean' ? 'true' : '';
}

function deepClone<T>(value: T): T {
  if (typeof globalThis.structuredClone === 'function') {
    return globalThis.structuredClone(value);
  }

  return JSON.parse(JSON.stringify(value)) as T;
}
