import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, Calendar, Package, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { FeatureStatusBadge } from './feature-status-badge';
import { FeatureToggle } from './feature-toggle';

import type { Feature } from '@/api/types';

import { ScheduleDialog } from '@/components/schedules/schedule-dialog';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { PermissionButton } from '@/components/shared/permission-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useLocaleFormatters } from '@/hooks/use-locale-formatters';
import { usePermissions } from '@/hooks/use-permissions';
import { useDeleteFeature } from '@/mutations/feature-mutations';

interface FeatureDetailHeaderProps {
  feature: Feature;
}

function ScheduleInfo({ feature }: { feature: Feature }) {
  const { t } = useTranslation('features');
  const { formatDateTime } = useLocaleFormatters();
  const activeFromDisplay = feature.activeFrom ? formatDateTime(feature.activeFrom) : null;
  const activeUntilDisplay = feature.activeUntil ? formatDateTime(feature.activeUntil) : null;
  const hasSchedule = activeFromDisplay || activeUntilDisplay;
  const hasEnvironments = feature.environments && feature.environments.length > 0;

  return (
    <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {hasSchedule ? (
        <>
          {activeFromDisplay ? (
            <span>
              {t('fields.activeFrom')}: {activeFromDisplay}
            </span>
          ) : null}
          {activeUntilDisplay ? (
            <span>
              {t('fields.activeUntil')}: {activeUntilDisplay}
            </span>
          ) : null}
        </>
      ) : (
        <span>{t('schedule.alwaysActive')}</span>
      )}
      <span aria-hidden="true" className="text-muted-foreground/60">
        ·
      </span>
      {hasEnvironments ? (
        <span className="flex flex-wrap items-center gap-1">
          {t('fields.environments')}:
          {(feature.environments ?? []).map((env) => (
            <Badge key={env} variant="secondary" className="text-xs">
              {env}
            </Badge>
          ))}
        </span>
      ) : (
        <span>{t('environments.all')}</span>
      )}
    </div>
  );
}

function FeatureHeaderInfo({ feature }: FeatureDetailHeaderProps) {
  const { t } = useTranslation('features');
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-content-strong text-2xl font-bold tracking-tight wrap-anywhere">
          {feature.name}
        </h1>
        <FeatureToggle featureKey={feature.key} enabled={feature.enabled} />
        <FeatureStatusBadge feature={feature} />
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <code className="text-muted-foreground wrap-anywhere text-sm">{feature.key}</code>
        <Badge variant="secondary">{t(`valueTypes.${feature.valueType}`)}</Badge>
        {feature.packs?.map((pack) => (
          <Link key={pack.key} to="/settings/packs/$packKey" params={{ packKey: pack.key }}>
            <Badge variant="outline" className="hover:bg-muted gap-1">
              <Package className="size-3" />
              {pack.name}
            </Badge>
          </Link>
        ))}
      </div>
    </div>
  );
}

function FeatureHeaderTabs({ featureKey }: { featureKey: string }) {
  const { t } = useTranslation('features');
  const { can } = usePermissions();
  const tab =
    'border-b-2 border-transparent px-1 pb-2.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-primary';
  return (
    <div className="flex flex-wrap gap-4 border-b border-border sm:gap-6">
      <Link
        to="/features/$featureKey"
        params={{ featureKey }}
        activeOptions={{ exact: true }}
        className={tab}
      >
        {t('detail.tabs.summary')}
      </Link>
      {can('audit.read') && (
        <Link to="/features/$featureKey/observability" params={{ featureKey }} className={tab}>
          {t('detail.tabs.observability')}
        </Link>
      )}
    </div>
  );
}

export function FeatureDetailHeader({ feature }: FeatureDetailHeaderProps) {
  const { t } = useTranslation(['features', 'schedules']);
  const navigate = useNavigate();
  const deleteFeature = useDeleteFeature();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);

  const handleDelete = () => {
    deleteFeature.mutate(feature.key, {
      onSuccess: () => {
        toast.success(t('delete.success'));
        void navigate({ to: '/features' });
      },
      onError: () => toast.error(t('delete.error')),
    });
  };

  return (
    <>
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="-ml-2 size-9 shrink-0"
              aria-label={t('actions.back', { ns: 'common' })}
              onClick={() => navigate({ to: '/features' })}
            >
              <ArrowLeft className="size-4" />
            </Button>
            <FeatureHeaderInfo feature={feature} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PermissionButton
              permission="features.write"
              variant="outline"
              size="sm"
              onClick={() => setScheduleOpen(true)}
            >
              <Calendar />
              {t('scheduleChange', { ns: 'schedules' })}
            </PermissionButton>
            <PermissionButton
              permission="features.write"
              variant="outline"
              size="sm"
              onClick={() =>
                navigate({ to: '/features/$featureKey/edit', params: { featureKey: feature.key } })
              }
            >
              <Pencil />
              {t('actions.edit', { ns: 'common' })}
            </PermissionButton>
            <PermissionButton
              permission="features.write"
              variant="outline"
              size="icon"
              className="text-destructive size-9"
              aria-label={t('delete.title')}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 />
            </PermissionButton>
          </div>
        </div>
        <ScheduleInfo feature={feature} />
        <FeatureHeaderTabs featureKey={feature.key} />
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('delete.title', { ns: 'features' })}
        description={t('delete.description', { ns: 'features', key: feature.key })}
        variant="destructive"
        onConfirm={handleDelete}
        loading={deleteFeature.isPending}
      />
      <ScheduleDialog feature={feature} open={scheduleOpen} onOpenChange={setScheduleOpen} />
    </>
  );
}
