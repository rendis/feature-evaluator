import { api } from './client';

import type {
  ExternalApi,
  ExternalApiExpressionProfile,
  ExternalApiExpressionVariable,
  ExternalApiParam,
  ExternalApiRequestConfig,
  ExternalApiResponseValidation,
  ExternalApiTestResponse,
  ExpressionValidateResponse,
} from './types';

const BASE = '/admin/external-apis';

export interface ExternalApiUpsertRequest {
  key: string;
  name: string;
  active: boolean;
  request: ExternalApiRequestConfig;
  params: ExternalApiParam[];
  expressionVariables: ExternalApiExpressionVariable[];
  responseValidation: ExternalApiResponseValidation;
  secretPayload?: Record<string, string>;
  replaceSecret?: boolean;
}

export interface UpdateExternalApiRequest extends ExternalApiUpsertRequest {
  expectedId?: string;
  expectedVersion?: number;
}

export interface TestExternalApiRequest extends ExternalApiUpsertRequest {
  currentKey?: string;
  paramValues?: Record<string, unknown>;
}

export const externalApisApi = {
  list: (signal?: AbortSignal) =>
    api.get<{ data: ExternalApi[] }>(BASE, signal).then((response) => response.data),
  expressionProfile: (signal?: AbortSignal) =>
    api.get<ExternalApiExpressionProfile>(`${BASE}/expression-profile`, signal),
  validateExpression: (expression: string, signal?: AbortSignal) =>
    api.post<ExpressionValidateResponse>(`${BASE}/expression/validate`, { expression }, signal),
  get: (key: string, signal?: AbortSignal) => api.get<ExternalApi>(`${BASE}/${key}`, signal),
  create: (data: ExternalApiUpsertRequest) => api.post<ExternalApi>(BASE, data),
  update: (key: string, data: UpdateExternalApiRequest) =>
    api.put<ExternalApi>(`${BASE}/${key}`, data),
  remove: (key: string) => api.delete<undefined>(`${BASE}/${key}`),
  test: (data: TestExternalApiRequest) => api.post<ExternalApiTestResponse>(`${BASE}/test`, data),
};
