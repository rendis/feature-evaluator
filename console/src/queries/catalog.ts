import type { PaginatedResponse, PaginationParams } from '@/api/types';

// The API caps pages at 100. Keep the picker complete without an unbounded burst of requests.
export async function loadCatalog<T>(
  list: (params: PaginationParams, signal: AbortSignal) => Promise<PaginatedResponse<T>>,
  signal: AbortSignal,
) {
  const pageSize = 100;
  signal.throwIfAborted();
  const first = await list({ page: 1, pageSize }, signal);
  signal.throwIfAborted();
  const items = [...first.data];
  for (let page = 2; page <= first.pagination.totalPages; page += 4) {
    const count = Math.min(4, first.pagination.totalPages - page + 1);
    const pages = await Promise.all(
      Array.from({ length: count }, (_, offset) => list({ page: page + offset, pageSize }, signal)),
    );
    signal.throwIfAborted();
    for (const result of pages) items.push(...result.data);
  }
  return items;
}
