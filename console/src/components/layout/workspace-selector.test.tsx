import * as rq from '@tanstack/react-query';

import { WorkspaceSelector } from './workspace-selector';

import { useSidebarStore } from '@/stores/sidebar-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { fireEvent, render, screen } from '@/test/test-utils';

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useQuery: vi.fn().mockReturnValue({
      data: {
        data: [
          { key: 'default', name: 'Default' },
          { key: 'staging', name: 'Staging' },
          { key: 'prod', name: 'Production' },
        ],
        canBootstrap: false,
      },
      isLoading: false,
    }),
  };
});

const mockedUseQuery = vi.mocked(rq.useQuery);

describe('WorkspaceSelector', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ workspaceKey: 'default' });
    mockedUseQuery.mockReturnValue({
      data: {
        data: [
          { key: 'default', name: 'Default' },
          { key: 'staging', name: 'Staging' },
          { key: 'prod', name: 'Production' },
        ],
        canBootstrap: false,
      },
      isLoading: false,
    } as ReturnType<typeof rq.useQuery>);
  });

  it('renders select trigger when not collapsed', () => {
    render(<WorkspaceSelector />);
    expect(screen.getByRole('combobox')).toBeInTheDocument();
  });

  it('offers an explicit choice without cycling workspaces when the sidebar is collapsed', () => {
    useSidebarStore.setState({ collapsed: true });
    render(<WorkspaceSelector />);
    const selector = screen.getByRole('combobox', { name: 'selector.switch' });
    fireEvent.keyDown(selector, { key: 'Enter' });
    expect(useWorkspaceStore.getState().workspaceKey).toBe('default');
    expect(screen.getByRole('option', { name: 'Production' })).toBeInTheDocument();
    useSidebarStore.setState({ collapsed: false });
  });

  it('renders select trigger when only one workspace exists', () => {
    mockedUseQuery.mockReturnValue({
      data: { data: [{ key: 'default', name: 'Default' }], canBootstrap: false },
      isLoading: false,
    } as ReturnType<typeof rq.useQuery>);

    render(<WorkspaceSelector />);
    expect(screen.getByRole('combobox')).toBeInTheDocument();
  });

  it('returns null when no workspaces exist', () => {
    mockedUseQuery.mockReturnValue({
      data: { data: [], canBootstrap: true },
      isLoading: false,
    } as ReturnType<typeof rq.useQuery>);

    const { container } = render(<WorkspaceSelector />);
    expect(container.firstChild).toBeNull();
  });

  it('omits archived workspaces from the available choices', () => {
    mockedUseQuery.mockReturnValue({
      data: {
        data: [{ key: 'default', name: 'Default', archivedAt: '2026-12-01T00:00:00Z' }],
        canBootstrap: false,
      },
      isLoading: false,
    } as ReturnType<typeof rq.useQuery>);

    render(<WorkspaceSelector />);

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});
