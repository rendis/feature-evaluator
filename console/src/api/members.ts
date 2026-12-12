import { api } from './client';

import type { CreateMemberRequest, Member, UpdateMemberRoleRequest } from './types';

const BASE = '/admin/members';

export const membersApi = {
  list: (signal?: AbortSignal) => api.get<{ data: Member[] }>(BASE, signal).then((r) => r.data),
  create: (data: CreateMemberRequest) => api.post<Member>(BASE, data),
  updateRole: (id: string, data: UpdateMemberRoleRequest) =>
    api.put<{ message: string }>(`${BASE}/${id}/role`, data),
  remove: (id: string) => api.delete<{ message: string }>(`${BASE}/${id}`),
  transferOwnership: (id: string, toMemberId: string) =>
    api.post<{ message: string }>(`${BASE}/${id}/transfer-ownership`, { toMemberId }),
  me: (signal?: AbortSignal) => api.get<Member>(`${BASE}/me`, signal),
};
