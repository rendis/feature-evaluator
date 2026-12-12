import { ArrowLeft, ArrowRight, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface BuilderStep<T> {
  id: T;
  icon: LucideIcon;
  label: string;
}

export function BuilderSteps<T extends string>({
  steps,
  active,
  onChange,
}: {
  steps: BuilderStep<T>[];
  active: T;
  onChange: (id: T) => void;
}) {
  const { t } = useTranslation('common');
  const index = steps.findIndex((step) => step.id === active);
  const previous = steps[index - 1];
  const next = steps[index + 1];
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b pb-3 sm:mb-6">
      <div
        className={cn(
          'fe-tablist grid w-full sm:flex sm:w-auto sm:flex-wrap',
          steps.length === 3 ? 'grid-cols-3' : 'grid-cols-2',
        )}
      >
        {steps.map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => onChange(id)}
            data-active={id === active}
            aria-pressed={id === active}
            className="fe-tab-trigger min-w-0 justify-center px-1 text-xs sm:px-3 sm:text-sm"
          >
            <Icon className={cn('size-4 shrink-0', steps.length === 3 && 'hidden sm:inline')} />
            {label}
          </button>
        ))}
      </div>
      <div className="flex w-full items-center justify-between gap-1 sm:w-auto">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!previous}
          onClick={() => previous && onChange(previous.id)}
        >
          <ArrowLeft />
          {t('pagination.previous')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!next}
          onClick={() => next && onChange(next.id)}
        >
          {t('pagination.next')}
          <ArrowRight />
        </Button>
      </div>
    </div>
  );
}
