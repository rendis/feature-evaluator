import { Route as featureEdit } from './$featureKey/edit';
import { Route as ruleEdit } from './$featureKey/rules/$ruleId.edit';
import { Route as ruleCreate } from './$featureKey/rules/new';
import { Route as featureCreate } from './new';

import type { MemberRole } from '@/api/types';

import { Route as profileEdit } from '@/routes/_authenticated/settings/auth-profiles/$key';
import { Route as profileCreate } from '@/routes/_authenticated/settings/auth-profiles/new';
import { Route as apiEdit } from '@/routes/_authenticated/settings/external-apis/$key';
import { Route as apiCreate } from '@/routes/_authenticated/settings/external-apis/new';
import { render, screen } from '@/test/test-utils';

const { state, read } = vi.hoisted(() => ({
  state: { role: 'viewer' as MemberRole },
  read: vi.fn(({ queryKey }: { queryKey: readonly unknown[] }) => ({
    data:
      queryKey[0] === 'features'
        ? { key: 'checkout', rules: [{ id: 'rule-1', priority: 1 }] }
        : { key: 'integration' },
  })),
}));

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useSuspenseQuery: read,
}));

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: () => ({ key: 'integration', featureKey: 'checkout', ruleId: 'rule-1' }),
    useSearch: () => ({}),
  }),
  Navigate: ({ to }: { to: string }) => <div>{to}</div>,
}));

vi.mock('@/hooks/use-auth', () => ({
  useAuth: () => ({ member: { role: state.role } }),
}));

vi.mock('@/components/features/feature-builder', () => ({
  FeatureBuilder: () => <div>Write form</div>,
}));
vi.mock('@/components/rules/rule-builder', () => ({
  RuleBuilder: () => <div>Write form</div>,
}));
vi.mock('@/components/auth-profiles/auth-profile-builder', () => ({
  AuthProfileBuilder: () => <div>Write form</div>,
}));
vi.mock('@/components/external-apis/external-api-builder', () => ({
  ExternalApiBuilder: () => <div>Write form</div>,
}));

const routes = [
  { name: 'create feature', route: featureCreate, writer: 'editor' },
  { name: 'edit feature', route: featureEdit, writer: 'editor' },
  { name: 'create rule', route: ruleCreate, writer: 'editor' },
  { name: 'edit rule', route: ruleEdit, writer: 'editor' },
  { name: 'create auth profile', route: profileCreate, writer: 'admin' },
  { name: 'edit auth profile', route: profileEdit, writer: 'admin' },
  { name: 'create external API', route: apiCreate, writer: 'admin' },
  { name: 'edit external API', route: apiEdit, writer: 'admin' },
] as const;

describe.each(routes)('$name', ({ route, writer }) => {
  const Page = route.options.component;
  if (!Page) throw new Error('Expected a route component');

  beforeEach(() => {
    read.mockClear();
  });

  it('redirects a viewer before loading the editor', () => {
    state.role = 'viewer';
    render(<Page />);
    expect(screen.getByText('/auth/access-denied')).toBeInTheDocument();
    expect(screen.queryByText('Write form')).not.toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
  });

  if (writer === 'admin') {
    it('also redirects an editor without settings management', () => {
      state.role = 'editor';
      render(<Page />);
      expect(screen.getByText('/auth/access-denied')).toBeInTheDocument();
      expect(read).not.toHaveBeenCalled();
    });
  }

  it('loads the form for an authorized role', () => {
    state.role = writer;
    render(<Page />);
    expect(screen.getByText('Write form')).toBeInTheDocument();
    if (route === ruleEdit || route === ruleCreate) {
      expect(read).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ['features', 'detail', 'checkout'] }),
      );
    }
  });
});
