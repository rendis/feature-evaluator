import { useQueryClient } from '@tanstack/react-query';

import { useWorkspaceMutation } from './workspace-mutation';

import type { CreateScheduleRequest } from '@/api/schedules';

import { schedulesApi } from '@/api/schedules';
import { scheduleQueries } from '@/queries/schedule-queries';

export function useCreateSchedule(featureKey: string) {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: CreateScheduleRequest) => schedulesApi.create(featureKey, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: scheduleQueries.list(featureKey).queryKey }),
  });
}

export function useCancelSchedule(featureKey: string) {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (id: string) => schedulesApi.cancel(id),
    // A rejected cancellation may mean the worker already claimed the change.
    onSettled: () => qc.invalidateQueries({ queryKey: scheduleQueries.list(featureKey).queryKey }),
  });
}
