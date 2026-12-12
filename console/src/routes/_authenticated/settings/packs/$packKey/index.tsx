import * as Tabs from '@radix-ui/react-tabs';
import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PackActivationsTab } from '@/components/packs/pack-activations-tab';
import { PackDetailHeader } from '@/components/packs/pack-detail-header';
import { PackFeaturesTab } from '@/components/packs/pack-features-tab';
import { PackForm } from '@/components/packs/pack-form';
import { ApiErrorState } from '@/components/shared/error-state';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { packQueries } from '@/queries/pack-queries';

export const Route = createFileRoute('/_authenticated/settings/packs/$packKey/')({
  component: PackDetailPage,
  pendingComponent: () => <LoadingSkeleton rows={8} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function PackDetailPage() {
  const { packKey } = Route.useParams();
  const { t } = useTranslation('packs');
  const { data: pack } = useSuspenseQuery(packQueries.detail(packKey));
  const [editing, setEditing] = useState<typeof pack>();

  return (
    <div className="space-y-6">
      <PackDetailHeader pack={pack} onEdit={() => setEditing(pack)} />

      <Tabs.Root key={pack.key} defaultValue="features">
        <Tabs.List className="mb-5 flex gap-5 border-b" aria-label={pack.name}>
          {(['features', 'activations'] as const).map((tab) => (
            <Tabs.Trigger
              key={tab}
              value={tab}
              className="border-b-2 border-transparent px-1 pb-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground data-[state=active]:border-primary data-[state=active]:text-primary"
            >
              {t(`tabs.${tab}`)}
              {tab === 'features' && (
                <span aria-hidden="true" className="ml-1.5 text-xs tabular-nums">
                  {pack.resolvedFeatureCount ?? pack.featureKeys.length}
                </span>
              )}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="features">
          <PackFeaturesTab pack={pack} />
        </Tabs.Content>
        <Tabs.Content value="activations">
          <PackActivationsTab pack={pack} />
        </Tabs.Content>
      </Tabs.Root>
      <PackForm
        pack={editing}
        open={!!editing && editing.key === pack.key}
        onOpenChange={(open) => {
          if (!open) setEditing(undefined);
        }}
      />
    </div>
  );
}
