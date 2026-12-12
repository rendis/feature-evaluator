import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';

import { useUpdateFeature } from './feature-mutations';
import { useTogglePack } from './pack-mutations';
import { useUpdateSecurityPolicy } from './security-policy-mutations';

import type { Feature, Pack } from '@/api/types';
import type { ReactNode } from 'react';

import { featuresApi } from '@/api/features';
import { packsApi } from '@/api/packs';
import { securityPoliciesApi } from '@/api/security-policies';
import { queryClient } from '@/config/query-client';
import { expressionQueries } from '@/queries/expression-queries';
import { featureQueries } from '@/queries/feature-queries';
import { packQueries } from '@/queries/pack-queries';
import { useWorkspaceStore } from '@/stores/workspace-store';

const meta = {
  id: 'original',
  key: 'shared',
  name: 'Original',
  description: '',
  enabled: true,
  metadata: {},
  createdAt: '',
  createdBy: '',
  updatedAt: '',
  updatedBy: '',
};
const pack: Pack = { ...meta, featureKeys: [] };
const feature: Feature = {
  ...meta,
  tags: [],
  valueType: 'boolean',
  defaultValue: false,
  inputContract: { headers: [] },
};

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function setWorkspace(key: string) {
  useWorkspaceStore.getState().setWorkspace(key);
}

beforeEach(() => setWorkspace('workspace_a'));

afterEach(() => {
  act(() => {
    setWorkspace('');
    queryClient.clear();
  });
  vi.restoreAllMocks();
});

it('refreshes condition fields for direct and inherited features after toggling a pack', async () => {
  const keys = [feature.key, 'inherited'].map(
    (key) => expressionQueries.featureSchema(key).queryKey,
  );
  for (const key of keys)
    queryClient.setQueryData(key, {
      headers: [],
      requestBody: [],
      derived: [],
      advancedMode: false,
    });
  vi.spyOn(packsApi, 'toggle').mockResolvedValue({ message: 'ok', enabled: false });
  const { result } = renderHook(() => useTogglePack(), { wrapper: Wrapper });
  await act(async () => {
    await result.current.mutateAsync({ key: pack.key, enabled: false });
  });
  for (const key of keys) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
});

it('does not roll back a pack with the same key in the new workspace', async () => {
  const detail = packQueries.detail(pack.key).queryKey;
  queryClient.setQueryData(detail, pack);
  let rejectRequest: (reason: Error) => void = () => undefined;
  const toggle = vi.spyOn(packsApi, 'toggle').mockImplementation(
    () =>
      new Promise((_, reject) => {
        rejectRequest = reject;
      }),
  );
  const { result } = renderHook(() => useTogglePack(), { wrapper: Wrapper });
  let response: ReturnType<typeof packsApi.toggle> | undefined;
  act(() => {
    response = result.current.mutateAsync({ key: pack.key, enabled: false });
  });
  const failed = expect(response).rejects.toThrow('Late failure');
  await waitFor(() => expect(toggle).toHaveBeenCalled());
  expect(queryClient.getQueryData(detail)?.enabled).toBe(false);

  const nextPack = { ...pack, id: 'new', name: 'Different workspace' };
  act(() => {
    setWorkspace('workspace_b');
    queryClient.setQueryData(detail, nextPack);
  });
  await act(async () => {
    rejectRequest(new Error('Late failure'));
    await failed;
  });
  expect(queryClient.getQueryData(detail)).toEqual(nextPack);
  expect(queryClient.getQueryState(detail)?.isInvalidated).toBe(false);
});

it('drops a feature response from the previous visit when returning to that workspace', async () => {
  let resolveRequest: (result: Feature) => void = () => undefined;
  const update = vi.spyOn(featuresApi, 'update').mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
  );
  const { result } = renderHook(() => useUpdateFeature(), { wrapper: Wrapper });
  let response: Promise<Feature> | undefined;
  act(() => {
    response = result.current.mutateAsync({ key: feature.key, data: { name: 'Older' } });
  });
  await waitFor(() => expect(update).toHaveBeenCalled());

  const detail = featureQueries.detail(feature.key).queryKey;
  const nextFeature = { ...feature, name: 'Current' };
  act(() => {
    setWorkspace('workspace_b');
    setWorkspace('workspace_a');
    queryClient.setQueryData(detail, nextFeature);
  });
  await act(async () => {
    resolveRequest({ ...feature, name: 'Older' });
    await response;
  });
  expect(queryClient.getQueryData(detail)).toEqual(nextFeature);
});

it('does not submit a policy under another workspace membership', async () => {
  const update = vi.spyOn(securityPoliciesApi, 'update').mockResolvedValue({
    corsOrigins: { managed: [], inherited: [], effective: [] },
    updatedBy: 'owner',
  });
  const { result } = renderHook(() => useUpdateSecurityPolicy(), { wrapper: Wrapper });
  await act(async () => {
    const pending = result.current.mutateAsync({ corsOrigins: ['https://app.example.org'] });
    setWorkspace('workspace_b');
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
  expect(update).not.toHaveBeenCalled();
});

it('does not dispatch a pack toggle if the workspace changes while preparing it', async () => {
  let finishCancellation: () => void = () => undefined;
  const cancel = vi.spyOn(queryClient, 'cancelQueries').mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishCancellation = resolve;
      }),
  );
  const toggle = vi.spyOn(packsApi, 'toggle');
  const { result } = renderHook(() => useTogglePack(), { wrapper: Wrapper });
  let response: ReturnType<typeof packsApi.toggle> | undefined;
  act(() => {
    response = result.current.mutateAsync({ key: pack.key, enabled: false });
  });
  const aborted = expect(response).rejects.toMatchObject({ name: 'AbortError' });
  await waitFor(() => expect(cancel).toHaveBeenCalled());

  const detail = packQueries.detail(pack.key).queryKey;
  act(() => {
    setWorkspace('workspace_b');
    queryClient.setQueryData(detail, pack);
  });
  await act(async () => {
    finishCancellation();
    await aborted;
  });
  expect(toggle).not.toHaveBeenCalled();
  expect(queryClient.getQueryData(detail)?.enabled).toBe(true);
});
