import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { experimentErrorMessage } from './experiment-error';

import type { Experiment } from '@/api/types';

import { ExperimentStatusBadge } from '@/components/experiments/experiment-status-badge';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { Button } from '@/components/ui/button';
import { usePermissions } from '@/hooks/use-permissions';
import {
  useCompleteExperiment,
  usePauseExperiment,
  useStartExperiment,
} from '@/mutations/experiment-mutations';

interface ExperimentDetailHeaderProps {
  experiment: Experiment;
  draftBusy?: boolean;
}

export function ExperimentDetailHeader({ experiment, draftBusy }: ExperimentDetailHeaderProps) {
  const { t } = useTranslation('experiments');
  const { can } = usePermissions();
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="break-words text-2xl font-bold">{experiment.name}</h1>
          <ExperimentStatusBadge status={experiment.status} />
        </div>
        {experiment.description && (
          <p className="text-muted-foreground mt-1 break-words">{experiment.description}</p>
        )}
        <p className="text-muted-foreground mt-1 text-sm">
          {t('featureKey')}: <span className="break-all font-mono">{experiment.featureKey}</span>
        </p>
      </div>
      {can('experiments.write') && (
        <ExperimentActions experiment={experiment} draftBusy={draftBusy} />
      )}
    </div>
  );
}

function ExperimentActions({ experiment, draftBusy }: ExperimentDetailHeaderProps) {
  const { t } = useTranslation('experiments');
  const [confirm, setConfirm] = useState<'start' | 'complete' | null>(null);
  const startExperiment = useStartExperiment();
  const pauseExperiment = usePauseExperiment();
  const completeExperiment = useCompleteExperiment();

  const confirmAction = confirmationFor(experiment, confirm);
  const isPending =
    startExperiment.isPending || pauseExperiment.isPending || completeExperiment.isPending;

  const handleStart = () => {
    startExperiment.mutate(experiment.id, {
      onSuccess: () => toast.success(t('actions.started')),
      onError: (error) => toast.error(experimentErrorMessage(error, t, 'actions.startError')),
    });
  };

  const handlePause = () => {
    pauseExperiment.mutate(experiment.id, {
      onSuccess: () => toast.success(t('actions.paused')),
      onError: (error) => toast.error(experimentErrorMessage(error, t, 'actions.pauseError')),
    });
  };

  const handleComplete = () => {
    completeExperiment.mutate(experiment.id, {
      onSuccess: () => toast.success(t('actions.completed')),
      onError: (error) => toast.error(experimentErrorMessage(error, t, 'actions.completeError')),
    });
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        {(experiment.status === 'draft' || experiment.status === 'paused') && (
          <Button
            type="button"
            onClick={() => setConfirm('start')}
            disabled={isPending || draftBusy}
            aria-describedby={draftBusy ? 'experiment-start-hint' : undefined}
          >
            {t(experiment.status === 'paused' ? 'actions.resume' : 'actions.start')}
          </Button>
        )}
        {draftBusy && (
          <p id="experiment-start-hint" className="text-muted-foreground basis-full text-sm">
            {t('actions.startRequiresSave')}
          </p>
        )}
        {experiment.status === 'running' && (
          <Button type="button" variant="outline" onClick={handlePause} disabled={isPending}>
            {t('actions.pause')}
          </Button>
        )}
        {(experiment.status === 'running' || experiment.status === 'paused') && (
          <Button
            type="button"
            variant="destructive"
            onClick={() => setConfirm('complete')}
            disabled={isPending}
          >
            {t('actions.complete')}
          </Button>
        )}
      </div>
      {confirm && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirm(null);
          }}
          title={t(`confirm.${confirmAction}.title`)}
          description={t(`confirm.${confirmAction}.description`)}
          confirmLabel={t(`actions.${confirmAction}`)}
          variant={confirm === 'complete' ? 'destructive' : 'default'}
          onConfirm={confirm === 'complete' ? handleComplete : handleStart}
        />
      )}
    </>
  );
}

function confirmationFor(experiment: Experiment, action: 'start' | 'complete' | null) {
  return action === 'start' && experiment.status === 'paused' ? 'resume' : action;
}
