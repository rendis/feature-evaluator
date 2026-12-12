import { useQueryClient } from '@tanstack/react-query';

import { useWorkspaceMutation } from './workspace-mutation';

import type {
  CreateSegmentRequest,
  ImportSegmentDataRequest,
  UpdateSegmentRequest,
} from '@/api/segments';
import type { Segment } from '@/api/types';

import { segmentsApi } from '@/api/segments';
import { changelogQueries } from '@/queries/changelog-queries';
import { dashboardQueries } from '@/queries/dashboard-queries';
import { invalidateQueryKeys } from '@/queries/invalidate';
import { segmentQueries } from '@/queries/segment-queries';

function invalidateSegmentCounts(client: ReturnType<typeof useQueryClient>) {
  return invalidateQueryKeys(
    client,
    segmentQueries.all(),
    dashboardQueries.stats().queryKey,
    changelogQueries.all(),
  );
}

export function useCreateSegment() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: CreateSegmentRequest) => segmentsApi.create(data),
    onSuccess: () => invalidateSegmentCounts(qc),
  });
}

// Refresh on conflicts too. The open editor retains the revision it started with.
export function useUpdateSegment() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ key, data }: { key: string; data: UpdateSegmentRequest }) =>
      segmentsApi.update(key, data),
    onSettled: () => invalidateQueryKeys(qc, segmentQueries.all(), changelogQueries.all()),
  });
}

export function useDeleteSegment() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ key, updatedAt }: Pick<Segment, 'key' | 'updatedAt'>) =>
      segmentsApi.remove(key, updatedAt),
    onSettled: () => invalidateSegmentCounts(qc),
  });
}

export function useImportSegmentData(segmentKey: string) {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: ImportSegmentDataRequest) => segmentsApi.data.import(segmentKey, data),
    onSettled: () => invalidateSegmentCounts(qc),
  });
}
