import { useQueryClient } from '@tanstack/react-query';

import { useWorkspaceMutation } from './workspace-mutation';

import type { CreateWorkspaceRequest, UpdateWorkspaceRequest } from '@/api/workspaces';

import { ApiClientError } from '@/api/client';
import { workspacesApi } from '@/api/workspaces';
import { workspaceQueries } from '@/queries/workspace-queries';

export function useCreateWorkspace() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: CreateWorkspaceRequest) => workspacesApi.create(data),
    onSuccess: () => qc.invalidateQueries({ queryKey: workspaceQueries.all() }),
  });
}

export function useUpdateWorkspace(key: string) {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: UpdateWorkspaceRequest) => workspacesApi.update(key, data),
    onError: (error) => {
      if (error instanceof ApiClientError && error.status === 409) {
        return qc.invalidateQueries({ queryKey: workspaceQueries.all() });
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: workspaceQueries.all() }),
  });
}

export function useDeleteWorkspace() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (key: string) => workspacesApi.remove(key),
    onSuccess: () => qc.invalidateQueries({ queryKey: workspaceQueries.all() }),
  });
}

export function useArchiveWorkspace() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (key: string) => workspacesApi.archive(key),
    onSuccess: () => qc.invalidateQueries({ queryKey: workspaceQueries.all() }),
  });
}

export function useRestoreWorkspace() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (key: string) => workspacesApi.restore(key),
    onSuccess: () => qc.invalidateQueries({ queryKey: workspaceQueries.all() }),
  });
}
