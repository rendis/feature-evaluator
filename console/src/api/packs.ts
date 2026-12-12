import { api } from './client';
import { buildQuery } from './query-string';

import type {
  ActivatePackRequest,
  CreatePackRequest,
  DeactivatePackRequest,
  Pack,
  PackActivation,
  PaginatedResponse,
  Tier,
  UpdatePackRequest,
} from './types';

const BASE = '/admin/packs';

export const MAX_PACK_FEATURES = 50;

export interface ListPacksParams {
  page?: number;
  pageSize?: number;
  search?: string;
}

export function buildPackUpdate(pack: Pack, changes: UpdatePackRequest): UpdatePackRequest {
  return {
    name: pack.name,
    description: pack.description,
    featureKeys: pack.featureKeys,
    enabled: pack.enabled,
    metadata: pack.metadata,
    tierKey: pack.tierKey,
    inheritsFrom: pack.inheritsFrom,
    trialUntil: pack.trialUntil,
    ...changes,
    expectedUpdatedAt: pack.updatedAt,
  };
}

export const packsApi = {
  tiers: async (signal?: AbortSignal) =>
    (await api.get<{ data: Tier[] }>('/admin/tiers', signal)).data,
  list: (params: ListPacksParams = {}, signal?: AbortSignal) =>
    api.get<PaginatedResponse<Pack>>(`${BASE}${buildQuery(params)}`, signal),
  getByKey: (key: string, signal?: AbortSignal) => api.get<Pack>(`${BASE}/${key}`, signal),
  create: (data: CreatePackRequest) => api.post<Pack>(BASE, data),
  update: (key: string, data: UpdatePackRequest) => api.put<Pack>(`${BASE}/${key}`, data),
  remove: (key: string) => api.delete<undefined>(`${BASE}/${key}`),
  toggle: (key: string, enabled: boolean) =>
    api.patch<{ message: string; enabled: boolean }>(`${BASE}/${key}/toggle`, { enabled }),
  activate: (key: string, data: ActivatePackRequest) =>
    api.post<PackActivation>(`${BASE}/${key}/activate`, data),
  deactivate: (key: string, data: DeactivatePackRequest) =>
    api.delete<{ message: string }>(`${BASE}/${key}/activate`, data),
  listActivations: (key: string, params: ListPacksParams, signal?: AbortSignal) =>
    api.get<PaginatedResponse<PackActivation>>(
      `${BASE}/${key}/activations${buildQuery(params)}`,
      signal,
    ),
  byTarget: (type: string, id: string) =>
    api
      .get<{
        data: PackActivation[];
      }>(`${BASE}/by-target?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`)
      .then((r) => r.data),
};
