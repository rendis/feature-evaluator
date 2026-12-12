import { api } from './client';
import { buildQuery } from './query-string';

import type {
  Feature,
  FeatureAccessPolicy,
  FeatureSummary,
  InputContract,
  PaginatedResponse,
  ToggleFeatureResponse,
} from './types';

const BASE = '/admin/features';

export interface ListFeaturesParams {
  page?: number;
  pageSize?: number;
  search?: string;
  enabled?: boolean;
  valueType?: string;
  tags?: string[];
  sort?: string;
  environment?: string;
  view?: 'summary';
}

export interface CreateFeatureRequest {
  key: string;
  name: string;
  description?: string;
  valueType: string;
  defaultValue: unknown;
  metadata?: Record<string, unknown>;
  evalCacheEnabled?: boolean;
  evalCacheTTLSeconds?: number;
  tags?: string[];
  activeFrom?: string | null;
  activeUntil?: string | null;
  environments?: string[];
  accessPolicy?: FeatureAccessPolicy;
  authProfileKey?: string;
  inputContract?: InputContract;
  trialUntil?: string | null;
  trialValue?: unknown;
}

export interface UpdateFeatureRequest {
  expectedUpdatedAt?: string;
  name?: string;
  description?: string;
  defaultValue?: unknown;
  metadata?: Record<string, unknown>;
  evalCacheEnabled?: boolean;
  evalCacheTTLSeconds?: number;
  tags?: string[];
  activeFrom?: string | null;
  activeUntil?: string | null;
  environments?: string[];
  accessPolicy?: FeatureAccessPolicy;
  authProfileKey?: string;
  inputContract?: InputContract;
  trialUntil?: string | null;
  trialValue?: unknown;
}

export type FeatureListResponse<T extends Feature | FeatureSummary = Feature> =
  PaginatedResponse<T>;

export const featuresApi = {
  list: <T extends Feature | FeatureSummary = Feature>(
    params: ListFeaturesParams = {},
    signal?: AbortSignal,
  ) => api.get<FeatureListResponse<T>>(`${BASE}${buildQuery(params)}`, signal),
  get: (key: string, signal?: AbortSignal) => api.get<Feature>(`${BASE}/${key}`, signal),
  create: (data: CreateFeatureRequest) => api.post<Feature>(BASE, data),
  update: (key: string, data: UpdateFeatureRequest) => api.put<Feature>(`${BASE}/${key}`, data),
  remove: (key: string) => api.delete<undefined>(`${BASE}/${key}`),
  toggle: (key: string, enabled: boolean) =>
    api.patch<ToggleFeatureResponse>(`${BASE}/${key}/toggle`, { enabled }),
  environments: (signal?: AbortSignal) => api.get<string[]>('/admin/environments', signal),
};
