import userEvent from '@testing-library/user-event';
import { Suspense } from 'react';

import { Route } from './index';

import { segmentsApi } from '@/api/segments';
import { render, screen } from '@/test/test-utils';

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: () => ({ segmentKey: 'customers' }),
  }),
  useNavigate: () => vi.fn(),
}));

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ can: (permission: string) => permission === 'segments.read' }),
}));

afterEach(() => vi.restoreAllMocks());

it('allows read-only users to retry loading records and inspect them using a keyboard', async () => {
  const user = userEvent.setup();
  vi.spyOn(segmentsApi, 'get').mockResolvedValue({
    name: 'Customers',
    key: 'customers',
    id: '1',
    recordCount: 1,
    previewFields: [],
    metadata: {},
    description: '',
    lastImportAt: null,
    createdAt: '',
    createdBy: '',
    updatedAt: '',
    updatedBy: '',
  });
  vi.spyOn(segmentsApi, 'getSchema').mockResolvedValue({
    segmentKey: 'customers',
    recordKeyPath: 'id',
    schema: {},
    previewFields: [],
    recordCount: 1,
    lastImportAt: null,
  });
  vi.spyOn(segmentsApi.records, 'list')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({
      data: [
        { id: '1', recordKey: '001', attributes: { id: '001' }, createdAt: '2026-01-01T00:00:00Z' },
      ],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
    });
  const Detail = Route.options.component;
  if (!Detail) throw new Error('Expected a route component');
  render(
    <Suspense fallback={null}>
      <Detail />
    </Suspense>,
    {
      providerProps: {
        useRealTranslations: true,
        namespaces: ['common', 'segments'],
        locale: 'en',
      },
    },
  );

  expect(await screen.findByRole('button', { name: 'Import data' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Edit segment' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Delete segment' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Data' }));
  await user.click(await screen.findByRole('button', { name: 'Retry' }));
  const key = await screen.findByRole('button', { name: 'View record 001' });
  key.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('dialog', { name: '001' })).toHaveTextContent('"001"');
});
