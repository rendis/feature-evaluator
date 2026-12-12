import { AppHeader } from './app-header';
import { AppSidebar } from './app-sidebar';

import type { ReactNode } from 'react';

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-dvh overflow-hidden bg-surface-canvas text-foreground">
      <AppSidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-surface-canvas">
        <AppHeader />
        <main id="app-content" className="relative min-w-0 flex-1 overflow-auto p-4 sm:p-6 xl:p-8">
          {children}
        </main>
      </div>
    </div>
  );
}
