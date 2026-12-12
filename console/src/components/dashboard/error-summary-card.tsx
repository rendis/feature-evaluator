import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, CircleCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { DashboardQuery } from './dashboard-query';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useLocaleFormatters } from '@/hooks/use-locale-formatters';
import { dashboardQueries } from '@/queries/dashboard-queries';

export function ErrorSummaryCard() {
  const { t } = useTranslation('dashboard');
  const { formatNumber } = useLocaleFormatters();
  const query = useQuery(dashboardQueries.errorSummary());

  return (
    <DashboardQuery query={query}>
      {(data) => (
        <section className="bg-card min-w-0 rounded-xl border">
          <div className="flex items-center justify-between border-b px-4 py-4">
            <div className="flex items-center gap-2">
              {data.total ? (
                <AlertTriangle aria-hidden="true" className="text-destructive size-4" />
              ) : (
                <CircleCheck aria-hidden="true" className="text-success size-4" />
              )}
              <h2 className="text-sm font-semibold">{t('errors.title')}</h2>
            </div>
            <Badge variant={data.total > 0 ? 'destructive' : 'secondary'}>
              {formatNumber(data.total)}
            </Badge>
          </div>
          <div className="p-4">
            {data.byType.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t('errors.empty')}</p>
            ) : (
              <div className="space-y-2">
                {data.byType.map((entry) => (
                  <div key={entry.type} className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground wrap-anywhere">
                      {t(`errors.types.${entry.type}`, entry.type)}
                    </span>
                    <span className="font-medium">{formatNumber(entry.count)}</span>
                  </div>
                ))}
              </div>
            )}
            <Button variant="outline" asChild className="mt-4 w-full">
              <Link to="/audit">{t('errors.viewAll')}</Link>
            </Button>
          </div>
        </section>
      )}
    </DashboardQuery>
  );
}
