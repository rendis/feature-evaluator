import { useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { Experiment } from '@/api/types';

import { ExperimentDashboard } from '@/components/experiments/experiment-dashboard';
import { ExperimentDetailHeader } from '@/components/experiments/experiment-detail-header';
import { ExperimentForm } from '@/components/experiments/experiment-form';
import { usePermissions } from '@/hooks/use-permissions';
import { featureQueries } from '@/queries/feature-queries';

export function ExperimentDetail({ experiment }: { experiment: Experiment }) {
  const { t } = useTranslation('experiments');
  const { can } = usePermissions();
  const readOnly = !can('experiments.write');
  const [draftBusy, setDraftBusy] = useState(false);

  const isDraft = experiment.status === 'draft';

  return (
    <div className="space-y-6">
      <ExperimentDetailHeader experiment={experiment} draftBusy={isDraft && draftBusy} />

      {(isDraft || draftBusy) && (
        <div>
          <h2 className="mb-4 text-lg font-semibold">
            {t(readOnly ? 'form.draftDetails' : 'form.editTitle')}
          </h2>
          {!isDraft && (
            <p
              role="alert"
              className="mb-4 rounded-md border border-warning/40 bg-warning/5 p-3 text-sm"
            >
              {t('form.draftStatusChanged')}
            </p>
          )}
          <DraftForm experiment={experiment} readOnly={readOnly} onDraftBusyChange={setDraftBusy} />
        </div>
      )}
      {!isDraft && (
        <div>
          <h2 className="mb-4 text-lg font-semibold">{t('results.title')}</h2>
          <ExperimentDashboard experiment={experiment} />
        </div>
      )}
    </div>
  );
}

function DraftForm({
  experiment,
  readOnly,
  onDraftBusyChange,
}: {
  experiment: Experiment;
  readOnly: boolean;
  onDraftBusyChange: (busy: boolean) => void;
}) {
  const { data: feature } = useSuspenseQuery(featureQueries.detail(experiment.featureKey));
  return (
    <ExperimentForm
      experiment={experiment}
      features={[feature]}
      readOnly={readOnly}
      onDraftBusyChange={onDraftBusyChange}
    />
  );
}
