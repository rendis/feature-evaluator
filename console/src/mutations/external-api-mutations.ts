import { useQueryClient } from '@tanstack/react-query';

import { useWorkspaceMutation } from './workspace-mutation';

import type {
  ExternalApiUpsertRequest,
  TestExternalApiRequest,
  UpdateExternalApiRequest,
} from '@/api/external-apis';

import { externalApisApi } from '@/api/external-apis';
import { externalApiQueries } from '@/queries/external-api-queries';

export function useCreateExternalApi() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: ExternalApiUpsertRequest) => externalApisApi.create(data),
    onSuccess: () => qc.invalidateQueries({ queryKey: externalApiQueries.all() }),
  });
}

export function useUpdateExternalApi() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ key, data }: { key: string; data: UpdateExternalApiRequest }) =>
      externalApisApi.update(key, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: externalApiQueries.all() }),
  });
}

export function useDeleteExternalApi() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (key: string) => externalApisApi.remove(key),
    onSuccess: () => qc.invalidateQueries({ queryKey: externalApiQueries.all() }),
  });
}

export function useTestExternalApi() {
  return useWorkspaceMutation({
    mutationFn: (data: TestExternalApiRequest) => externalApisApi.test(data),
  });
}
