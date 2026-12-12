import { useMutation } from '@tanstack/react-query';

import type {
  MutationFunction,
  MutationFunctionContext,
  UseMutationOptions,
} from '@tanstack/react-query';

import { useWorkspaceStore } from '@/stores/workspace-store';

export function isCurrentWorkspaceMutation(context: MutationFunctionContext) {
  return context.mutationKey?.[1] === useWorkspaceStore.getState().workspaceGeneration;
}

function requireCurrentWorkspace(context: MutationFunctionContext) {
  if (!isCurrentWorkspaceMutation(context)) {
    throw new DOMException(
      'The active workspace changed before the request started.',
      'AbortError',
    );
  }
}

export function useWorkspaceMutation<TData, TVariables, TSnapshot = unknown>(
  options: UseMutationOptions<TData, Error, TVariables, TSnapshot> & {
    mutationFn: MutationFunction<TData, TVariables>;
  },
) {
  const generation = useWorkspaceStore((state) => state.workspaceGeneration);
  const { mutationFn, onMutate, onSuccess, onError, onSettled, ...rest } = options;

  return useMutation<TData, Error, TVariables, TSnapshot>({
    ...rest,
    // A new key detaches the observer instead of replacing the options of a pending mutation.
    mutationKey: ['workspace', generation, ...(rest.mutationKey ?? [])],
    mutationFn: (variables, context) => {
      requireCurrentWorkspace(context);
      return mutationFn(variables, context);
    },
    onMutate:
      onMutate &&
      ((variables, context) => {
        requireCurrentWorkspace(context);
        return onMutate(variables, context);
      }),
    onSuccess: (data, variables, snapshot, context) => {
      if (isCurrentWorkspaceMutation(context))
        return onSuccess?.(data, variables, snapshot, context);
    },
    onError: (error, variables, snapshot, context) => {
      if (isCurrentWorkspaceMutation(context))
        return onError?.(error, variables, snapshot, context);
    },
    onSettled: (...args) => {
      const [, , , , context] = args;
      if (isCurrentWorkspaceMutation(context)) return onSettled?.(...args);
    },
  });
}
