import { useNavigate } from '@tanstack/react-router';
import { Menu } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { LanguageToggle } from './language-toggle';
import { ThemeToggle } from './theme-toggle';
import { UserMenu } from './user-menu';
import { WorkspaceSelector } from './workspace-selector';

import { Button } from '@/components/ui/button';
import { useMobile } from '@/hooks/use-mobile';
import { useSidebarStore } from '@/stores/sidebar-store';

export function AppHeader() {
  const isMobile = useMobile();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { toggle, open } = useSidebarStore();

  return (
    <header className="flex h-15 shrink-0 items-center gap-1 border-b border-border bg-card px-2 sm:gap-3 sm:px-5 lg:px-6">
      {isMobile ? (
        <Button
          id="navigation-trigger"
          variant="ghost"
          size="icon"
          className="shrink-0"
          aria-label={t('nav.open')}
          aria-expanded={open}
          onClick={toggle}
        >
          <Menu className="h-5 w-5" />
        </Button>
      ) : null}
      <div className="min-w-0 flex-1">
        <WorkspaceSelector onSwitch={() => void navigate({ to: '/', ignoreBlocker: true })} />
      </div>
      <div className="flex items-center sm:gap-1">
        <LanguageToggle />
        <ThemeToggle />
        <UserMenu />
      </div>
    </header>
  );
}
