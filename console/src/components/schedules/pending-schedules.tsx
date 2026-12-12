import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import type { ScheduledChange } from '@/api/schedules';

import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAppLocale, useLocaleFormatters } from '@/hooks/use-locale-formatters';
import { usePermissions } from '@/hooks/use-permissions';
import { useCancelSchedule } from '@/mutations/schedule-mutations';
import { changelogQueries } from '@/queries/changelog-queries';
import { dashboardQueries } from '@/queries/dashboard-queries';
import { featureQueries } from '@/queries/feature-queries';
import { scheduleQueries } from '@/queries/schedule-queries';

function formatCountdown(targetDate: string): string {
  const diff = new Date(targetDate).getTime() - Date.now();
  if (diff < 60_000) return '< 1m';

  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
  const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0 || parts.length === 0) parts.push(`${minutes}m`);
  return parts.join(' ');
}

function formatCountdownParts(targetDate: string, locale: 'es' | 'en'): string {
  const countdown = formatCountdown(targetDate);
  return locale === 'en'
    ? countdown
    : countdown.replace('d', ' d').replace('h', ' h').replace('m', ' min').trim();
}

function ScheduleCard({ schedule }: { schedule: ScheduledChange }) {
  const { t } = useTranslation('schedules');
  const locale = useAppLocale();
  const { can } = usePermissions();
  const cancelSchedule = useCancelSchedule(schedule.featureKey);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [countdown, setCountdown] = useState(formatCountdownParts(schedule.scheduledAt, locale));

  useEffect(() => {
    const interval = setInterval(() => {
      setCountdown(formatCountdownParts(schedule.scheduledAt, locale));
    }, 60_000);
    return () => clearInterval(interval);
  }, [locale, schedule.scheduledAt]);

  const handleCancel = () => {
    cancelSchedule.mutate(schedule.id, {
      onSuccess: () => {
        toast.success(t('cancel.success'));
        setCancelOpen(false);
      },
      onError: () => toast.error(t('cancel.error')),
    });
  };

  const statusVariant =
    schedule.status === 'failed'
      ? 'danger-soft'
      : schedule.status === 'pending'
        ? 'warning'
        : 'secondary';

  return (
    <>
      <div className="fe-panel flex items-center justify-between gap-2 p-3 wrap-anywhere">
        <div className="flex items-center gap-3">
          <Clock className="text-muted-foreground h-4 w-4 shrink-0" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{t(`changeTypes.${schedule.changeType}`)}</span>
              <Badge variant={statusVariant} className="text-xs">
                {t(`status.${schedule.status}`)}
              </Badge>
              {schedule.status === 'pending' && (
                <span className="text-muted-foreground text-xs font-mono">
                  {t('countdown.in')} {countdown}
                </span>
              )}
            </div>
            <ScheduleTiming schedule={schedule} />
          </div>
        </div>
        {schedule.status === 'pending' && can('features.write') && (
          <Button
            type="button"
            aria-label={t('cancel.title')}
            variant="ghost"
            size="icon"
            className="text-destructive size-9 shrink-0"
            onClick={() => setCancelOpen(true)}
          >
            <X className="h-3 w-3" />
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title={t('cancel.title')}
        description={t('cancel.description')}
        variant="destructive"
        onConfirm={handleCancel}
        loading={cancelSchedule.isPending}
      />
    </>
  );
}

function ScheduleTiming({ schedule }: { schedule: ScheduledChange }) {
  const { t } = useTranslation('schedules');
  const { formatDateTime } = useLocaleFormatters();
  return (
    <>
      <p className="text-muted-foreground text-xs">
        {t('scheduledFor')} {formatDateTime(schedule.scheduledAt)}
        {' - '}
        {t('scheduledBy')} {schedule.createdBy}
      </p>
      {schedule.status === 'failed' && (
        <p className="mt-1 text-xs text-destructive">
          {schedule.executedAt
            ? t('failure.at', { date: formatDateTime(schedule.executedAt) })
            : t('failure.message')}
        </p>
      )}
    </>
  );
}

function nextCheck(changes?: ScheduledChange[]): number | false {
  let delay = Infinity;
  for (const item of changes ?? []) {
    if (item.status !== 'pending' && item.status !== 'executing') continue;
    const remaining = Date.parse(item.scheduledAt) - Date.now();
    // A worker runs every 30 seconds. Only poll while waiting for a due change.
    delay = Math.min(delay, remaining <= -60_000 ? 60_000 : Math.max(5_000, remaining));
  }
  return Number.isFinite(delay) ? Math.min(delay, 2_147_483_647) : false;
}

interface PendingSchedulesProps {
  featureKey: string;
}

export function PendingSchedules({ featureKey }: PendingSchedulesProps) {
  const { t } = useTranslation('schedules');
  const qc = useQueryClient();
  const previous = useRef<ScheduledChange[]>([]);
  const { data: schedules } = useQuery({
    ...scheduleQueries.list(featureKey),
    refetchInterval: ({ state }) => nextCheck(state.data),
  });

  useEffect(() => {
    if (!schedules) return;
    const completed = schedules.some(
      (item) =>
        item.status === 'completed' &&
        previous.current.some(
          (old) => old.id === item.id && (old.status === 'pending' || old.status === 'executing'),
        ),
    );
    previous.current = schedules;
    if (!completed) return;
    void qc.invalidateQueries({ queryKey: featureQueries.detail(featureKey).queryKey });
    void qc.invalidateQueries({ queryKey: featureQueries.lists() });
    void qc.invalidateQueries({ queryKey: dashboardQueries.all() });
    void qc.invalidateQueries({ queryKey: changelogQueries.all() });
  }, [featureKey, qc, schedules]);

  if (!schedules) return null;

  const visibleSchedules = schedules.filter(
    (s) => s.status === 'pending' || s.status === 'executing' || s.status === 'failed',
  );

  if (visibleSchedules.length === 0) return null;

  return (
    <div className="space-y-3">
      <h2 className="text-lg font-semibold">
        {t('title')}
        <span className="text-muted-foreground ml-2 text-sm font-normal">
          ({visibleSchedules.length})
        </span>
      </h2>
      <div className="space-y-2">
        {visibleSchedules.map((schedule) => (
          <ScheduleCard key={schedule.id} schedule={schedule} />
        ))}
      </div>
    </div>
  );
}
