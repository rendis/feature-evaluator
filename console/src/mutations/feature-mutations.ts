import { useQueryClient } from '@tanstack/react-query';

import { isCurrentWorkspaceMutation, useWorkspaceMutation } from './workspace-mutation';

import type { CreateFeatureRequest, UpdateFeatureRequest } from '@/api/features';
import type { Feature, FeatureListItem, PaginatedResponse } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { featuresApi } from '@/api/features';
import { changelogQueries } from '@/queries/changelog-queries';
import { dashboardQueries } from '@/queries/dashboard-queries';
import { experimentQueries } from '@/queries/experiment-queries';
import { expressionQueries } from '@/queries/expression-queries';
import { featureQueries } from '@/queries/feature-queries';
import { invalidateQueryKeys } from '@/queries/invalidate';
import { packQueries } from '@/queries/pack-queries';
import { scheduleQueries } from '@/queries/schedule-queries';

type FeatureListCache = PaginatedResponse<FeatureListItem> | FeatureListItem[];

function invalidateFeatureLists(client: ReturnType<typeof useQueryClient>) {
  return invalidateQueryKeys(
    client,
    featureQueries.lists(),
    dashboardQueries.stats().queryKey,
    dashboardQueries.activity().queryKey,
    changelogQueries.all(),
  );
}

function patchFeatureListCaches(
  qc: ReturnType<typeof useQueryClient>,
  updater: (item: FeatureListItem) => FeatureListItem | null,
) {
  qc.setQueriesData<FeatureListCache>({ queryKey: featureQueries.lists() }, (current) => {
    if (!current) {
      return current;
    }

    const data = (Array.isArray(current) ? current : current.data)
      .map(updater)
      .filter((item): item is FeatureListItem => item !== null);
    return Array.isArray(current) ? data : { ...current, data };
  });
}

function mergeFeatureIntoListItem(item: FeatureListItem, feature: Feature): FeatureListItem {
  const shared = {
    ...item,
    id: feature.id,
    key: feature.key,
    name: feature.name,
    description: feature.description,
    enabled: feature.enabled,
    valueType: feature.valueType,
    tags: feature.tags,
    environments: feature.environments,
    accessPolicy: feature.accessPolicy,
    authProfileKey: feature.authProfileKey,
    ruleCount: feature.ruleCount ?? feature.rules?.length ?? 0,
    createdAt: feature.createdAt,
    updatedAt: feature.updatedAt,
    createdBy: feature.createdBy,
    updatedBy: feature.updatedBy,
  };

  if ('packCount' in item) {
    return shared;
  }

  return {
    ...shared,
    defaultValue: feature.defaultValue,
    metadata: feature.metadata,
    activeFrom: feature.activeFrom,
    activeUntil: feature.activeUntil,
    inputContract: feature.inputContract,
    packs: feature.packs,
    rules: feature.rules,
  } satisfies Feature;
}

export function useCreateFeature() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (data: CreateFeatureRequest) => featuresApi.create(data),
    onSuccess: (feature) => {
      qc.setQueryData(featureQueries.detail(feature.key).queryKey, feature);
      return invalidateFeatureLists(qc);
    },
  });
}

export function useUpdateFeature() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ key, data }: { key: string; data: UpdateFeatureRequest }) =>
      featuresApi.update(key, data),
    onError: (error, { key }) => {
      if (error instanceof ApiClientError && error.status === 409) {
        return invalidateQueryKeys(
          qc,
          featureQueries.detail(key).queryKey,
          featureQueries.lists(),
          expressionQueries.featureSchema(key).queryKey,
        );
      }
    },
    onSuccess: (feature) => {
      qc.setQueryData(featureQueries.detail(feature.key).queryKey, feature);
      patchFeatureListCaches(qc, (item) =>
        item.key === feature.key ? mergeFeatureIntoListItem(item, feature) : item,
      );
      return Promise.all([
        invalidateFeatureLists(qc),
        invalidateQueryKeys(qc, expressionQueries.featureSchema(feature.key).queryKey),
      ]);
    },
  });
}

export function useDeleteFeature() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: (key: string) => featuresApi.remove(key),
    onSuccess: (_data, key) => {
      qc.removeQueries({ queryKey: featureQueries.detail(key).queryKey });
      qc.removeQueries({ queryKey: scheduleQueries.list(key).queryKey });
      qc.removeQueries({ queryKey: expressionQueries.featureSchema(key).queryKey });
      // Results are only keyed by experiment ID and can outlive their corresponding list entry.
      qc.removeQueries({ queryKey: experimentQueries.all() });
      // A cached feature key in a pack must not point at a later feature with the same key.
      qc.removeQueries({ queryKey: packQueries.list().queryKey.slice(0, -1) });
      qc.removeQueries({ queryKey: packQueries.detail('').queryKey.slice(0, -1) });
      patchFeatureListCaches(qc, (item) => (item.key === key ? null : item));
      return invalidateFeatureLists(qc);
    },
  });
}

export function useToggleFeature() {
  const qc = useQueryClient();
  return useWorkspaceMutation({
    mutationFn: ({ key, enabled }: { key: string; enabled: boolean }) =>
      featuresApi.toggle(key, enabled),
    onMutate: async ({ key, enabled }, context) => {
      await Promise.all([
        qc.cancelQueries({ queryKey: featureQueries.lists() }),
        qc.cancelQueries({ queryKey: featureQueries.detail(key).queryKey }),
      ]);
      if (!isCurrentWorkspaceMutation(context)) return;

      const previousLists = qc.getQueriesData<FeatureListCache>({
        queryKey: featureQueries.lists(),
      });
      const previousDetail = qc.getQueryData<Feature>(featureQueries.detail(key).queryKey);

      if (previousDetail) {
        qc.setQueryData(featureQueries.detail(key).queryKey, { ...previousDetail, enabled });
      }
      patchFeatureListCaches(qc, (item) => (item.key === key ? { ...item, enabled } : item));

      return { key, previousDetail, previousLists };
    },
    onError: (_err, _vars, context) => {
      if (context?.previousDetail) {
        qc.setQueryData(featureQueries.detail(context.key).queryKey, context.previousDetail);
      }
      for (const [queryKey, data] of context?.previousLists ?? []) {
        qc.setQueryData(queryKey, data);
      }
    },
    onSettled: async (_data, _error, variables) => {
      await Promise.all([
        invalidateFeatureLists(qc),
        qc.invalidateQueries({
          queryKey: featureQueries.detail(variables.key).queryKey,
          exact: true,
        }),
      ]);
    },
  });
}
