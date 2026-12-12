import { useQueryClient } from '@tanstack/react-query';

import { useWorkspaceMutation } from './workspace-mutation';

import type { UpdateSecurityPolicyRequest } from '@/api/types';

import { securityPoliciesApi } from '@/api/security-policies';
import { securityPolicyQueries } from '@/queries/security-policy-queries';

export function useUpdateSecurityPolicy() {
  const qc = useQueryClient();

  return useWorkspaceMutation({
    mutationFn: (data: UpdateSecurityPolicyRequest) => securityPoliciesApi.update(data),
    onSuccess: () => qc.invalidateQueries({ queryKey: securityPolicyQueries.all() }),
  });
}
