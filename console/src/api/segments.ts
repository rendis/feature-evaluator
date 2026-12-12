import { api } from './client';
import { buildQuery } from './query-string';

import type { PaginatedResponse, Segment, SegmentRecord, SegmentSchema } from './types';

const BASE = '/admin/segments';

export interface ListSegmentsParams {
  page?: number;
  pageSize?: number;
  search?: string;
}

export interface CreateSegmentRequest {
  key: string;
  name: string;
  description?: string;
  metadata?: Record<string, unknown>;
  membershipCacheEnabled?: boolean;
  membershipCacheTTLSeconds?: number;
  recordCacheEnabled?: boolean;
  recordCacheTTLSeconds?: number;
}

export interface UpdateSegmentRequest {
  expectedUpdatedAt?: string;
  name?: string;
  description?: string;
  metadata?: Record<string, unknown>;
  membershipCacheEnabled?: boolean;
  membershipCacheTTLSeconds?: number;
  recordCacheEnabled?: boolean;
  recordCacheTTLSeconds?: number;
}

export interface ListSegmentRecordsParams {
  page?: number;
  pageSize?: number;
  q?: string;
}

export interface ImportSegmentDataRequest {
  expectedUpdatedAt?: string;
  mode: 'replace';
  sourceType: 'csv' | 'json';
  recordKeyPath: string;
  schema: Record<string, unknown>;
  records: Record<string, unknown>[];
}

export interface ImportResult {
  inserted: number;
  datasetVersion?: string;
  previewFields?: string[];
}

export const segmentsApi = {
  list: (params: ListSegmentsParams = {}, signal?: AbortSignal) =>
    api.get<PaginatedResponse<Segment>>(`${BASE}${buildQuery(params)}`, signal),
  get: (key: string, signal?: AbortSignal) => api.get<Segment>(`${BASE}/${key}`, signal),
  getSchema: (key: string, signal?: AbortSignal) =>
    api.get<SegmentSchema>(`${BASE}/${key}/schema`, signal),
  create: (data: CreateSegmentRequest) => api.post<Segment>(BASE, data),
  update: (key: string, data: UpdateSegmentRequest) => api.put<Segment>(`${BASE}/${key}`, data),
  remove: (key: string, expectedUpdatedAt: string) =>
    api.delete<undefined>(`${BASE}/${key}?${new URLSearchParams({ expectedUpdatedAt })}`),
  records: {
    list: (segmentKey: string, params: ListSegmentRecordsParams = {}, signal?: AbortSignal) =>
      api.get<PaginatedResponse<SegmentRecord>>(
        `${BASE}/${segmentKey}/records${buildQuery(params)}`,
        signal,
      ),
  },
  data: {
    import: (segmentKey: string, data: ImportSegmentDataRequest) =>
      api.post<ImportResult>(`${BASE}/${segmentKey}/data/import`, data),
  },
};
