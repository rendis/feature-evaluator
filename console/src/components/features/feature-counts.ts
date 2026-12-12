import type { FeatureListItem } from '@/api/types';

// Summary responses include counts, while detail responses can include the associations.
export function featureCounts(feature: FeatureListItem) {
  return {
    ruleCount: feature.ruleCount ?? ('rules' in feature ? (feature.rules?.length ?? 0) : 0),
    packCount: 'packCount' in feature ? feature.packCount : (feature.packs?.length ?? 0),
  };
}
