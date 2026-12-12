import { api } from './client';
import { buildActivityQuery } from './query-string';

import type { AuditError, PaginatedResponse } from './types';

const BASE = '/admin/audit/errors';

export interface ListAuditErrorsParams {
  page?: number;
  pageSize?: number;
  featureKey?: string;
  tenantId?: string;
  errorType?: string;
  from?: string;
  to?: string;
}

export const auditApi = {
  errors: (params: ListAuditErrorsParams = {}, signal?: AbortSignal) =>
    api.get<PaginatedResponse<AuditError>>(`${BASE}${buildActivityQuery(params)}`, signal),
};
