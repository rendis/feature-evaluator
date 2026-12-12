import { QueryClient } from '@tanstack/react-query';

import { loadCatalog } from './catalog';
import { featureQueries } from './feature-queries';
import { segmentQueries } from './segment-queries';

import type { PaginationParams } from '@/api/types';

function pageResult(page: number, total: number) {
  const pageSize = 100;
  const start = (page - 1) * pageSize;
  const data = Array.from(
    { length: Math.min(pageSize, total - start) },
    (_, index) => start + index,
  );
  return { data, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } };
}

it('loads the complete catalog in page order with the backend page limit', async () => {
  const signal = new AbortController().signal;
  const list = vi.fn(async ({ page = 1 }: PaginationParams) => pageResult(page, 505));

  await expect(loadCatalog(list, signal)).resolves.toEqual(
    Array.from({ length: 505 }, (_, index) => index),
  );
  expect(list.mock.calls).toEqual(
    Array.from({ length: 6 }, (_, index) => [{ page: index + 1, pageSize: 100 }, signal]),
  );
});

it('does not start a request if the catalog is already canceled', async () => {
  const controller = new AbortController();
  const list = vi.fn(async () => pageResult(1, 1));
  controller.abort();

  await expect(loadCatalog(list, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(list).not.toHaveBeenCalled();
});

it.each([
  ['Features', featureQueries.catalog().queryKey],
  ['Segments', segmentQueries.catalog().queryKey],
] as const)(
  'forwards %s catalog cancellation to transport and skips subsequent pages',
  async (entity, queryKey) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let startBatch: () => void = () => undefined;
    const batchStarted = new Promise<void>((resolve) => {
      startBatch = resolve;
    });
    const fetchMock = vi.fn((url: string, options?: RequestInit) => {
      const page = Number(new URL(url, 'http://localhost').searchParams.get('page'));
      if (page === 1) return Promise.resolve(Response.json(pageResult(1, 505)));
      startBatch();
      return new Promise<Response>((_, reject) => {
        options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
          once: true,
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const pending =
        entity === 'Features'
          ? client.fetchQuery(featureQueries.catalog())
          : client.fetchQuery(segmentQueries.catalog());
      const cancelled = expect(pending).rejects.toMatchObject({
        name: 'Error',
        message: 'CancelledError',
      });
      await batchStarted;
      await client.cancelQueries({ queryKey });
      await cancelled;
      expect(fetchMock).toHaveBeenCalledTimes(5);
      expect(fetchMock.mock.calls.every(([, options]) => options?.signal?.aborted)).toBe(true);
      expect(client.getQueryData(queryKey)).toBeUndefined();
    } finally {
      client.clear();
      vi.unstubAllGlobals();
    }
  },
);
