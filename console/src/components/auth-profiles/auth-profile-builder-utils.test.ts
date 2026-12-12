import {
  buildPayload,
  createDraft,
  serializeSnapshot,
  shouldReplaceSecrets,
  validateDraft,
} from './auth-profile-builder-utils';

import type { AuthProfile } from '@/api/types';
import type { TFunction } from 'i18next';

describe('auth-profile-builder-utils cache fields', () => {
  const profile: AuthProfile = {
    id: 'profile-1',
    key: 'custom-profile',
    name: 'Custom profile',
    active: true,
    type: 'custom',
    cacheEnabled: true,
    cacheTTLSeconds: 240,
    config: {
      url: 'https://example.com',
      method: 'POST',
      timeout: 5000,
      outboundAuthHeaderName: 'Authorization',
      headers: [
        {
          source: { type: 'request_header', name: 'x-user-id' },
          target: { type: 'header', name: 'x-user-id' },
        },
      ],
      body: [],
      requestHeaders: [{ key: 'x-auth-mode', value: 'jwt' }],
      successRule: {
        type: 'any_2xx',
      },
    },
    version: 1,
    hasSecret: false,
    createdAt: '',
    updatedAt: '',
    createdBy: '',
    updatedBy: '',
  };

  it('hydrates and serializes explicit cache settings', () => {
    const draft = createDraft(profile);

    expect(draft.cacheEnabled).toBe(true);
    expect(draft.cacheTTLSeconds).toBe('240');
    expect(serializeSnapshot(draft)).toContain('"cacheEnabled":true');
  });

  it('builds payloads with explicit cache flags', () => {
    const payload = buildPayload(createDraft(profile), profile.key);

    expect(payload.cacheEnabled).toBe(true);
    expect(payload.cacheTTLSeconds).toBe(240);
  });

  it('allows saving an existing API key without replacing it but requires a secret for draft tests', () => {
    const t = ((key: string) => key) as TFunction<'settings'>;
    const draft = createDraft({ ...profile, type: 'api_key', hasSecret: true, config: {} });
    draft.name = 'Renamed';
    expect(validateDraft(draft, t, true)).toBeNull();
    expect(shouldReplaceSecrets(draft)).toBe(false);
    expect(buildPayload(draft, draft.key).secretPayload).toBeUndefined();
    expect(validateDraft(draft, t)).toBe('authProfiles.validation.apiKeySecretRequired');
    draft.active = false;
    expect(validateDraft(draft, t, false)).toBe('authProfiles.validation.apiKeySecretRequired');
  });
});
