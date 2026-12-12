import { useTranslation } from 'react-i18next';

import type { FeatureListItem } from '@/api/types';

import { Badge } from '@/components/ui/badge';
import { useDeadline } from '@/hooks/use-deadline';

type FeatureStatus = 'disabled' | 'active' | 'scheduled' | 'expired';

const statusVariant: Record<FeatureStatus, 'secondary' | 'success' | 'accent-soft' | 'warning'> = {
  disabled: 'secondary',
  active: 'success',
  scheduled: 'accent-soft',
  expired: 'warning',
};

function useFeatureStatus(feature: FeatureListItem): FeatureStatus {
  const started = useDeadline(feature.enabled ? feature.activeFrom : null);
  const expired = useDeadline(feature.enabled ? feature.activeUntil : null);
  if (!feature.enabled) return 'disabled';
  if (feature.activeFrom && !started) return 'scheduled';
  if (expired) return 'expired';
  return 'active';
}

export function FeatureStatusBadge({ feature }: { feature: FeatureListItem }) {
  const { t } = useTranslation('features');
  const status = useFeatureStatus(feature);

  return (
    <Badge variant={statusVariant[status]} className="text-xs">
      {t(`status.${status}`)}
    </Badge>
  );
}
