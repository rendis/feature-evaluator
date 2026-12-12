import { useQueryClient } from '@tanstack/react-query';

import { useWorkspaceMutation } from './workspace-mutation';

import type { CreateExperimentRequest, UpdateExperimentRequest } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { experimentsApi } from '@/api/experiments';
import { dashboardQueries } from '@/queries/dashboard-queries';
import { experimentQueries } from '@/queries/experiment-queries';
import { featureQueries } from '@/queries/feature-queries';
import { invalidateQueryKeys } from '@/queries/invalidate';

export function useCreateExperiment() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: CreateExperimentRequest) => experimentsApi.create(data),
    onSuccess: () => qc.invalidateQueries({ queryKey: experimentQueries.all() }),
  });
}

export function useUpdateExperiment(id: string) {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: UpdateExperimentRequest) => experimentsApi.update(id, data),
    onError: (error) => {
      if (error instanceof ApiClientError && error.messageKey === 'error.experimentConflict') {
        return qc.invalidateQueries({ queryKey: experimentQueries.all() });
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: experimentQueries.all() }),
  });
}

export function useStartExperiment() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (id: string) => experimentsApi.start(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: experimentQueries.all() }),
  });
}

export function usePauseExperiment() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (id: string) => experimentsApi.pause(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: experimentQueries.all() }),
  });
}

export function useCompleteExperiment() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (id: string) => experimentsApi.complete(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: experimentQueries.all() }),
  });
}

export function useDeclareWinner() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ id, variantKey }: { id: string; variantKey: string }) =>
      experimentsApi.declareWinner(id, variantKey),
    onSuccess: (_data, { id }) => {
      const featureKey = qc.getQueryData(experimentQueries.detail(id).queryKey)?.featureKey;
      return invalidateQueryKeys(
        qc,
        experimentQueries.all(),
        featureQueries.lists(),
        featureKey ? featureQueries.detail(featureKey).queryKey : featureQueries.details(),
        dashboardQueries.activity().queryKey,
      );
    },
  });
}
