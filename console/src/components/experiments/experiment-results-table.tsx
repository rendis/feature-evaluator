import { useTranslation } from 'react-i18next';

import type { ExperimentResults } from '@/api/types';

import { Badge } from '@/components/ui/badge';
import { useLocaleFormatters } from '@/hooks/use-locale-formatters';

interface ExperimentResultsTableProps {
  results: ExperimentResults;
  winnerKey?: string;
  showConversions: boolean;
}

export function ExperimentResultsTable({
  results,
  winnerKey,
  showConversions,
}: ExperimentResultsTableProps) {
  const { t } = useTranslation('experiments');
  const { formatNumber } = useLocaleFormatters();
  const percent = (value: number) =>
    formatNumber(value, { style: 'percent', maximumFractionDigits: 2 });
  const columnKeys = showConversions
    ? ['variant', 'exposures', 'conversions', 'conversionRate', 'confidence']
    : ['variant', 'exposures'];

  return (
    <div className="space-y-4">
      <ResultsSummary results={results} showConversions={showConversions} />
      <div
        tabIndex={0}
        role="region"
        aria-label={t('results.title')}
        className="overflow-x-auto focus-visible:ring-2 focus-visible:ring-ring"
      >
        <table className="w-full min-w-max text-sm">
          <thead>
            <tr className="border-b">
              {columnKeys.map((key) => (
                <th
                  key={key}
                  scope="col"
                  className="px-2 py-2 text-right font-medium first:text-left"
                >
                  {t(`results.${key}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {results.variants.map((v) => (
              <tr key={v.variantKey} className="border-b">
                <th scope="row" className="max-w-48 break-all px-2 py-2 text-left font-normal">
                  <span className="font-mono">{v.variantKey}</span>
                  {v.variantKey === winnerKey && (
                    <Badge variant="success" className="ml-2">
                      {t('winner')}
                    </Badge>
                  )}
                </th>
                <td className="px-2 py-2 text-right">{formatNumber(v.exposures)}</td>
                {showConversions && (
                  <>
                    <td className="px-2 py-2 text-right">{formatNumber(v.conversions)}</td>
                    <td className="px-2 py-2 text-right">
                      {v.exposures ? percent(v.conversionRate) : '—'}
                    </td>
                    <td className="text-muted-foreground px-2 py-2 text-right">
                      {v.exposures
                        ? `${percent(v.confidenceLow)} – ${percent(v.confidenceHigh)}`
                        : '—'}
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ResultsSummary({ results, showConversions }: ExperimentResultsTableProps) {
  const { t } = useTranslation('experiments');
  const { formatNumber } = useLocaleFormatters();
  return (
    <div className="flex flex-wrap items-center gap-4 text-sm">
      <span>
        {t('results.totalExposures')}: <strong>{formatNumber(results.totalExposures)}</strong>
      </span>
      {showConversions && (
        <span>
          {t('results.totalConversions')}: <strong>{formatNumber(results.totalConversions)}</strong>
        </span>
      )}
      {showConversions && results.isSignificant && (
        <Badge variant="success">{t('results.significant')}</Badge>
      )}
    </div>
  );
}
