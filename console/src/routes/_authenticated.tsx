import { useQuery } from '@tanstack/react-query';
import { Navigate, Outlet, createFileRoute } from '@tanstack/react-router';
import { useEffect } from 'react';

import { chooseActiveWorkspace, type Workspace } from '@/api/workspaces';
import { AuthGuard } from '@/auth/auth-guard';
import { AppShell } from '@/components/layout/app-shell';
import { ApiErrorState } from '@/components/shared/error-state';
import { FullScreenSpinner } from '@/components/shared/full-screen-spinner';
import { WorkspaceOnboarding } from '@/components/workspaces/workspace-onboarding';
import { useAuth } from '@/hooks/use-auth';
import { workspaceQueries } from '@/queries/workspace-queries';
import { useWorkspaceStore } from '@/stores/workspace-store';

export const Route = createFileRoute('/_authenticated')({
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  return (
    <AuthGuard>
      <WorkspaceLayout />
    </AuthGuard>
  );
}

function canRestore(workspace: Workspace) {
  return (
    workspace.archivedAt && (workspace.membershipRole === 'owner' || workspace.bootstrapAvailable)
  );
}

function WorkspaceLayout() {
  const { member, isMemberLoading, memberError, retryMember } = useAuth();
  const { workspaceKey, setWorkspace } = useWorkspaceStore();
  const { data: access, error, refetch } = useQuery(workspaceQueries.access());

  const workspaces = access?.data ?? [];
  const selectedKey = chooseActiveWorkspace(workspaces, workspaceKey)?.key ?? '';
  const archivedWorkspaces = workspaces.filter(canRestore);

  useEffect(() => {
    if (access && selectedKey !== workspaceKey) setWorkspace(selectedKey);
  }, [access, selectedKey, setWorkspace, workspaceKey]);

  if (!access) {
    return error ? (
      <ApiErrorState error={error} onRetry={() => void refetch()} />
    ) : (
      <FullScreenSpinner />
    );
  }
  if (selectedKey !== workspaceKey || isMemberLoading) {
    return <FullScreenSpinner />;
  }

  if (!selectedKey && (access.canBootstrap || archivedWorkspaces.length > 0)) {
    return (
      <WorkspaceOnboarding
        archivedWorkspaces={archivedWorkspaces}
        canCreate={access.canBootstrap}
      />
    );
  }

  if (!member) {
    return selectedKey && memberError ? (
      <ApiErrorState error={memberError} onRetry={retryMember} />
    ) : (
      <Navigate to="/auth/access-denied" replace />
    );
  }

  return (
    <AppShell>
      <Outlet key={workspaceKey} />
    </AppShell>
  );
}
