import { Pencil, Trash2, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { ReactNode } from 'react';

import { PermissionButton } from '@/components/shared/permission-button';

interface IntegrationCardProps {
  icon: LucideIcon;
  name: string;
  itemKey: string;
  badges: ReactNode;
  children: ReactNode;
  onEdit: () => void;
  onDelete: () => void;
}

export function IntegrationCard({
  icon: Icon,
  name,
  itemKey,
  badges,
  children,
  onEdit,
  onDelete,
}: IntegrationCardProps) {
  const { t } = useTranslation('common');
  return (
    <article
      aria-label={name}
      className="bg-card flex min-w-0 flex-col gap-4 rounded-xl border p-5 shadow-sm lg:flex-row lg:items-start lg:justify-between"
    >
      <div className="min-w-0 space-y-3 wrap-anywhere">
        <div className="flex flex-wrap items-center gap-2">
          <Icon aria-hidden="true" className="text-primary size-4 shrink-0" />
          <h2 className="font-semibold">{name}</h2>
          {badges}
        </div>
        <p className="text-muted-foreground font-mono text-xs">{itemKey}</p>
        {children}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <PermissionButton
          permission="settings.manage"
          type="button"
          variant="outline"
          size="sm"
          aria-label={t('actions.editNamed', { name })}
          onClick={onEdit}
        >
          <Pencil className="mr-2 size-4" />
          {t('actions.edit')}
        </PermissionButton>
        <PermissionButton
          permission="settings.manage"
          type="button"
          variant="outline"
          size="sm"
          aria-label={t('actions.deleteNamed', { name })}
          onClick={onDelete}
        >
          <Trash2 className="mr-2 size-4" />
          {t('actions.delete')}
        </PermissionButton>
      </div>
    </article>
  );
}
