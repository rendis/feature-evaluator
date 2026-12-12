import { api } from './client';

import type { MemberRole } from './types';

export interface Workspace {
  id: string;
  key: string;
  name: string;
  description: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  archivedAt?: string | null;
  archivedBy?: string;
  membershipRole?: MemberRole;
  bootstrapAvailable?: boolean;
}

interface WorkspaceAccessResponse {
  data: Workspace[];
  canBootstrap: boolean;
}

export function chooseActiveWorkspace(
  workspaces: Workspace[],
  currentKey: string,
): Workspace | undefined {
  const active = workspaces.filter((workspace) => !workspace.archivedAt);
  return (
    active.find((workspace) => workspace.key === currentKey) ??
    active.find((workspace) => !!workspace.membershipRole) ??
    active[0]
  );
}

export interface CreateWorkspaceRequest {
  key: string;
  name: string;
  description?: string;
}

export interface UpdateWorkspaceRequest {
  expectedUpdatedAt?: string;
  name: string;
  description?: string;
}

const BASE = '/admin/workspaces';

export const workspacesApi = {
  access: (signal?: AbortSignal) =>
    api.get<WorkspaceAccessResponse>(`${BASE}?includeArchived=true`, signal),
  get: (key: string, signal?: AbortSignal) => api.get<Workspace>(`${BASE}/${key}`, signal),
  create: (data: CreateWorkspaceRequest) => api.post<Workspace>(BASE, data),
  update: (key: string, data: UpdateWorkspaceRequest) => api.put<Workspace>(`${BASE}/${key}`, data),
  archive: (key: string) => api.post<undefined>(`${BASE}/${key}/archive`),
  restore: (key: string) => api.post<undefined>(`${BASE}/${key}/restore`),
  remove: (key: string) => api.delete<undefined>(`${BASE}/${key}`),
};
