import { useSuspenseQuery } from '@tanstack/react-query';
import { Copy, Search, Zap } from 'lucide-react';
import { useDeferredValue, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { ActivateDialog } from './activate-dialog';

import type { Pack, PackActivation, TargetType } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { EmptyState } from '@/components/shared/empty-state';
import { ListPagination } from '@/components/shared/list-pagination';
import { PermissionButton } from '@/components/shared/permission-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useDeadline } from '@/hooks/use-deadline';
import { useDebounce } from '@/hooks/use-debounce';
import { useLocaleFormatters } from '@/hooks/use-locale-formatters';
import { usePermissions } from '@/hooks/use-permissions';
import { useDeactivatePack } from '@/mutations/pack-mutations';
import { packQueries } from '@/queries/pack-queries';

interface PackActivationsTabProps {
  pack: Pack;
}

function targetBadgeVariant(type: TargetType) {
  switch (type) {
    case 'tenant':
      return 'default' as const;
    case 'campus':
      return 'secondary' as const;
    case 'program':
      return 'outline' as const;
  }
}

// Keep visually similar targets distinguishable in both the list and the confirmation.
function displayTarget(id: string) {
  return id.trim() === id ? id : JSON.stringify(id);
}

function ActivationRow({
  activation,
  onDeactivate,
  enabled,
}: {
  activation: PackActivation;
  enabled: boolean;
  onDeactivate?: (activation: PackActivation) => void;
}) {
  const { t } = useTranslation('packs');
  const { formatDateTime } = useLocaleFormatters();
  const expired = useDeadline(activation.expiresAt);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="min-w-0 flex-1 basis-40 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={targetBadgeVariant(activation.targetType)}>
            {t(`targetTypes.${activation.targetType}`)}
          </Badge>
          <code className="wrap-anywhere whitespace-break-spaces text-sm font-semibold">
            {displayTarget(activation.targetId)}
          </code>
          {expired ? (
            <Badge variant="warning">{t('activations.expired')}</Badge>
          ) : (
            !enabled && <Badge variant="secondary">{t('disabled')}</Badge>
          )}
        </div>
        <p className="text-muted-foreground wrap-anywhere text-xs">
          {t('activations.activated')} · {formatDateTime(activation.activatedAt)} ·{' '}
          {activation.activatedBy}
        </p>
        <div className="flex flex-wrap items-center gap-x-2 text-sm">
          <p>
            {t('activations.expires')} ·{' '}
            {activation.expiresAt ? formatDateTime(activation.expiresAt) : t('activations.never')}
          </p>
          <AssignmentId activation={activation} />
        </div>
      </div>
      {onDeactivate && (
        <Button
          variant="outline"
          size="sm"
          className="text-destructive"
          onClick={() => onDeactivate(activation)}
        >
          {expired ? t('actions.remove', { ns: 'common' }) : t('activations.deactivate')}
        </Button>
      )}
    </li>
  );
}

function AssignmentId({ activation }: { activation: PackActivation }) {
  const { t } = useTranslation('packs');
  const [showFallback, setShowFallback] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const target = {
    type: t(`targetTypes.${activation.targetType}`),
    target: displayTarget(activation.targetId),
  };

  useEffect(() => {
    if (showFallback) field.current?.focus();
  }, [showFallback]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(activation.id);
      setShowFallback(false);
      toast.success(t('activations.copyIdSuccess'));
    } catch {
      setShowFallback(true);
      field.current?.focus();
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={t('activations.copyId', target)}
        onClick={() => void copy()}
      >
        <Copy aria-hidden="true" className="size-3.5" />
        {t('activations.idButton')}
      </Button>
      {showFallback && (
        <div className="min-w-0 basis-full space-y-1">
          <Input
            ref={field}
            readOnly
            aria-label={t('activations.assignmentId', target)}
            value={activation.id}
            className="font-mono"
            onFocus={(event) => event.currentTarget.select()}
          />
          <p role="alert" className="text-muted-foreground text-xs">
            {t('activations.copyIdFailed')}
          </p>
        </div>
      )}
    </>
  );
}

export function PackActivationsTab({ pack }: PackActivationsTabProps) {
  const { t } = useTranslation('packs');
  const { can } = usePermissions();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const querySearch = useDeferredValue(useDebounce(search.trim(), 250));
  const queryPage = useDeferredValue(page);
  const {
    data: { data: activations, pagination },
  } = useSuspenseQuery(
    packQueries.activations(pack.key, { page: queryPage, pageSize: 20, search: querySearch }),
  );
  const [activateOpen, setActivateOpen] = useState(false);
  const [target, setTarget] = useState<PackActivation>();
  const canWrite = can('packs.write');
  const filtered = queryPage > 1 || !!querySearch;
  const reset = () => {
    setSearch('');
    setPage(1);
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-40 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label={t('activations.search')}
            placeholder={t('activations.search')}
            className="pl-9"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <PermissionButton permission="packs.write" size="sm" onClick={() => setActivateOpen(true)}>
          <Zap className="size-4" />
          {t('activations.activate')}
        </PermissionButton>
      </div>
      {activations.length === 0 ? (
        <EmptyActivations filtered={filtered} reset={reset} />
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {activations.map((a) => (
            <ActivationRow
              key={a.id}
              activation={a}
              enabled={pack.enabled}
              onDeactivate={canWrite ? setTarget : undefined}
            />
          ))}
        </ul>
      )}
      <ListPagination
        page={pagination.page}
        totalPages={pagination.totalPages}
        onPageChange={setPage}
      />
      <ActivateDialog
        open={activateOpen}
        onOpenChange={setActivateOpen}
        packKey={pack.key}
        onSuccess={reset}
      />
      {canWrite && (
        <DeactivateDialog
          target={target}
          pack={pack}
          onClose={() => setTarget(undefined)}
          onRemoved={() => {
            if (activations.length === 1 && page > 1) setPage(page - 1);
          }}
        />
      )}
    </div>
  );
}

function DeactivateDialog({
  target,
  pack,
  onClose,
  onRemoved,
}: {
  target?: PackActivation;
  pack: Pack;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const { t } = useTranslation('packs');
  // The confirmation closes immediately. Keep the mutation observer until the request settles.
  const deactivate = useDeactivatePack();
  if (!target) return null;

  const handleDeactivate = () => {
    if (deactivate.isPending) return;
    deactivate.mutate(
      {
        key: pack.key,
        data: { targetType: target.targetType, targetId: target.targetId, expectedId: target.id },
      },
      {
        onSuccess: () => {
          onRemoved();
          toast.success(t('activations.deactivateSuccess'));
        },
        onError: (err) => {
          if (
            err instanceof ApiClientError &&
            (err.status === 409 || err.messageKey === 'error.packActivationNotFound')
          ) {
            toast.error(t('activations.stale'));
          } else toast.error(t('activations.deactivateError'));
        },
      },
    );
  };
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('activations.deactivateConfirm.title')}
      description={t('activations.deactivateConfirm.description', {
        pack: pack.name,
        type: t(`targetTypes.${target.targetType}`),
        target: displayTarget(target.targetId),
      })}
      variant="destructive"
      confirmLabel={t('actions.confirm', { ns: 'common' })}
      onConfirm={handleDeactivate}
      loading={deactivate.isPending}
    />
  );
}

function EmptyActivations({ filtered, reset }: { filtered: boolean; reset: () => void }) {
  const { t } = useTranslation('packs');
  return (
    <EmptyState
      icon={<Zap className="size-10" />}
      title={filtered ? t('empty.noMatches', { ns: 'common' }) : t('activations.empty.title')}
      description={
        filtered ? t('empty.hint', { ns: 'common' }) : t('activations.empty.description')
      }
      action={
        filtered && (
          <Button variant="outline" onClick={reset}>
            {t('actions.clearFilters', { ns: 'common' })}
          </Button>
        )
      }
    />
  );
}
