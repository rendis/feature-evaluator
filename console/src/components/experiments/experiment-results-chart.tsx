import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import type { ExperimentResults } from '@/api/types';

import { useLocaleFormatters } from '@/hooks/use-locale-formatters';

interface ExperimentResultsChartProps {
  results: ExperimentResults;
}

export function ExperimentResultsChart({ results }: ExperimentResultsChartProps) {
  const { t } = useTranslation('experiments');
  const { formatNumber } = useLocaleFormatters();

  const data = results.variants.map((v) => ({
    name: v.variantKey,
    rate: v.exposures ? v.conversionRate : null,
  }));

  return (
    <div className="h-64 w-full min-w-0">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis
            dataKey="name"
            tickFormatter={(name: string) => (name.length > 14 ? `${name.slice(0, 13)}…` : name)}
          />
          <YAxis tickFormatter={(value: number) => formatNumber(value, { style: 'percent' })} />
          <Tooltip
            formatter={(value) =>
              typeof value === 'number'
                ? formatNumber(value, { style: 'percent', maximumFractionDigits: 2 })
                : value
            }
          />
          <Bar
            name={t('results.conversionRate')}
            dataKey="rate"
            fill="var(--primary)"
            radius={[4, 4, 0, 0]}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
