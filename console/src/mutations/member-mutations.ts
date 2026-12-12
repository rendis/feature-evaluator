import { useQueryClient } from '@tanstack/react-query';

import { useWorkspaceMutation } from './workspace-mutation';

import type { CreateMemberRequest, MemberRole } from '@/api/types';

import { membersApi } from '@/api/members';
import { memberQueries } from '@/queries/member-queries';

export function useCreateMember() {
  const queryClient = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: CreateMemberRequest) => membersApi.create(data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: memberQueries.all() }),
  });
}

export function useUpdateMemberRole() {
  const queryClient = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ id, role }: { id: string; role: MemberRole }) =>
      membersApi.updateRole(id, { role }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: memberQueries.all() }),
  });
}

export function useRemoveMember() {
  const queryClient = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (id: string) => membersApi.remove(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: memberQueries.all() }),
  });
}

export function useTransferOwnership() {
  const queryClient = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ id, toMemberId }: { id: string; toMemberId: string }) =>
      membersApi.transferOwnership(id, toMemberId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: memberQueries.all() }),
  });
}
