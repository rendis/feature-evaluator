import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { FeatureCard } from './feature-card';
import { featureCounts } from './feature-counts';
import { FeatureStatusBadge } from './feature-status-badge';
import { FeatureToggle } from './feature-toggle';

import type { FeatureListItem } from '@/api/types';

import { TagBadge } from '@/components/shared/tag-badge';
import { TierBadge } from '@/components/shared/tier-badge';
import { Badge } from '@/components/ui/badge';
import { useMobile } from '@/hooks/use-mobile';

interface FeatureListProps {
  features: FeatureListItem[];
}

export function FeatureList({ features }: FeatureListProps) {
  const isMobile = useMobile();

  if (isMobile) {
    return (
      <div className="space-y-3">
        {features.map((f) => (
          <FeatureCard key={f.key} feature={f} />
        ))}
      </div>
    );
  }

  return <FeatureDesktopTable features={features} />;
}

function FeatureDesktopTable({ features }: { features: FeatureListItem[] }) {
  const { t } = useTranslation('features');

  return (
    <div className="fe-panel overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="text-muted-foreground border-b bg-surface-subtle/80 text-xs">
            <th className="px-4 py-3 text-left font-medium">{t('fields.name')}</th>
            <th className="px-4 py-3 text-left font-medium">{t('fields.valueType')}</th>
            <th className="px-4 py-3 text-left font-medium">{t('fields.rules')}</th>
            <th className="px-4 py-3 text-left font-medium">{t('fields.tags')}</th>
            <th className="px-4 py-3 text-left font-medium">{t('fields.environments')}</th>
            <th className="hidden px-4 py-3 text-left font-medium md:table-cell">
              {t('fields.packs', { defaultValue: 'Packs' })}
            </th>
            <th className="px-4 py-3 text-center font-medium">{t('fields.enabled')}</th>
          </tr>
        </thead>
        <tbody>
          {features.map((feature) => (
            <FeatureRow key={feature.key} feature={feature} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FeatureRow({ feature: f }: { feature: FeatureListItem }) {
  const { t } = useTranslation('features');
  const { ruleCount, packCount } = featureCounts(f);
  return (
    <tr className="border-b transition-colors last:border-0 hover:bg-muted/40">
      <td className="px-4 py-3">
        <div className="flex min-w-28 flex-wrap items-center gap-2">
          <Link
            to="/features/$featureKey"
            params={{ featureKey: f.key }}
            className="hover:text-primary text-content-strong wrap-anywhere font-semibold transition-colors"
          >
            {f.name}
          </Link>
          <FeatureStatusBadge feature={f} />
        </div>
        <code className="text-muted-foreground mt-1 block text-xs wrap-anywhere">{f.key}</code>
      </td>
      <td className="px-4 py-3">
        <Badge variant="secondary">{t(`valueTypes.${f.valueType}`)}</Badge>
      </td>
      <td className="text-muted-foreground px-4 py-3">{ruleCount}</td>
      <td className="px-4 py-3">
        <div className="flex flex-wrap gap-1">
          {!f.tags.length && <span className="text-muted-foreground">—</span>}
          {f.tags.map((tag) => (
            <TagBadge key={tag.key} tag={tag} size="sm" />
          ))}
        </div>
      </td>
      <td className="px-4 py-3">
        <div className="flex flex-wrap gap-1">
          {f.environments?.length ? (
            f.environments.map((env) => (
              <Badge key={env} variant="secondary" className="text-xs">
                {env}
              </Badge>
            ))
          ) : (
            <span className="text-muted-foreground text-xs">{t('environments.all')}</span>
          )}
        </div>
      </td>
      <td className="hidden px-4 py-3 md:table-cell">
        <div className="flex flex-wrap items-center gap-1">
          {!packCount && !f.tiers?.length && <span className="text-muted-foreground">—</span>}
          {packCount > 0 ? (
            <Badge variant="secondary" className="text-xs">
              {packCount}
            </Badge>
          ) : null}
          {f.tiers?.map((tier) => (
            <TierBadge key={tier.key} tier={tier} size="sm" />
          ))}
        </div>
      </td>
      <td className="px-4 py-3 text-center">
        <FeatureToggle featureKey={f.key} enabled={f.enabled} />
      </td>
    </tr>
  );
}
