import { useState } from 'react';
import { useTranslation } from 'react-i18next';

export function BuilderPreview({
  summary,
  payload,
  error,
}: {
  summary: () => string;
  payload: () => unknown;
  error: string | null;
}) {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(false);
  return (
    <details className="mt-6 border-t pt-5" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-semibold">
        {t('builder.advancedTitle')}
      </summary>
      {open && (
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('builder.humanSummary')}</p>
            <p className="text-muted-foreground text-sm wrap-anywhere">{summary()}</p>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('builder.generatedPayload')}</p>
            <pre className="fe-editor max-h-96 overflow-auto whitespace-pre-wrap break-all p-3 text-xs">
              {error ?? JSON.stringify(payload(), null, 2)}
            </pre>
          </div>
        </div>
      )}
    </details>
  );
}
