import * as Dialog from '@radix-ui/react-dialog';
import { Link, useRouterState } from '@tanstack/react-router';
import {
  Building2,
  ChevronLeft,
  ChevronRight,
  DatabaseZap,
  FileWarning,
  FlaskConical,
  History,
  Key,
  LayoutDashboard,
  Package,
  ContactRound,
  Shield,
  ShieldCheck,
  ToggleLeft,
  Users,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { Permission } from '@/auth/roles';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useMobile } from '@/hooks/use-mobile';
import { usePermissions } from '@/hooks/use-permissions';
import { cn } from '@/lib/utils';
import { useSidebarStore } from '@/stores/sidebar-store';

interface NavItem {
  labelKey: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  permission?: Permission;
}

const navItems: NavItem[] = [
  { labelKey: 'nav.dashboard', href: '/', icon: LayoutDashboard },
  { labelKey: 'nav.features', href: '/features', icon: ToggleLeft },
  { labelKey: 'nav.segments', href: '/segments', icon: Users },
  { labelKey: 'nav.packs', href: '/settings/packs', icon: Package },
  { labelKey: 'nav.experiments', href: '/experiments', icon: FlaskConical },
  { labelKey: 'nav.audit', href: '/audit', icon: FileWarning },
  { labelKey: 'nav.history', href: '/history', icon: History },
];

const configItems: NavItem[] = [
  {
    labelKey: 'nav.security',
    href: '/settings/security',
    icon: Shield,
    permission: 'security.manage',
  },
  { labelKey: 'nav.externalApis', href: '/settings/external-apis', icon: DatabaseZap },
  { labelKey: 'nav.authProfiles', href: '/settings/auth-profiles', icon: ShieldCheck },
  { labelKey: 'nav.members', href: '/settings/members', icon: ContactRound },
  { labelKey: 'nav.apiKeys', href: '/settings/api-keys', icon: Key, permission: 'members.manage' },
];

const workspacesItem: NavItem = {
  labelKey: 'nav.workspaces',
  href: '/settings/workspaces',
  icon: Building2,
};

function NavGroup({
  label,
  collapsed,
  isActive,
  isMobile,
  items,
  onClose,
  t,
}: {
  collapsed: boolean;
  isActive: (href: string) => boolean;
  isMobile: boolean;
  label: string;
  items: NavItem[];
  onClose: () => void;
  t: (key: string) => string;
}) {
  return (
    <nav aria-label={label} className="flex flex-col gap-0.5">
      {!collapsed && (
        <p className="text-muted-foreground mb-2 mt-1 px-3 text-[11px] font-semibold uppercase tracking-wider">
          {label}
        </p>
      )}
      {items.map((item) => (
        <NavLink
          key={item.href}
          item={item}
          active={isActive(item.href)}
          collapsed={collapsed}
          onClick={isMobile ? onClose : undefined}
          t={t}
        />
      ))}
    </nav>
  );
}

function NavLink({
  item,
  active,
  collapsed,
  onClick,
  t,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  onClick?: () => void;
  t: (key: string) => string;
}) {
  const link = (
    <Link
      to={item.href}
      aria-label={t(item.labelKey)}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={cn(
        'flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium lg:min-h-9 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
        active ? 'bg-sidebar-accent text-sidebar-primary font-semibold' : 'text-sidebar-foreground',
        collapsed && 'justify-center px-0',
      )}
    >
      <item.icon className="size-[17px] shrink-0" />
      {!collapsed && <span>{t(item.labelKey)}</span>}
    </Link>
  );

  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{link}</TooltipTrigger>
        <TooltipContent side="right">{t(item.labelKey)}</TooltipContent>
      </Tooltip>
    );
  }

  return link;
}

function SidebarHeader({
  collapsed,
  isMobile,
  onClose,
}: {
  collapsed: boolean;
  isMobile: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        'flex h-15 shrink-0 items-center border-b border-sidebar-border px-5',
        collapsed ? 'justify-center px-2' : 'justify-between',
      )}
    >
      <div className="flex items-center gap-2.5">
        <img
          src={`${import.meta.env.BASE_URL}favicon.svg`}
          alt={collapsed ? t('app.name') : ''}
          className="size-8 rounded-lg dark:bg-indigo-200"
        />
        {!collapsed && (
          <span className="text-content-strong text-base font-semibold tracking-tight">
            {t('app.name')}
          </span>
        )}
      </div>
      {isMobile ? (
        <Button variant="ghost" size="icon" aria-label={t('actions.close')} onClick={onClose}>
          <X className="h-4 w-4" />
        </Button>
      ) : null}
    </div>
  );
}

function SidebarContent({
  collapsed,
  currentPath,
  isMobile,
  onClose,
  t,
  toggleCollapsed,
}: {
  collapsed: boolean;
  currentPath: string;
  isMobile: boolean;
  onClose: () => void;
  t: (key: string) => string;
  toggleCollapsed: () => void;
}) {
  const { can } = usePermissions();
  const isCollapsed = collapsed && !isMobile;
  const isActive = (href: string) => {
    if (href === '/') return currentPath === '/';
    return currentPath === href || currentPath.startsWith(href + '/');
  };
  const canSee = (item: NavItem) => !item.permission || can(item.permission);
  const navigation = { collapsed: isCollapsed, isActive, isMobile, onClose, t };

  return (
    <div className="flex h-full flex-col">
      <SidebarHeader collapsed={isCollapsed} isMobile={isMobile} onClose={onClose} />
      <ScrollArea className={cn('min-h-0 flex-1 py-3', isCollapsed ? 'px-2' : 'px-3')}>
        <NavGroup {...navigation} label={t('nav.main')} items={navItems.filter(canSee)} />
        <Separator className="my-3" />
        <NavGroup {...navigation} label={t('nav.settings')} items={configItems.filter(canSee)} />
      </ScrollArea>
      <div
        className={cn(
          'border-t border-sidebar-border p-2',
          isCollapsed ? 'flex flex-col items-center gap-1' : 'flex items-center justify-between',
        )}
      >
        <NavLink
          item={workspacesItem}
          active={isActive(workspacesItem.href)}
          collapsed={isCollapsed}
          onClick={isMobile ? onClose : undefined}
          t={t}
        />
        {!isMobile ? (
          <div className={cn(isCollapsed ? 'flex justify-center' : 'flex justify-end')}>
            <Button
              variant="ghost"
              size="icon"
              className="size-9"
              aria-label={t(collapsed ? 'nav.expand' : 'nav.collapse')}
              onClick={toggleCollapsed}
            >
              {collapsed ? (
                <ChevronRight className="h-4 w-4" />
              ) : (
                <ChevronLeft className="h-4 w-4" />
              )}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function MobileSidebar({
  children,
  open,
  onClose,
}: {
  children: ReactNode;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-surface-overlay data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            document.getElementById('navigation-trigger')?.focus();
          }}
          className="fixed inset-y-0 left-0 z-50 w-72 max-w-[92vw] border-r border-sidebar-border bg-sidebar-background shadow-xl duration-200 data-[state=open]:animate-in data-[state=open]:slide-in-from-left data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left"
        >
          <Dialog.Title className="sr-only">{t('nav.main')}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DesktopSidebar({ children, collapsed }: { children: ReactNode; collapsed: boolean }) {
  return (
    <aside
      className={cn(
        'hidden flex-shrink-0 border-r border-sidebar-border bg-sidebar-background transition-[width] duration-200 lg:block',
        collapsed ? 'w-16' : 'w-60',
      )}
    >
      {children}
    </aside>
  );
}

export function AppSidebar() {
  const { t } = useTranslation();
  const isMobile = useMobile();
  const { open, setOpen, collapsed, toggleCollapsed } = useSidebarStore();
  const currentPath = useRouterState({ select: (state) => state.location.pathname });

  const content = (
    <SidebarContent
      collapsed={collapsed}
      currentPath={currentPath}
      isMobile={isMobile}
      onClose={() => setOpen(false)}
      t={t}
      toggleCollapsed={toggleCollapsed}
    />
  );

  if (isMobile) {
    return (
      <MobileSidebar open={open} onClose={() => setOpen(false)}>
        {content}
      </MobileSidebar>
    );
  }

  return <DesktopSidebar collapsed={collapsed}>{content}</DesktopSidebar>;
}
