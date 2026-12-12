import { Plus, Trash2 } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import type { ValueType, Variant } from '@/api/types';

import { FeatureValueInput } from '@/components/features/feature-step-value';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface VariantEditorProps {
  variants: Variant[];
  valueType?: ValueType;
  onChange: (variants: Variant[]) => void;
  disabled?: boolean;
}

export function VariantEditor({
  variants,
  valueType = 'string',
  onChange,
  disabled,
}: VariantEditorProps) {
  const { t } = useTranslation('experiments');

  const addVariant = () => {
    onChange([...variants, { key: '', value: '', weight: 0 }]);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label>{t('form.variants')}</Label>
        <Button type="button" variant="outline" size="sm" onClick={addVariant} disabled={disabled}>
          <Plus className="mr-1 h-3 w-3" />
          {t('form.addVariant')}
        </Button>
      </div>
      <p className="text-muted-foreground text-sm">
        {t('form.weightTotal', {
          total: variants.reduce((sum, { weight }) => sum + (Number.isNaN(weight) ? 0 : weight), 0),
        })}
      </p>
      {variants.map((variant, index) => (
        <VariantRow
          key={index}
          index={index}
          variant={variant}
          valueType={valueType}
          disabled={disabled}
          onRemove={
            variants.length > 2 ? () => onChange(variants.filter((_, i) => i !== index)) : undefined
          }
          onChange={(next) =>
            onChange(variants.map((current, i) => (i === index ? next : current)))
          }
        />
      ))}
    </div>
  );
}

interface VariantRowProps {
  index: number;
  variant: Variant;
  valueType: ValueType;
  disabled?: boolean;
  onRemove?: () => void;
  onChange: (variant: Variant) => void;
}

function VariantRow({ index, variant, valueType, disabled, onRemove, onChange }: VariantRowProps) {
  const { t } = useTranslation('experiments');
  const id = useId();
  return (
    <div className="grid min-w-0 items-start gap-2 rounded-md border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6rem_auto]">
      <div className="min-w-0 space-y-1">
        <Label htmlFor={`${id}-key`} className="text-xs">
          {t('form.variantKey')}
        </Label>
        <Input
          id={`${id}-key`}
          value={variant.key}
          onChange={(e) => onChange({ ...variant, key: e.target.value })}
          placeholder="control"
          className="font-mono text-sm"
          disabled={disabled}
        />
      </div>
      <div className="min-w-0 space-y-1">
        <Label htmlFor={`${id}-value`} className="text-xs">
          {t('form.variantValue')}
        </Label>
        <FeatureValueInput
          id={`${id}-value`}
          valueType={valueType}
          value={String(variant.value ?? '')}
          onChange={(value) => onChange({ ...variant, value })}
          disabled={disabled}
        />
      </div>
      <div className="min-w-0 space-y-1">
        <Label htmlFor={`${id}-weight`} className="text-xs">
          {t('form.weight')}
        </Label>
        <Input
          type="number"
          min={0}
          max={100}
          id={`${id}-weight`}
          value={Number.isNaN(variant.weight) ? '' : variant.weight}
          onChange={(event) => onChange({ ...variant, weight: event.target.valueAsNumber })}
          disabled={disabled}
        />
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="text-destructive justify-self-end sm:mt-6"
        aria-label={t('form.removeVariant', { number: index + 1 })}
        onClick={onRemove}
        disabled={disabled || !onRemove}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );
}
