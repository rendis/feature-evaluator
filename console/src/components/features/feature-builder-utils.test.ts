import {
  buildCreatePayload,
  buildUpdatePayload,
  createDraft,
  serializeSnapshot,
  validateDraft,
} from './feature-builder-utils';

import type { Feature } from '@/api/types';
import type { TFunction } from 'i18next';

describe('feature-builder-utils cache fields', () => {
  const feature: Feature = {
    id: 'feature-1',
    key: 'feature_a',
    name: 'Feature A',
    description: 'Demo',
    enabled: true,
    evalCacheEnabled: true,
    evalCacheTTLSeconds: 180,
    valueType: 'boolean',
    defaultValue: true,
    metadata: {},
    tags: [],
    inputContract: { headers: [] },
    createdAt: '',
    updatedAt: '',
    createdBy: '',
    updatedBy: '',
  };

  it('hydrates cache state from the feature and serializes it into snapshots', () => {
    const draft = createDraft(feature);

    expect(draft.evalCacheEnabled).toBe(true);
    expect(draft.evalCacheTTLSeconds).toBe('180');
    expect(serializeSnapshot(draft)).toContain('"evalCacheEnabled":true');
    expect(serializeSnapshot(draft)).toContain('"evalCacheTTLSeconds":"180"');
  });

  it('includes cache controls in create and update payloads', () => {
    const draft = createDraft(feature);
    const createPayload = buildCreatePayload(draft);
    const updatePayload = buildUpdatePayload(draft);

    expect(createPayload.evalCacheEnabled).toBe(true);
    expect(createPayload.evalCacheTTLSeconds).toBe(180);
    expect(updatePayload.evalCacheEnabled).toBe(true);
    expect(updatePayload.evalCacheTTLSeconds).toBe(180);
  });

  it('sends explicit clears and keeps the precision of unchanged scheduling dates', () => {
    const scheduledFeature = {
      ...feature,
      activeFrom: '2026-12-12T18:04:17Z',
      activeUntil: '2026-12-12T18:58:12Z',
      trialUntil: '2026-12-12T18:06:58Z',
      trialValue: false,
      environments: ['production'],
    };
    const draft = createDraft(scheduledFeature);
    const payload = buildUpdatePayload(
      {
        ...draft,
        activeUntil: '',
        trialUntil: '',
        trialValue: null,
        environments: [],
      },
      scheduledFeature,
    );

    expect(JSON.parse(JSON.stringify(payload))).toMatchObject({
      activeFrom: scheduledFeature.activeFrom,
      activeUntil: null,
      trialUntil: null,
      trialValue: null,
      environments: [],
    });
  });

  it('allows a typed trial value without an individual deadline', () => {
    const draft = createDraft({ ...feature, accessPolicy: 'public', trialValue: false });
    const t = ((key: string) => key) as TFunction<'features'>;

    expect(validateDraft(draft, t)).toBeNull();
    expect(buildCreatePayload(draft)).toMatchObject({ trialValue: false, trialUntil: null });
    expect(buildUpdatePayload(draft)).toMatchObject({ trialValue: false, trialUntil: null });
  });
});

describe('input contract drafts', () => {
  const t = ((key: string) => key) as TFunction<'features'>;
  const draft = { ...createDraft(), name: 'Checkout', accessPolicy: 'public' as const };

  it('requires explicit removal to clear a configured header', () => {
    const header = {
      headerName: ' ',
      expressionKey: 'uid',
      label: 'User ID',
      type: 'string' as const,
      required: true,
    };
    expect(validateDraft({ ...draft, headers: [header] }, t)).toBe('form.headerNameRequired');
    expect(validateDraft({ ...draft, headers: [] }, t)).toBeNull();
  });

  it('preserves identifiers in examples and rejects numbers that cannot round trip', () => {
    for (const raw of ['1e400', '9007199254740993']) {
      expect(validateDraft({ ...draft, requestBodyExampleText: '{"id":' + raw + '}' }, t)).toBe(
        'form.requestBodyErrors.unsafeNumber',
      );
    }
    const input = { ...draft, requestBodyExampleText: '{"id":"9007199254740993"}' };
    expect(validateDraft(input, t)).toBeNull();
    expect(buildCreatePayload(input).inputContract?.requestBodyExample).toEqual({
      id: '9007199254740993',
    });
  });
});
