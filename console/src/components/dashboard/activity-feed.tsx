import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { DashboardQuery } from './dashboard-query';

import type { RecentActivity } from '@/api/dashboard';

import { useLocaleFormatters } from '@/hooks/use-locale-formatters';
import { dashboardQueries } from '@/queries/dashboard-queries';

function ActivityItem({ item }: { item: RecentActivity }) {
  const { formatDateTime } = useLocaleFormatters();
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-3 text-sm">
      <div className="min-w-0 wrap-anywhere">
        <Link
          to="/features/$featureKey"
          params={{ featureKey: item.featureKey }}
          className="text-content-strong hover:text-primary font-medium hover:underline"
        >
          {item.description || item.featureKey}
        </Link>
        <p className="text-muted-foreground text-xs">
          {item.featureKey}
          {item.createdBy && <> &middot; {item.createdBy}</>}
        </p>
      </div>
      <time dateTime={item.createdAt} className="text-muted-foreground text-xs">
        {formatDateTime(item.createdAt)}
      </time>
    </li>
  );
}

export function ActivityFeed() {
  const { t } = useTranslation('dashboard');
  const query = useQuery(dashboardQueries.activity());
  return (
    <section className="bg-card min-w-0 rounded-xl border">
      <h2 className="border-b px-4 py-4 text-sm font-semibold">{t('activity.title')}</h2>
      <DashboardQuery query={query}>
        {(activities) =>
          activities.length === 0 ? (
            <p className="text-muted-foreground p-6 text-center text-sm">{t('activity.empty')}</p>
          ) : (
            <ul className="divide-y px-4">
              {activities.map((item) => (
                <ActivityItem key={item.id} item={item} />
              ))}
            </ul>
          )
        }
      </DashboardQuery>
    </section>
  );
}
