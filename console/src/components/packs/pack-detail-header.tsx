import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { PackToggle } from './pack-toggle';

import type { Pack } from '@/api/types';

import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { PermissionButton } from '@/components/shared/permission-button';
import { TierBadge } from '@/components/shared/tier-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useDeadline } from '@/hooks/use-deadline';
import { useLocaleFormatters } from '@/hooks/use-locale-formatters';
import { useDeletePack } from '@/mutations/pack-mutations';

interface PackDetailHeaderProps {
  pack: Pack;
  onEdit?: () => void;
}

function PackTrialBadge({ trialUntil }: { trialUntil: string }) {
  const { t } = useTranslation('packs');
  const { formatDateTime } = useLocaleFormatters();
  const isActive = !useDeadline(trialUntil);

  if (isActive) {
    return (
      <Badge
        variant="outline"
        className="border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300"
      >
        {t('trialActive', { date: formatDateTime(trialUntil) })}
      </Badge>
    );
  }

  return (
    <Badge variant="outline" className="text-muted-foreground">
      {t('trialExpired')}
    </Badge>
  );
}

function PackInheritsBadges({ pack }: { pack: Pack }) {
  const { t } = useTranslation('packs');

  if (!pack.inheritsFrom || pack.inheritsFrom.length === 0) {
    return null;
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="text-muted-foreground text-xs">{t('inheritsFromLabel')}:</span>
      {pack.inheritsFrom.map((key) => (
        <Link
          key={key}
          to="/settings/packs/$packKey"
          params={{ packKey: key }}
          className="font-mono text-xs text-primary hover:underline wrap-anywhere"
        >
          {key}
        </Link>
      ))}
    </div>
  );
}

export function PackDetailHeader({ pack, onEdit }: PackDetailHeaderProps) {
  const { t } = useTranslation('packs');
  const navigate = useNavigate();
  const deletePack = useDeletePack();
  const [deleteOpen, setDeleteOpen] = useState(false);

  const handleDelete = () => {
    deletePack.mutate(pack.key, {
      onSuccess: () => {
        toast.success(t('delete.success'));
        void navigate({ to: '/settings/packs' });
      },
      onError: () => toast.error(t('delete.error')),
    });
  };

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-2">
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('actions.back', { ns: 'common' })}
            onClick={() => navigate({ to: '/settings/packs' })}
          >
            <ArrowLeft className="size-4" />
          </Button>
          <div className="min-w-0 wrap-anywhere">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-bold tracking-tight">{pack.name}</h1>
              <PackToggle packKey={pack.key} enabled={pack.enabled} />
              {pack.tier && <TierBadge tier={pack.tier} />}
            </div>
            <p className="text-muted-foreground mt-1 font-mono text-sm">{pack.key}</p>
            {pack.description && (
              <p className="text-muted-foreground mt-2 text-sm">{pack.description}</p>
            )}
            <PackInheritsBadges pack={pack} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pack.trialUntil && <PackTrialBadge trialUntil={pack.trialUntil} />}
          <PermissionButton permission="packs.write" variant="outline" size="sm" onClick={onEdit}>
            <Pencil className="size-3.5" />
            {t('edit')}
          </PermissionButton>
          <PermissionButton
            permission="packs.write"
            variant="outline"
            size="sm"
            className="text-destructive"
            aria-label={t('delete.title')}
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 className="size-3.5" />
          </PermissionButton>
        </div>
      </div>
      {!pack.enabled && (
        <p className="bg-muted rounded-lg px-4 py-3 text-sm">{t('inactiveNotice')}</p>
      )}

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('delete.title')}
        description={t('delete.description', { key: pack.key })}
        variant="destructive"
        onConfirm={handleDelete}
        loading={deletePack.isPending}
      />
    </>
  );
}
