import { create } from 'zustand';

import { readPreference, writePreference } from '@/lib/preferences';

const COLLAPSED_KEY = 'sidebar-collapsed';

interface SidebarState {
  open: boolean;
  collapsed: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  toggleCollapsed: () => void;
}

export const useSidebarStore = create<SidebarState>()((set) => ({
  open: false,
  collapsed: readPreference(COLLAPSED_KEY) === 'true',
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
  toggleCollapsed: () =>
    set((s) => {
      const next = !s.collapsed;
      writePreference(COLLAPSED_KEY, String(next));
      return { collapsed: next };
    }),
}));
