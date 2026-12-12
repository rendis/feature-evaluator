import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import type { Experiment } from '@/api/types';

import { ExperimentStatusBadge } from '@/components/experiments/experiment-status-badge';
import { Badge } from '@/components/ui/badge';
import { useLocaleFormatters } from '@/hooks/use-locale-formatters';

interface ExperimentListProps {
  experiments: Experiment[];
}

export function ExperimentList({ experiments }: ExperimentListProps) {
  const { t } = useTranslation('experiments');
  const { formatDate } = useLocaleFormatters();

  return (
    <div className="space-y-2">
      {experiments.map((exp) => (
        <Link
          key={exp.id}
          to="/experiments/$experimentId"
          params={{ experimentId: exp.id }}
          className="flex flex-col gap-2 rounded-md border p-4 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-start sm:justify-between"
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 break-words font-medium">{exp.name}</span>
              <ExperimentStatusBadge status={exp.status} />
              {exp.winnerKey && (
                <Badge variant="success" className="max-w-full break-all">
                  {t('winner')}: {exp.winnerKey}
                </Badge>
              )}
            </div>
            <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span>
                {t('featureKey')}: <span className="break-all font-mono">{exp.featureKey}</span>
              </span>
              <span>{t('variantCount', { count: exp.variants.length })}</span>
            </div>
          </div>
          <span className="text-muted-foreground shrink-0 text-xs">
            {formatDate(exp.createdAt)}
          </span>
        </Link>
      ))}
    </div>
  );
}
