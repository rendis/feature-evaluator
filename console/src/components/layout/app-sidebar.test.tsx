import { within } from '@testing-library/react';

import { AppSidebar } from './app-sidebar';

import type { AnchorHTMLAttributes, ReactNode } from 'react';

import { render, screen } from '@/test/test-utils';

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    children,
    ...props
  }: {
    to: string;
    children: ReactNode;
  } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: '/' } }),
}));

vi.mock('@/hooks/use-mobile', () => ({
  useMobile: () => false,
}));

const permissionState = vi.hoisted(() => ({
  canManageSecurity: true,
  canManageMembers: true,
}));

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({
    can: (permission: string) => {
      if (permission === 'security.manage') return permissionState.canManageSecurity;
      if (permission === 'members.manage') return permissionState.canManageMembers;
      return true;
    },
  }),
}));

vi.mock('@/stores/sidebar-store', () => ({
  useSidebarStore: () => ({
    open: false,
    collapsed: false,
    setOpen: vi.fn(),
    toggleCollapsed: vi.fn(),
  }),
}));

describe('AppSidebar', () => {
  beforeEach(() => {
    permissionState.canManageSecurity = true;
    permissionState.canManageMembers = true;
  });

  it('renders packs in the primary navigation segment', () => {
    const { container } = render(<AppSidebar />);
    const navSections = container.querySelectorAll('nav');

    expect(navSections).toHaveLength(2);

    const [primaryNav, settingsNav] = Array.from(navSections);
    const packsLink = within(primaryNav).getByRole('link', { name: 'nav.packs' });

    expect(within(primaryNav).getByRole('link', { name: 'nav.dashboard' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(packsLink).toHaveAttribute('href', '/settings/packs');
    expect(within(settingsNav).queryByRole('link', { name: 'nav.packs' })).not.toBeInTheDocument();
  });

  it('hides the security navigation item when the user lacks permission', () => {
    permissionState.canManageSecurity = false;

    render(<AppSidebar />);

    expect(screen.queryByRole('link', { name: 'nav.security' })).not.toBeInTheDocument();
  });

  it('hides API keys while leaving Members visible without the management permission', () => {
    permissionState.canManageMembers = false;

    render(<AppSidebar />);

    expect(screen.queryByRole('link', { name: 'nav.apiKeys' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'nav.members' })).toBeInTheDocument();
  });
});
