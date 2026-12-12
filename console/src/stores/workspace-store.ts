import { create } from 'zustand';

import { queryClient } from '@/config/query-client';
import { readPreference, writePreference } from '@/lib/preferences';

const STORAGE_KEY = 'fe-workspace';

function getInitialWorkspaceKey() {
  // Never let a corrupt preference break the first X-Workspace header.
  const saved = readPreference(STORAGE_KEY);
  return saved && /^[a-zA-Z0-9_-]{1,128}$/.test(saved) ? saved : '';
}

interface WorkspaceState {
  workspaceKey: string;
  workspaceGeneration: number;
  setWorkspace: (key: string) => void;
}

export const useWorkspaceStore = create<WorkspaceState>()((set, get) => ({
  workspaceKey: getInitialWorkspaceKey(),
  workspaceGeneration: 0,
  setWorkspace: (key) => {
    if (get().workspaceKey === key) return;
    writePreference(STORAGE_KEY, key || null);
    set((state) => ({ workspaceKey: key, workspaceGeneration: state.workspaceGeneration + 1 }));
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'workspaces' });
    queryClient.getMutationCache().clear();
  },
}));

/** Get the current workspace key (non-reactive, for use outside React). */
export function getWorkspaceKey(): string {
  return useWorkspaceStore.getState().workspaceKey;
}
