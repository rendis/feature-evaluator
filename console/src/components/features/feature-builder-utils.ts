import { parseFeatureValue, stringifyFeatureValue } from './feature-value';

import type { CreateFeatureRequest, UpdateFeatureRequest } from '@/api/features';
import type {
  Feature,
  FeatureAccessPolicy,
  InputContract,
  InputHeader,
  Tag,
  ValueType,
} from '@/api/types';
import type { TFunction } from 'i18next';

import { parseJsonWithSafeIntegers } from '@/lib/json-numbers';
import { RESOURCE_KEY_PATTERN, slugifyResourceKey } from '@/lib/resource-key';

export interface FeatureHeaderDraft extends InputHeader {
  preserveExpressionKey?: boolean;
}

export interface FeatureDraft {
  name: string;
  key: string;
  description: string;
  valueType: ValueType;
  defaultValue: string;
  evalCacheEnabled: boolean;
  evalCacheTTLSeconds: string;
  accessPolicy: FeatureAccessPolicy;
  authProfileKey: string;
  headers: FeatureHeaderDraft[];
  requestBodyExampleText: string;
  tags: Tag[];
  activeFrom: string;
  activeUntil: string;
  environments: string[];
  trialUntil: string;
  trialValue: string | null;
}

// --- Draft lifecycle ---

export function createDraft(feature?: Feature): FeatureDraft {
  const ic = buildInitialInputContract(feature);
  const source: Partial<Feature> = feature ?? {};
  return {
    name: source.name ?? '',
    key: source.key ?? '',
    description: source.description ?? '',
    valueType: source.valueType ?? 'boolean',
    defaultValue: feature
      ? stringifyFeatureValue(feature.defaultValue, feature.valueType)
      : 'false',
    ...initialCacheSettings(source),
    accessPolicy: source.accessPolicy ?? 'required',
    authProfileKey: source.authProfileKey ?? '',
    headers: ic.headers.map((header) => ({
      ...header,
      preserveExpressionKey: !!header.expressionKey,
    })),
    requestBodyExampleText: stringifyRequestBodyExample(ic),
    tags: source.tags ?? [],
    activeFrom: utcToLocal(source.activeFrom),
    activeUntil: utcToLocal(source.activeUntil),
    environments: source.environments ?? [],
    trialUntil: utcToLocal(source.trialUntil),
    trialValue:
      feature?.trialValue != null
        ? stringifyFeatureValue(feature.trialValue, feature.valueType)
        : null,
  };
}

function initialCacheSettings({ evalCacheEnabled, evalCacheTTLSeconds }: Partial<Feature>) {
  return {
    evalCacheEnabled: evalCacheEnabled ?? (evalCacheTTLSeconds ?? 0) > 0,
    evalCacheTTLSeconds: evalCacheTTLSeconds ? String(evalCacheTTLSeconds) : '300',
  };
}

export function serializeSnapshot(draft: FeatureDraft): string {
  return JSON.stringify({
    key: draft.key,
    name: draft.name,
    description: draft.description,
    valueType: draft.valueType,
    defaultValue: draft.defaultValue,
    evalCacheEnabled: draft.evalCacheEnabled,
    evalCacheTTLSeconds: draft.evalCacheTTLSeconds,
    accessPolicy: draft.accessPolicy,
    authProfileKey: draft.authProfileKey,
    headers: draft.headers,
    requestBodyExampleText: draft.requestBodyExampleText,
    tags: draft.tags.map((t) => t.key).sort(),
    activeFrom: draft.activeFrom,
    activeUntil: draft.activeUntil,
    environments: [...draft.environments].sort(),
    trialUntil: draft.trialUntil,
    trialValue: draft.trialValue,
  });
}

// --- Validation ---

export function validateDraft(
  draft: FeatureDraft,
  t: TFunction<'features'>,
  feature?: Feature,
): string | null {
  if (!draft.name.trim()) return t('form.nameRequired');

  if (!RESOURCE_KEY_PATTERN.test(draft.key || slugifyResourceKey(draft.name)))
    return t('form.keyInvalid');

  if (draft.accessPolicy === 'required' && !draft.authProfileKey.trim()) {
    return t('form.authProfileRequired');
  }

  if (draft.evalCacheEnabled && !isValidCacheTTL(draft.evalCacheTTLSeconds)) {
    return t('cache.feature.invalidTTL');
  }

  const activeFrom = localToUtc(draft.activeFrom, feature?.activeFrom);
  const activeUntil = localToUtc(draft.activeUntil, feature?.activeUntil);
  if (activeFrom && activeUntil && new Date(activeFrom) >= new Date(activeUntil)) {
    return t('form.dateRangeError');
  }

  if (draft.headers.some((header) => !header.headerName.trim()))
    return t('form.headerNameRequired');

  return validateDraftValues(draft, t);
}

function isValidCacheTTL(raw: string) {
  const ttl = Number(raw);
  return Number.isInteger(ttl) && ttl >= 30 && ttl <= 3600;
}

function validateDraftValues(draft: FeatureDraft, t: TFunction<'features'>): string | null {
  if (draft.valueType !== 'string' && !draft.defaultValue.trim())
    return t('form.defaultValueRequired');
  if (parseFeatureValue(draft.defaultValue, draft.valueType) === undefined) {
    return t('form.defaultValueInvalid');
  }
  if (draft.trialUntil && draft.trialValue === null) return t('trial.valueRequired');
  if (
    draft.trialValue !== null &&
    parseFeatureValue(draft.trialValue, draft.valueType) === undefined
  ) {
    return t('trial.valueInvalid');
  }
  const { error } = parseRequestBodyExample(draft.requestBodyExampleText);
  return error ? t(`form.requestBodyErrors.${error}`) : null;
}

// --- Payload builders ---

export function buildCreatePayload(draft: FeatureDraft): CreateFeatureRequest {
  const normalizedIC = buildNormalizedInputContract(draft);
  const activeFrom = localToUtc(draft.activeFrom);
  const activeUntil = localToUtc(draft.activeUntil);
  const tagKeys = draft.tags.map((t) => t.key);
  const environments = draft.environments.length > 0 ? draft.environments : undefined;

  return {
    key: draft.key || slugifyResourceKey(draft.name),
    name: draft.name,
    description: draft.description,
    valueType: draft.valueType,
    defaultValue: parseFeatureValue(draft.defaultValue, draft.valueType),
    evalCacheEnabled: draft.evalCacheEnabled,
    evalCacheTTLSeconds: draft.evalCacheEnabled
      ? normalizePositiveInt(draft.evalCacheTTLSeconds, 300)
      : 0,
    accessPolicy: draft.accessPolicy,
    authProfileKey: draft.accessPolicy === 'public' ? '' : draft.authProfileKey,
    inputContract: normalizedIC,
    tags: tagKeys,
    activeFrom,
    activeUntil,
    environments,
    trialUntil: localToUtc(draft.trialUntil),
    trialValue:
      draft.trialValue === null ? undefined : parseFeatureValue(draft.trialValue, draft.valueType),
  };
}

export function buildUpdatePayload(draft: FeatureDraft, feature?: Feature): UpdateFeatureRequest {
  const normalizedIC = buildNormalizedInputContract(draft);
  const activeFrom = localToUtc(draft.activeFrom, feature?.activeFrom);
  const activeUntil = localToUtc(draft.activeUntil, feature?.activeUntil);
  const tagKeys = draft.tags.map((t) => t.key);

  return {
    expectedUpdatedAt: feature?.updatedAt,
    name: draft.name,
    description: draft.description,
    defaultValue: parseFeatureValue(draft.defaultValue, draft.valueType),
    evalCacheEnabled: draft.evalCacheEnabled,
    evalCacheTTLSeconds: draft.evalCacheEnabled
      ? normalizePositiveInt(draft.evalCacheTTLSeconds, 300)
      : 0,
    accessPolicy: draft.accessPolicy,
    authProfileKey: draft.accessPolicy === 'public' ? '' : draft.authProfileKey,
    inputContract: normalizedIC,
    tags: tagKeys,
    activeFrom,
    activeUntil,
    environments: draft.environments,
    trialUntil: localToUtc(draft.trialUntil, feature?.trialUntil),
    trialValue:
      draft.trialValue === null ? null : parseFeatureValue(draft.trialValue, draft.valueType),
  };
}

export function summarizeDraft(draft: FeatureDraft, t: TFunction<'features'>): string {
  const parts: string[] = [];
  parts.push(`${t('fields.name')}: ${draft.name || '—'}`);
  parts.push(`${t('fields.valueType')}: ${t(`valueTypes.${draft.valueType}`)}`);
  parts.push(`${t('fields.accessPolicy')}: ${t(`accessPolicy.${draft.accessPolicy}`)}`);
  if (draft.headers.length > 0) {
    parts.push(`${t('form.headersTitle')}: ${draft.headers.length}`);
  }
  if (draft.tags.length > 0) {
    parts.push(`${t('fields.tags')}: ${draft.tags.map((tg) => tg.name).join(', ')}`);
  }
  if (draft.environments.length > 0) {
    parts.push(`${t('fields.environments')}: ${draft.environments.join(', ')}`);
  }
  parts.push(
    `${t('cache.title', { defaultValue: 'Cache' })}: ${draft.evalCacheEnabled ? `${draft.evalCacheTTLSeconds || '300'}s` : t('cache.disabled', { defaultValue: 'disabled' })}`,
  );
  return parts.join(' · ');
}

// --- Helpers ---

function normalizePositiveInt(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function utcToLocal(utc: string | null | undefined): string {
  if (!utc) return '';
  const d = new Date(utc);
  if (isNaN(d.getTime())) return '';
  const offset = d.getTimezoneOffset();
  const local = new Date(d.getTime() - offset * 60000);
  return local.toISOString().slice(0, 16);
}

export function localToUtc(local: string, original?: string | null): string | null {
  if (!local) return null;
  if (original && local === utcToLocal(original)) return original;
  const date = new Date(local);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function buildInitialInputContract(feature: Feature | undefined): InputContract {
  return {
    headers: feature?.inputContract?.headers ?? [],
    requestBodyExample: feature?.inputContract?.requestBodyExample ?? {},
    requestBodySchema: feature?.inputContract?.requestBodySchema,
  };
}

function stringifyRequestBodyExample(inputContract: InputContract): string {
  if (
    !inputContract.requestBodyExample ||
    Object.keys(inputContract.requestBodyExample).length === 0
  ) {
    return '{\n  \n}';
  }
  return JSON.stringify(inputContract.requestBodyExample, null, 2);
}

function parseRequestBodyExample(text: string): {
  value: Record<string, unknown> | undefined;
  error: 'notObject' | 'invalidJson' | 'unsafeNumber' | null;
} {
  const trimmed = text.trim();
  if (!trimmed) return { value: undefined, error: null };
  try {
    const parsed = parseJsonWithSafeIntegers(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { value: undefined, error: 'notObject' };
    }
    return { value: parsed as Record<string, unknown>, error: null };
  } catch (error) {
    return {
      value: undefined,
      error: error instanceof RangeError ? 'unsafeNumber' : 'invalidJson',
    };
  }
}

function buildNormalizedInputContract(draft: FeatureDraft): InputContract {
  const bodyResult = parseRequestBodyExample(draft.requestBodyExampleText);
  return {
    headers: draft.headers.map(
      ({ headerName, expressionKey, label, description, required, type }) => ({
        headerName: headerName.trim(),
        expressionKey: expressionKey.trim(),
        label: label.trim(),
        description: description?.trim() ?? '',
        required,
        type,
      }),
    ),
    requestBodyExample: bodyResult.value,
  };
}
