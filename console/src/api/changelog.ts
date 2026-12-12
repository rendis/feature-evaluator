import { api } from './client';
import { buildActivityQuery } from './query-string';

import type { PaginatedResponse } from './types';

export interface FieldChange {
  field: string;
  oldValue: unknown;
  newValue: unknown;
}

export interface ChangeEntry {
  id: string;
  entityType: string;
  entityKey: string;
  parentKey?: string;
  action: string;
  actor: string;
  actorType: string;
  fieldChanges?: FieldChange[];
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface ListChangelogParams {
  page?: number;
  pageSize?: number;
  entityType?: string;
  entityKey?: string;
  actor?: string;
  action?: string;
  from?: string;
  to?: string;
}

const BASE = '/admin/changelog';

export const changelogApi = {
  list: (params: ListChangelogParams = {}, signal?: AbortSignal) =>
    api.get<PaginatedResponse<ChangeEntry>>(`${BASE}${buildActivityQuery(params)}`, signal),
  listByEntity: (
    entityType: string,
    entityKey: string,
    params: Omit<ListChangelogParams, 'entityType' | 'entityKey'> = {},
    signal?: AbortSignal,
  ) =>
    api.get<PaginatedResponse<ChangeEntry>>(
      `${BASE}/${entityType}/${entityKey}${buildActivityQuery(params)}`,
      signal,
    ),
};
