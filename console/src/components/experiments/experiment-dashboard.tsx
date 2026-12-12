import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { experimentErrorMessage } from './experiment-error';

import type { Experiment } from '@/api/types';

import { ExperimentResultsChart } from '@/components/experiments/experiment-results-chart';
import { ExperimentResultsTable } from '@/components/experiments/experiment-results-table';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { usePermissions } from '@/hooks/use-permissions';
import { useDeclareWinner } from '@/mutations/experiment-mutations';
import { experimentQueries } from '@/queries/experiment-queries';

interface ExperimentDashboardProps {
  experiment: Experiment;
}

export function ExperimentDashboard({ experiment }: ExperimentDashboardProps) {
  const { t } = useTranslation('experiments');
  const { can } = usePermissions();
  const {
    data: results,
    error,
    isPending,
    isFetching,
    refetch,
  } = useQuery(experimentQueries.results(experiment.id));
  if (isPending) {
    return (
      <div role="status" aria-label={t('results.loading')}>
        <LoadingSkeleton rows={3} />
      </div>
    );
  }

  const primaryMetric = experiment.metrics[0];
  return (
    <div className="min-w-0 space-y-6">
      {error && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border p-4">
          <p role="alert" className="text-sm">
            {experimentErrorMessage(error, t, 'results.error')}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            {t('actions.retry', { ns: 'common' })}
          </Button>
        </div>
      )}
      {results && (
        <>
          <p className="text-muted-foreground break-words text-sm">
            {primaryMetric
              ? t('results.metric', { name: primaryMetric.name, key: primaryMetric.key })
              : t('results.noMetric')}
          </p>
          {results.totalExposures === 0 ? (
            <p className="text-muted-foreground text-sm">{t('results.noExposures')}</p>
          ) : primaryMetric ? (
            <ExperimentResultsChart results={results} />
          ) : null}
          <ExperimentResultsTable
            results={results}
            winnerKey={experiment.winnerKey}
            showConversions={Boolean(primaryMetric)}
          />
        </>
      )}

      <ExperimentWinner
        experiment={experiment}
        canDeclare={
          Boolean(results) &&
          can('experiments.write') &&
          experiment.status === 'completed' &&
          !experiment.winnerKey
        }
      />
    </div>
  );
}

function ExperimentWinner({
  experiment,
  canDeclare,
}: ExperimentDashboardProps & { canDeclare: boolean }) {
  const { t } = useTranslation('experiments');
  const declareWinner = useDeclareWinner();
  const [winnerCandidate, setWinnerCandidate] = useState<string | null>(null);

  const handleDeclareWinner = () => {
    if (!winnerCandidate) return;
    declareWinner.mutate(
      { id: experiment.id, variantKey: winnerCandidate },
      {
        onSuccess: () => {
          toast.success(t('actions.winnerDeclared'));
          setWinnerCandidate(null);
        },
        onError: (error) => toast.error(experimentErrorMessage(error, t, 'actions.winnerError')),
      },
    );
  };

  return (
    <>
      {canDeclare && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">{t('actions.declareWinner')}</h3>
          <div className="flex flex-wrap gap-2">
            {experiment.variants.map((v) => (
              <Button
                key={v.key}
                type="button"
                className="h-auto max-w-full whitespace-normal break-all"
                disabled={declareWinner.isPending}
                variant="outline"
                size="sm"
                onClick={() => setWinnerCandidate(v.key)}
              >
                {v.key}
              </Button>
            ))}
          </div>
        </div>
      )}

      {experiment.winnerKey && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{t('winner')}:</span>
          <Badge variant="success" className="max-w-full break-all font-mono">
            {experiment.winnerKey}
          </Badge>
        </div>
      )}

      <ConfirmDialog
        open={canDeclare && !!winnerCandidate}
        onOpenChange={(open) => !open && setWinnerCandidate(null)}
        title={t('actions.declareWinner')}
        description={t('actions.declareWinnerConfirm', { variant: winnerCandidate })}
        onConfirm={handleDeclareWinner}
        loading={declareWinner.isPending}
      />
    </>
  );
}
