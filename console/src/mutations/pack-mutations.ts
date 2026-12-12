import { useQueryClient } from '@tanstack/react-query';

import { isCurrentWorkspaceMutation, useWorkspaceMutation } from './workspace-mutation';

import type {
  ActivatePackRequest,
  CreatePackRequest,
  DeactivatePackRequest,
  Pack,
  UpdatePackRequest,
} from '@/api/types';

import { ApiClientError } from '@/api/client';
import { packsApi } from '@/api/packs';
import { changelogQueries } from '@/queries/changelog-queries';
import { expressionQueries } from '@/queries/expression-queries';
import { featureQueries } from '@/queries/feature-queries';
import { invalidateQueryKeys } from '@/queries/invalidate';
import { packQueries } from '@/queries/pack-queries';

function invalidatePackReferences(client: ReturnType<typeof useQueryClient>) {
  return invalidateQueryKeys(
    client,
    packQueries.all(),
    featureQueries.lists(),
    featureQueries.details(),
    // A changed ancestor can affect the conditions available on any descendant.
    expressionQueries.all(),
    changelogQueries.all(),
  );
}

export function useCreatePack() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: CreatePackRequest) => packsApi.create(data),
    onSuccess: () => invalidatePackReferences(qc),
  });
}

export function useUpdatePack() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ key, data }: { key: string; data: UpdatePackRequest }) =>
      packsApi.update(key, data),
    onError: (error) => {
      if (error instanceof ApiClientError && error.messageKey === 'error.packVersionConflict') {
        return invalidatePackReferences(qc);
      }
    },
    onSuccess: () => invalidatePackReferences(qc),
  });
}

export function useDeletePack() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (key: string) => packsApi.remove(key),
    onSuccess: () => invalidatePackReferences(qc),
  });
}

export function useTogglePack() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ key, enabled }: { key: string; enabled: boolean }) =>
      packsApi.toggle(key, enabled),
    onMutate: async ({ key, enabled }, context) => {
      await qc.cancelQueries({ queryKey: packQueries.all() });
      if (!isCurrentWorkspaceMutation(context)) return;
      const prev = qc.getQueryData<Pack>(packQueries.detail(key).queryKey);
      if (prev) {
        qc.setQueryData(packQueries.detail(key).queryKey, { ...prev, enabled });
      }
      return { prev, key };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) {
        qc.setQueryData(packQueries.detail(ctx.key).queryKey, ctx.prev);
      }
    },
    onSettled: () => invalidatePackReferences(qc),
  });
}

export function useActivatePack() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ key, data }: { key: string; data: ActivatePackRequest }) =>
      packsApi.activate(key, data),
    onSuccess: () => invalidateQueryKeys(qc, packQueries.all(), changelogQueries.all()),
  });
}

export function useDeactivatePack() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ key, data }: { key: string; data: DeactivatePackRequest }) =>
      packsApi.deactivate(key, data),
    onSettled: () => invalidateQueryKeys(qc, packQueries.all(), changelogQueries.all()),
  });
}
