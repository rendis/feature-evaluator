import { buildPackUpdate } from './packs';

import type { Pack } from './types';

it('keeps the rest of the pack when replacing its features', () => {
  const pack: Pack = {
    id: 'pack-1',
    key: 'pack_a',
    name: 'Pack A',
    description: 'Demo',
    enabled: true,
    metadata: { plan: 'pro' },
    tierKey: 'pro',
    inheritsFrom: ['base_pack'],
    trialUntil: '2027-03-01T12:00:00Z',
    featureKeys: ['first'],
    createdAt: '',
    updatedAt: '2026-10-24T07:03:02.923867Z',
    inheritedFeatureKeys: ['other'],
    createdBy: '',
    updatedBy: '',
  };

  expect(buildPackUpdate(pack, { featureKeys: ['first', 'second'] })).toEqual({
    expectedUpdatedAt: pack.updatedAt,
    name: pack.name,
    description: pack.description,
    enabled: pack.enabled,
    metadata: pack.metadata,
    tierKey: pack.tierKey,
    inheritsFrom: pack.inheritsFrom,
    trialUntil: pack.trialUntil,
    featureKeys: ['first', 'second'],
  });
});
