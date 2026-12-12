import { Route } from './api-keys';

import { apiKeysApi } from '@/api/apikeys';
import { render, screen } from '@/test/test-utils';

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));

it('prevents a direct visit from fetching API keys without members.manage', () => {
  const list = vi.spyOn(apiKeysApi, 'list').mockResolvedValue([]);
  const Page = Route.options.component;
  if (!Page) throw new Error('Expected a route component');
  render(<Page />);
  expect(screen.getByText('errors.forbidden')).toBeInTheDocument();
  expect(list).not.toHaveBeenCalled();
  list.mockRestore();
});
