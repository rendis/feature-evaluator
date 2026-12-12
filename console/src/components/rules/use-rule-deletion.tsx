import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import type { Rule } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { useDeleteRule } from '@/mutations/rule-mutations';

type Target = Pick<Rule, 'id' | 'name' | 'updatedAt'>;

// Pin the selected revision even if a background refetch replaces the row.
export function useRuleDeletion(featureKey: string, onDeleted?: () => void) {
  const { t } = useTranslation('rules');
  const [target, setTarget] = useState<Target | null>(null);
  const remove = useDeleteRule(featureKey);
  const confirm = () => {
    if (!target || remove.isPending) return;
    remove.mutate(
      { ruleId: target.id, expectedUpdatedAt: target.updatedAt },
      {
        onSuccess: () => {
          toast.success(t('delete.success'));
          onDeleted?.();
        },
        onError: (error) =>
          toast.error(
            t(
              error instanceof ApiClientError && error.status === 409
                ? 'delete.conflict'
                : 'delete.error',
            ),
          ),
      },
    );
  };
  return {
    request: (rule: Target) => {
      if (!remove.isPending) setTarget(rule);
    },
    pending: remove.isPending,
    dialog: (
      <ConfirmDialog
        open={!!target}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        title={t('delete.title')}
        description={t('delete.description', { name: target?.name ?? '' })}
        variant="destructive"
        onConfirm={confirm}
        loading={remove.isPending}
      />
    ),
  };
}
