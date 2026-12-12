import { MoreHorizontal, RefreshCw, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { ApiKeyCreatedDialog } from './api-key-created-dialog';

import type { ApiKey } from '@/api/types';

import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useDeadline } from '@/hooks/use-deadline';
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { useLocaleFormatters } from '@/hooks/use-locale-formatters';
import { usePermissions } from '@/hooks/use-permissions';
import { getVisibleErrorMessage } from '@/lib/display-error';
import { useRevokeApiKey, useRotateApiKey } from '@/mutations/api-key-mutations';

interface ApiKeyTableProps {
  apiKeys: ApiKey[];
}

type ApiKeyStatus = 'active' | 'expired' | 'revoked' | 'expiring_soon';

function useKeyStatus(key: ApiKey): ApiKeyStatus {
  const expiresAt = key.revoked ? null : key.expiresAt;
  const expired = useDeadline(expiresAt);
  const expiring = useDeadline(expiresAt, 30 * 24 * 60 * 60 * 1000);
  if (key.revoked) return 'revoked';
  if (expired) return 'expired';
  return expiring ? 'expiring_soon' : 'active';
}

function statusBadgeVariant(status: ApiKeyStatus) {
  switch (status) {
    case 'active':
      return 'success' as const;
    case 'expired':
      return 'destructive' as const;
    case 'revoked':
      return 'secondary' as const;
    case 'expiring_soon':
      return 'warning' as const;
  }
}

function ApiKeyDates({ value }: { value: ApiKey }) {
  const { formatDate, formatRelativeTime } = useLocaleFormatters();
  return (
    <>
      <td className="text-muted-foreground hidden px-4 py-3 lg:table-cell">
        {formatDate(value.createdAt)}
      </td>
      <td className="text-muted-foreground hidden px-4 py-3 lg:table-cell">
        {value.lastUsedAt ? formatRelativeTime(value.lastUsedAt) : '-'}
      </td>
      <td className="text-muted-foreground hidden px-4 py-3 sm:table-cell">
        {value.expiresAt ? formatDate(value.expiresAt) : '-'}
      </td>
    </>
  );
}

function ApiKeyRow({
  canManage,
  onRevoke,
  onRotate,
  t,
  value,
}: {
  canManage: boolean;
  onRevoke: (key: ApiKey) => void;
  onRotate: (key: ApiKey) => void;
  t: ReturnType<typeof useTranslation<'settings'>>['t'];
  value: ApiKey;
}) {
  const status = useKeyStatus(value);

  return (
    <tr className="border-b last:border-0">
      <td className="px-4 py-3">
        <p className="font-medium wrap-anywhere">{value.name}</p>
        <p className="text-muted-foreground text-xs">{value.prefix}...</p>
      </td>
      <td className="hidden px-4 py-3 sm:table-cell">
        <Badge variant="default">{t('apiKeys.typeAdmin')}</Badge>
      </td>
      <td className="hidden px-4 py-3 md:table-cell">
        <div className="flex flex-wrap gap-1">
          {value.permissions?.length > 0
            ? value.permissions.map((permission) => (
                <Badge key={permission} variant="secondary" className="text-xs">
                  {t(`apiKeys.perm.${permission}`)}
                </Badge>
              ))
            : '-'}
        </div>
      </td>
      <ApiKeyDates value={value} />
      <td className="px-4 py-3">
        <Badge variant={statusBadgeVariant(status)}>{t(`apiKeys.status.${status}`)}</Badge>
      </td>
      {canManage ? (
        <td className="px-4 py-3 text-right">
          {!value.revoked ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('apiKeys.actionsFor', {
                    name: value.name,
                    defaultValue: t('apiKeys.actions'),
                  })}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {status !== 'expired' ? (
                  <DropdownMenuItem onClick={() => onRotate(value)}>
                    <RefreshCw className="mr-2 h-4 w-4" />
                    {t('apiKeys.rotate')}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem className="text-destructive" onClick={() => onRevoke(value)}>
                  <XCircle className="mr-2 h-4 w-4" />
                  {t('apiKeys.revoke')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </td>
      ) : null}
    </tr>
  );
}

function ApiKeyTableHeader({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation('settings');
  return (
    <thead>
      <tr className="border-b bg-muted/50">
        <th className="px-4 py-3 text-left font-medium">{t('apiKeys.name')}</th>
        <th className="hidden px-4 py-3 text-left font-medium sm:table-cell">
          {t('apiKeys.type')}
        </th>
        <th className="hidden px-4 py-3 text-left font-medium md:table-cell">
          {t('apiKeys.permissions')}
        </th>
        <th className="hidden px-4 py-3 text-left font-medium lg:table-cell">
          {t('apiKeys.created')}
        </th>
        <th className="hidden px-4 py-3 text-left font-medium lg:table-cell">
          {t('apiKeys.lastUsed')}
        </th>
        <th className="hidden px-4 py-3 text-left font-medium sm:table-cell">
          {t('apiKeys.expires')}
        </th>
        <th className="px-4 py-3 text-left font-medium">{t('apiKeys.statusLabel')}</th>
        {canManage ? (
          <th className="px-4 py-3 text-right font-medium">{t('apiKeys.actions')}</th>
        ) : null}
      </tr>
    </thead>
  );
}

export function ApiKeyTable({ apiKeys }: ApiKeyTableProps) {
  const { t } = useTranslation('settings');
  const { can } = usePermissions();
  const revokeApiKey = useRevokeApiKey();
  const rotateApiKey = useRotateApiKey();
  const canManage = can('members.manage');

  const [action, setAction] = useState<{ id: string; kind: 'rotate' | 'revoke' } | null>(null);
  const target = apiKeys.find((key) => key.id === action?.id);
  const rotating = action?.kind === 'rotate';
  const expired = useDeadline(target?.expiresAt);
  const pending = revokeApiKey.isPending || rotateApiKey.isPending;
  const available = canManage && target && !target.revoked && !(rotating && expired);
  useSubmissionLoadingModal(pending, 'update');

  const confirm = () => {
    if (!available || pending) return;
    if (rotating) {
      rotateApiKey.mutate(target.id, {
        onError: (error) => toast.error(getVisibleErrorMessage(error, t('apiKeys.rotateError'))),
      });
    } else {
      revokeApiKey.mutate(target.id, {
        onSuccess: () => toast.success(t('apiKeys.revokeSuccess')),
        onError: (error) => toast.error(getVisibleErrorMessage(error, t('apiKeys.revokeError'))),
      });
    }
    setAction(null);
  };

  return (
    <>
      <div className="max-w-full overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <ApiKeyTableHeader canManage={canManage} />
          <tbody>
            {apiKeys.map((key) => (
              <ApiKeyRow
                key={key.id}
                canManage={canManage}
                onRevoke={({ id }) => setAction({ id, kind: 'revoke' })}
                onRotate={({ id }) => setAction({ id, kind: 'rotate' })}
                t={t}
                value={key}
              />
            ))}
          </tbody>
        </table>
      </div>

      {available ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setAction(null);
          }}
          title={t(rotating ? 'apiKeys.rotateConfirm.title' : 'apiKeys.revokeConfirm.title')}
          description={t(
            rotating ? 'apiKeys.rotateConfirm.description' : 'apiKeys.revokeConfirm.description',
            {
              name: [target.name, target.prefix].join(' · '),
            },
          )}
          variant="destructive"
          onConfirm={confirm}
          loading={pending}
        />
      ) : null}

      {canManage && rotateApiKey.data?.key ? (
        <ApiKeyCreatedDialog open rawKey={rotateApiKey.data.key} onDismiss={rotateApiKey.reset} />
      ) : null}
    </>
  );
}
