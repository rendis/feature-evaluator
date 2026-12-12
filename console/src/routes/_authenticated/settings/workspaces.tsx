import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Archive, Building2, Pencil, Plus, RotateCcw } from 'lucide-react';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import type { Workspace } from '@/api/workspaces';

import { chooseActiveWorkspace } from '@/api/workspaces';
import { EmptyState } from '@/components/shared/empty-state';
import { ApiErrorState } from '@/components/shared/error-state';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { PageHeader } from '@/components/shared/page-header';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { WorkspaceFormButton } from '@/components/workspaces/workspace-form-dialog';
import { usePermissions } from '@/hooks/use-permissions';
import { useArchiveWorkspace, useRestoreWorkspace } from '@/mutations/workspace-mutations';
import { workspaceQueries } from '@/queries/workspace-queries';
import { useWorkspaceStore } from '@/stores/workspace-store';

export const Route = createFileRoute('/_authenticated/settings/workspaces')({
  component: WorkspacesPage,
  pendingComponent: () => <LoadingSkeleton rows={5} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function WorkspaceCard({
  workspace,
  current,
  children,
}: {
  workspace: Workspace;
  current?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation('workspaces');
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border p-4">
      <div className="min-w-0 flex-1 basis-64 wrap-anywhere">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 font-medium">{workspace.name}</span>
          <Badge variant="outline" className="min-w-0 font-mono text-xs">
            {workspace.key}
          </Badge>
          {current && <Badge variant="success">{t('current')}</Badge>}
        </div>
        {workspace.description && (
          <p className="text-muted-foreground mt-1 text-sm">{workspace.description}</p>
        )}
      </div>
      {children}
    </div>
  );
}

function WorkspaceSection({
  archived = false,
  children,
}: {
  archived?: boolean;
  children: ReactNode[];
}) {
  const { t } = useTranslation('workspaces');
  return (
    <section className="min-w-0 space-y-2">
      <h2 className="text-lg font-semibold">
        {t(archived ? 'sections.archived' : 'sections.active')}
      </h2>
      {children.length ? (
        children
      ) : (
        <EmptyState
          title={t(archived ? 'empty.archivedTitle' : 'empty.activeTitle')}
          description={t(archived ? 'empty.archivedDescription' : 'empty.activeDescription')}
        />
      )}
    </section>
  );
}

function WorkspaceActions({
  workspace,
  pending,
  archive,
}: {
  workspace: Workspace;
  pending: boolean;
  archive: (key: string) => void;
}) {
  const { t } = useTranslation('workspaces');
  const target = { name: workspace.name, key: workspace.key };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <WorkspaceFormButton workspace={workspace}>
        <Button variant="outline" size="sm" aria-label={t('edit.label', target)} disabled={pending}>
          <Pencil className="size-4" />
          {t('edit.action')}
        </Button>
      </WorkspaceFormButton>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive"
            aria-label={t('archive.label', target)}
            disabled={pending}
          >
            <Archive className="size-4" />
            {t('archive.action')}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('archive.title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('archive.description', target)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('actions.cancel', { ns: 'common' })}</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={() => archive(workspace.key)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t('archive.action')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function useWorkspaceActions(workspaces: Workspace[], currentKey: string) {
  const { t } = useTranslation('workspaces');
  const archiveWorkspace = useArchiveWorkspace();
  const restoreWorkspace = useRestoreWorkspace();
  const setWorkspace = useWorkspaceStore((s) => s.setWorkspace);
  const pending = archiveWorkspace.isPending || restoreWorkspace.isPending;

  const archive = (key: string) => {
    if (pending) return;
    archiveWorkspace.mutate(key, {
      onSuccess: () => {
        toast.success(t('archive.success'));
        if (key === currentKey) {
          const remaining = workspaces.filter((workspace) => workspace.key !== key);
          setWorkspace(chooseActiveWorkspace(remaining, '')?.key ?? '');
        }
      },
      onError: () => toast.error(t('archive.error')),
    });
  };

  const restore = (key: string) => {
    if (pending) return;
    restoreWorkspace.mutate(key, {
      onSuccess: () => {
        setWorkspace(key);
        toast.success(t('restore.success'));
      },
      onError: () => toast.error(t('restore.error')),
    });
  };

  return { archive, restore, pending };
}

function WorkspacesPage() {
  const { t } = useTranslation('workspaces');
  const { can } = usePermissions();
  const currentIsOwner = can('ownership.transfer');
  const currentKey = useWorkspaceStore((s) => s.workspaceKey);
  const {
    data: { data: workspaces },
  } = useSuspenseQuery(workspaceQueries.access());
  const { archive, restore, pending } = useWorkspaceActions(workspaces, currentKey);
  const active = workspaces.filter((workspace) => !workspace.archivedAt);
  const archived = workspaces.filter((workspace) => workspace.archivedAt);

  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          currentIsOwner && (
            <WorkspaceFormButton>
              <Button disabled={pending}>
                <Plus className="size-4" />
                {t('create')}
              </Button>
            </WorkspaceFormButton>
          )
        }
      />
      {workspaces.length === 0 ? (
        <EmptyState
          icon={<Building2 className="size-10" />}
          title={t('empty.title')}
          description={t('empty.description')}
        />
      ) : (
        <>
          <WorkspaceSection>
            {active.map((workspace) => {
              const current = workspace.key === currentKey;
              const owner = current ? currentIsOwner : workspace.membershipRole === 'owner';
              return (
                <WorkspaceCard key={workspace.key} current={current} workspace={workspace}>
                  {owner && (
                    <WorkspaceActions workspace={workspace} archive={archive} pending={pending} />
                  )}
                </WorkspaceCard>
              );
            })}
          </WorkspaceSection>
          <WorkspaceSection archived>
            {archived.map((workspace) => (
              <WorkspaceCard key={workspace.key} workspace={workspace}>
                {(workspace.membershipRole === 'owner' || workspace.bootstrapAvailable) && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    aria-label={t('restore.label', { name: workspace.name, key: workspace.key })}
                    onClick={() => restore(workspace.key)}
                  >
                    <RotateCcw className="size-4" />
                    {t('restore.action')}
                  </Button>
                )}
              </WorkspaceCard>
            ))}
          </WorkspaceSection>
        </>
      )}
    </div>
  );
}
