import { queryOptions } from '@tanstack/react-query';

import { loadCatalog } from './catalog';

import type { ListSegmentRecordsParams, ListSegmentsParams } from '@/api/segments';

import { segmentsApi } from '@/api/segments';

export const segmentQueries = {
  all: () => ['segments'] as const,
  catalog: () =>
    queryOptions({
      queryKey: [...segmentQueries.all(), 'list', 'catalog'],
      queryFn: ({ signal }) => loadCatalog(segmentsApi.list, signal),
    }),
  list: (params: ListSegmentsParams = {}) =>
    queryOptions({
      queryKey: [...segmentQueries.all(), 'list', params],
      queryFn: ({ signal }) => segmentsApi.list(params, signal),
    }),
  detail: (key: string) =>
    queryOptions({
      queryKey: [...segmentQueries.all(), 'detail', key],
      queryFn: ({ signal }) => segmentsApi.get(key, signal),
      enabled: !!key,
    }),
  schema: (segmentKey: string) =>
    queryOptions({
      queryKey: [...segmentQueries.all(), 'detail', segmentKey, 'schema'],
      queryFn: ({ signal }) => segmentsApi.getSchema(segmentKey, signal),
      enabled: !!segmentKey,
    }),
  records: (segmentKey: string, params: ListSegmentRecordsParams = {}) =>
    queryOptions({
      queryKey: [...segmentQueries.all(), 'detail', segmentKey, 'records', params],
      queryFn: ({ signal }) => segmentsApi.records.list(segmentKey, params, signal),
      enabled: !!segmentKey,
    }),
};
