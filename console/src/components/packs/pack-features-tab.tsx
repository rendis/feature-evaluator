import { useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Package, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import type { FeatureSummary, Pack } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { buildPackUpdate, MAX_PACK_FEATURES } from '@/api/packs';
import { FeatureStatusBadge } from '@/components/features/feature-status-badge';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { EmptyState } from '@/components/shared/empty-state';
import { PermissionButton } from '@/components/shared/permission-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { usePermissions } from '@/hooks/use-permissions';
import { useUpdatePack } from '@/mutations/pack-mutations';
import { featureQueries } from '@/queries/feature-queries';

interface PackFeaturesTabProps {
  pack: Pack;
}

function updatePackFeatures(
  pack: Pack,
  featureKeys: string[],
  updatePack: ReturnType<typeof useUpdatePack>,
  handlers: { onSuccess: () => void; onError: (error: unknown) => void },
) {
  updatePack.mutate({ key: pack.key, data: buildPackUpdate(pack, { featureKeys }) }, handlers);
}

function featureRows(catalog: FeatureSummary[], keys: string[]) {
  const included = new Set(keys);
  return catalog.filter(({ key }) => included.has(key));
}

function PackFeaturesGrid({
  features,
  onRemove,
}: {
  features: FeatureSummary[];
  onRemove?: (feature: FeatureSummary) => void;
}) {
  const { t } = useTranslation(['packs', 'features']);
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {features.map((feature) => (
        <div key={feature.key} className="bg-card rounded-xl border p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 wrap-anywhere">
              <Link
                to="/features/$featureKey"
                params={{ featureKey: feature.key }}
                className="font-semibold hover:text-primary"
              >
                {feature.name}
              </Link>
              <p className="text-muted-foreground mt-0.5 font-mono text-xs">{feature.key}</p>
            </div>
            {onRemove && (
              <PermissionButton
                permission="packs.write"
                aria-label={t('form.remove', { key: feature.key })}
                variant="ghost"
                size="icon"
                className="-mr-1 -mt-1 size-8 text-muted-foreground hover:text-destructive"
                onClick={() => onRemove(feature)}
              >
                <X className="size-4" />
              </PermissionButton>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <FeatureStatusBadge feature={feature} />
            <Badge variant="outline">
              {t(`valueTypes.${feature.valueType}`, { ns: 'features' })}
            </Badge>
          </div>
        </div>
      ))}
    </div>
  );
}

function featureError(
  error: unknown,
  t: ReturnType<typeof useTranslation<'packs'>>['t'],
  fallback: string,
) {
  return error instanceof ApiClientError && error.messageKey === 'error.packVersionConflict'
    ? t('form.conflict')
    : fallback;
}

function AddFeaturesResults({
  available,
  selected,
  limit,
  onToggle,
}: {
  available: FeatureSummary[];
  selected: string[];
  limit: number;
  onToggle: (key: string) => void;
}) {
  const { t } = useTranslation(['packs', 'features']);

  return (
    <div className="max-h-[42dvh] space-y-1 overflow-y-auto">
      {available.length === 0 ? (
        <p className="text-muted-foreground py-8 text-center text-sm">
          {t('features.addDialog.noResults')}
        </p>
      ) : (
        available.map((feature) => (
          <label
            key={feature.key}
            className="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 hover:bg-muted"
          >
            <input
              type="checkbox"
              checked={selected.includes(feature.key)}
              disabled={selected.length >= limit && !selected.includes(feature.key)}
              onChange={() => onToggle(feature.key)}
              className="accent-primary"
            />
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p className="text-sm font-medium">{feature.name}</p>
              <p className="text-muted-foreground font-mono text-xs">{feature.key}</p>
            </div>
            <Badge variant="outline" className="text-xs">
              {t(`valueTypes.${feature.valueType}`, { ns: 'features' })}
            </Badge>
          </label>
        ))
      )}
    </div>
  );
}

function AddFeaturesDialogActions({
  disabled,
  onCancel,
  onConfirm,
  selectedCount,
}: {
  disabled: boolean;
  onCancel?: () => void;
  onConfirm: () => void;
  selectedCount: number;
}) {
  const { t } = useTranslation('packs');

  return (
    <DialogFooter>
      <Button variant="outline" onClick={onCancel} disabled={!onCancel}>
        {t('actions.cancel', { ns: 'common' })}
      </Button>
      <Button onClick={onConfirm} disabled={disabled}>
        {t('features.addDialog.confirm', { count: selectedCount })}
      </Button>
    </DialogFooter>
  );
}

function AddFeaturesDialog({
  allFeatures,
  onClose,
  pack,
}: {
  allFeatures: FeatureSummary[];
  onClose: () => void;
  pack: Pack;
}) {
  const { t } = useTranslation('packs');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const updatePack = useUpdatePack();
  const close = updatePack.isPending ? undefined : onClose;
  const selectedKeys = new Set(pack.featureKeys);
  const query = search.trim().toLowerCase();
  const available = allFeatures.filter(
    ({ key, name }) =>
      !selectedKeys.has(key) && (key.includes(query) || name.toLowerCase().includes(query)),
  );
  const limit = MAX_PACK_FEATURES - pack.featureKeys.length;
  useSubmissionLoadingModal(updatePack.isPending, 'update');

  const toggleFeature = (key: string) => {
    setSelected((previous) =>
      previous.includes(key)
        ? previous.filter((currentKey) => currentKey !== key)
        : [...previous, key],
    );
  };
  const handleAdd = () => {
    if (!selected.length || selected.length > limit || updatePack.isPending) return;
    updatePackFeatures(pack, [...pack.featureKeys, ...selected], updatePack, {
      onSuccess: () => {
        onClose();
        toast.success(t('features.addSuccess'));
      },
      onError: (error) => toast.error(featureError(error, t, t('features.addError'))),
    });
  };

  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('features.addDialog.title')}</DialogTitle>
          <DialogDescription>
            {t('features.addDialog.capacity', { count: limit })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Input
            aria-label={t('features.addDialog.search')}
            placeholder={t('features.addDialog.search')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {selected.length > 0 ? (
            <p className="text-muted-foreground text-sm">
              {t('features.addDialog.selected', { count: selected.length })}
            </p>
          ) : null}
          <AddFeaturesResults
            limit={limit}
            available={available}
            selected={selected}
            onToggle={toggleFeature}
          />
        </div>
        <AddFeaturesDialogActions
          disabled={selected.length === 0 || updatePack.isPending}
          onCancel={close}
          onConfirm={handleAdd}
          selectedCount={selected.length}
        />
      </DialogContent>
    </Dialog>
  );
}

export function PackFeaturesTab({ pack }: PackFeaturesTabProps) {
  const { t } = useTranslation('packs');
  const { can } = usePermissions();
  const canWrite = can('packs.write');
  const [adding, setAdding] = useState<Pack>();
  const [removing, setRemoving] = useState<{ pack: Pack; feature: FeatureSummary }>();
  const { data: allFeatures } = useSuspenseQuery(featureQueries.catalog());
  const direct = featureRows(allFeatures, pack.featureKeys);
  const inherited = featureRows(allFeatures, pack.inheritedFeatureKeys ?? []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">
          {t('features.direct', { count: direct.length })}
        </h2>
        <PermissionButton
          permission="packs.write"
          size="sm"
          disabled={pack.featureKeys.length >= MAX_PACK_FEATURES}
          onClick={() => setAdding(pack)}
        >
          <Plus className="size-4" />
          {t('features.add')}
        </PermissionButton>
      </div>
      {pack.enabled && direct.length + inherited.length > 0 && (
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {t('features.ruleHelp', { key: pack.key })}
        </p>
      )}
      {direct.length > 0 && (
        <PackFeaturesGrid
          features={direct}
          onRemove={(feature) => setRemoving({ pack, feature })}
        />
      )}
      {direct.length === 0 && inherited.length === 0 && (
        <EmptyState
          icon={<Package className="size-10" />}
          title={t('features.empty.title')}
          description={t('features.empty.description')}
        />
      )}
      {inherited.length > 0 && (
        <>
          <div className="space-y-1 pt-2">
            <h2 className="text-base font-semibold">
              {t('features.inherited', { count: inherited.length })}
            </h2>
            <p className="text-muted-foreground text-sm">{t('features.inheritanceHelp')}</p>
          </div>
          <PackFeaturesGrid features={inherited} />
        </>
      )}
      {adding && canWrite && (
        <AddFeaturesDialog
          onClose={() => setAdding(undefined)}
          pack={adding}
          allFeatures={allFeatures}
        />
      )}
      {canWrite && (
        <RemoveFeatureDialog removing={removing} onClose={() => setRemoving(undefined)} />
      )}
    </div>
  );
}

function RemoveFeatureDialog({
  removing,
  onClose,
}: {
  removing?: { pack: Pack; feature: FeatureSummary };
  onClose: () => void;
}) {
  const { t } = useTranslation('packs');
  const updatePack = useUpdatePack();
  useSubmissionLoadingModal(updatePack.isPending, 'update');

  if (!removing) return null;
  const { pack, feature } = removing;
  const handleRemoveFeature = () => {
    if (updatePack.isPending) return;
    updatePackFeatures(
      pack,
      pack.featureKeys.filter((key) => key !== feature.key),
      updatePack,
      {
        onSuccess: () => {
          onClose();
          toast.success(t('features.removeSuccess'));
        },
        onError: (error) => toast.error(featureError(error, t, t('features.removeError'))),
      },
    );
  };

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('features.removeConfirm.title')}
      description={t('features.removeConfirm.description', { key: feature.key })}
      variant="destructive"
      confirmLabel={t('features.removeConfirm.confirm')}
      onConfirm={handleRemoveFeature}
      loading={updatePack.isPending}
    />
  );
}
