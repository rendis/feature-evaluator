import { Plus, Trash2 } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import type { ExperimentMetric } from '@/api/types';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface MetricEditorProps {
  metrics: ExperimentMetric[];
  onChange: (metrics: ExperimentMetric[]) => void;
  disabled?: boolean;
}

export function MetricEditor({ metrics, onChange, disabled }: MetricEditorProps) {
  const { t } = useTranslation('experiments');
  const id = useId();

  const addMetric = () => {
    onChange([...metrics, { key: '', name: '', description: '' }]);
  };

  const removeMetric = (index: number) => {
    onChange(metrics.filter((_, i) => i !== index));
  };

  const updateMetric = (index: number, field: keyof ExperimentMetric, value: string) => {
    const updated = metrics.map((m, i) => (i === index ? { ...m, [field]: value } : m));
    onChange(updated);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label>{t('form.metrics')}</Label>
        <Button type="button" variant="outline" size="sm" onClick={addMetric} disabled={disabled}>
          <Plus className="mr-1 h-3 w-3" />
          {t('form.addMetric')}
        </Button>
      </div>
      {metrics.length === 0 && (
        <p className="text-muted-foreground text-sm">{t('form.noMetrics')}</p>
      )}
      {metrics.map((metric, index) => (
        <div
          key={index}
          className="grid min-w-0 items-start gap-2 rounded-md border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
        >
          <div className="min-w-0 space-y-1">
            <Label htmlFor={`${id}-${index}-key`} className="text-xs">
              {t('form.metricKey')}
            </Label>
            <Input
              id={`${id}-${index}-key`}
              value={metric.key}
              onChange={(e) => updateMetric(index, 'key', e.target.value)}
              placeholder="signup"
              className="font-mono text-sm"
              disabled={disabled}
            />
          </div>
          <div className="min-w-0 space-y-1">
            <Label htmlFor={`${id}-${index}-name`} className="text-xs">
              {t('form.metricName')}
            </Label>
            <Input
              id={`${id}-${index}-name`}
              value={metric.name}
              onChange={(e) => updateMetric(index, 'name', e.target.value)}
              disabled={disabled}
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-destructive justify-self-end sm:mt-6"
            aria-label={t('form.removeMetric', { number: index + 1 })}
            onClick={() => removeMetric(index)}
            disabled={disabled}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ))}
    </div>
  );
}
