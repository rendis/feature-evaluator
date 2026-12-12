import userEvent from '@testing-library/user-event';

import { RuleList } from './rule-list';

import type { Rule } from '@/api/types';
import type { ComponentProps } from 'react';

import { fireEvent, render, screen } from '@/test/test-utils';

const navigateMock = vi.fn();
const deleteMutate = vi.fn();
const reorderMutate = vi.fn();
const toggleMutate = vi.fn();
let toggleIsPending = false;

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}));

vi.mock('@/components/shared/confirm-dialog', () => ({
  ConfirmDialog: () => null,
}));

vi.mock('@/components/shared/permission-button', () => ({
  PermissionButton: ({
    children,
    permission: _permission,
    tooltipMessage: _tooltipMessage,
    variant: _variant,
    size: _size,
    asChild: _asChild,
    ...props
  }: ComponentProps<'button'> & {
    permission: string;
    tooltipMessage?: string;
    variant?: string;
    size?: string;
    asChild?: boolean;
  }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
}));

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({
    can: () => true,
    role: 'editor',
  }),
}));

vi.mock('@/mutations/rule-mutations', () => ({
  useDeleteRule: () => ({
    mutate: deleteMutate,
    isPending: false,
  }),
  useReorderRules: () => ({
    mutate: reorderMutate,
  }),
  useToggleRule: () => ({
    mutate: toggleMutate,
    isPending: toggleIsPending,
  }),
}));

function createRule(overrides: Partial<Rule> = {}): Rule {
  return {
    ...createRuleBase(),
    ...overrides,
  };
}

function createRuleBase(): Rule {
  return {
    id: 'rule-1',
    name: 'Rule A',
    priority: 1,
    enabled: true,
    expression: 'true',
    value: true,
    sourceBindings: { segments: [] },
    externalApiBindings: [],
    metadata: {},
    createdAt: '',
    updatedAt: '',
  };
}

function renderRuleList(rule = createRule()) {
  return render(
    <RuleList
      featureKey="feature-a"
      featureUpdatedAt="2026-12-01T10:00:00.123456Z"
      rules={[rule]}
    />,
    {
      providerProps: { namespaces: ['rules', 'common'] },
    },
  );
}

afterEach(() => {
  navigateMock.mockReset();
  deleteMutate.mockReset();
  reorderMutate.mockReset();
  toggleMutate.mockReset();
  toggleIsPending = false;
});

it('navigates to the create route with cloneFrom when cloning a rule', async () => {
  const user = userEvent.setup();

  renderRuleList();

  await user.click(screen.getByRole('button', { name: 'Clonar · Rule A' }));

  expect(navigateMock).toHaveBeenCalledWith({
    to: '/features/$featureKey/rules/new',
    params: { featureKey: 'feature-a' },
    search: { cloneFrom: 'rule-1' },
  });
});

it('renders a toggle for each rule and dispatches the toggle mutation when clicked', async () => {
  const user = userEvent.setup();

  renderRuleList();

  await user.click(screen.getByRole('switch', { name: 'Activar o desactivar Rule A' }));

  expect(toggleMutate).toHaveBeenCalledTimes(1);
  expect(toggleMutate).toHaveBeenCalledWith(
    {
      rule: expect.objectContaining({
        id: 'rule-1',
        enabled: true,
        name: 'Rule A',
      }),
    },
    expect.objectContaining({
      onSuccess: expect.any(Function),
      onError: expect.any(Function),
    }),
  );
});

it('renders the value returned by the rule when it matches', () => {
  renderRuleList(
    createRule({
      expression: 'user.role == "admin"',
      value: 'granted',
    }),
  );

  expect(
    screen.getByText((_, node) => node?.textContent === 'fields.value: granted'),
  ).toBeInTheDocument();
});

it('disables the toggle while a rule mutation is pending', () => {
  toggleIsPending = true;

  renderRuleList();

  expect(screen.getByRole('switch', { name: 'Activar o desactivar Rule A' })).toBeDisabled();
});

it('persists just the final drop and supports moving without a pointer', async () => {
  const user = userEvent.setup();
  const rules = [
    createRule(),
    createRule({ id: 'rule-2', name: 'Rule B', priority: 2 }),
    createRule({ id: 'rule-3', name: 'Rule C', priority: 3 }),
  ];
  const { container } = render(
    <RuleList
      featureKey="feature-a"
      featureUpdatedAt="2026-12-01T10:00:00.123456Z"
      rules={rules}
    />,
    {
      providerProps: { namespaces: ['rules', 'common'], useRealTranslations: true },
    },
  );
  expect(screen.getByRole('button', { name: 'Editar regla · Rule B' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Eliminar regla · Rule C' })).toBeEnabled();
  const rows = container.querySelectorAll('[draggable="true"]');
  fireEvent.dragStart(rows[0]);
  fireEvent.dragOver(rows[1]);
  fireEvent.dragOver(rows[2]);
  fireEvent.dragEnd(rows[0]);
  expect(reorderMutate).not.toHaveBeenCalled();
  fireEvent.dragStart(rows[0]);
  fireEvent.dragOver(rows[1]);
  fireEvent.dragOver(rows[2]);
  fireEvent.drop(rows[2]);
  fireEvent.dragEnd(rows[0]);
  expect(reorderMutate).toHaveBeenCalledTimes(1);
  expect(reorderMutate).toHaveBeenCalledWith(
    { ruleIds: ['rule-2', 'rule-3', 'rule-1'], expectedUpdatedAt: '2026-12-01T10:00:00.123456Z' },
    expect.any(Object),
  );

  const up = screen.getByRole('button', { name: 'Subir Rule B' });
  up.focus();
  await user.keyboard('{Enter}');
  expect(reorderMutate).toHaveBeenLastCalledWith(
    { ruleIds: ['rule-2', 'rule-1', 'rule-3'], expectedUpdatedAt: '2026-12-01T10:00:00.123456Z' },
    expect.any(Object),
  );
});
