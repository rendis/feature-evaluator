import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';

interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  onBack?: () => void;
}

export function PageHeader({ title, description, actions, onBack }: PageHeaderProps) {
  const { t } = useTranslation('common');
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2">
        {onBack ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('actions.back')}
            onClick={onBack}
            className="shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
        ) : null}
        <div className="min-w-0 wrap-anywhere">
          <h1 className="text-content-strong text-2xl font-bold tracking-tight">{title}</h1>
          {description ? <p className="text-content-muted mt-1 text-sm">{description}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
