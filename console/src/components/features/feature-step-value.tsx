import { useTranslation } from 'react-i18next';

import type { FeatureDraft } from './feature-builder-utils';
import type { ValueType } from '@/api/types';
import type { Dispatch, SetStateAction } from 'react';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface StepValueProps {
  draft: FeatureDraft;
  isEditing: boolean;
  onChange: Dispatch<SetStateAction<FeatureDraft>>;
}

export function StepValue({ draft, isEditing, onChange }: StepValueProps) {
  const { t } = useTranslation('features');

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-1 py-1">
      <div className="grid gap-4 md:grid-cols-2 md:items-start">
        <div className="space-y-2">
          <Label htmlFor="feature-value-type">{t('fields.valueType')}</Label>
          <Select
            value={draft.valueType}
            onValueChange={(v) =>
              onChange((c) => ({
                ...c,
                valueType: v as ValueType,
                defaultValue: v === 'boolean' ? 'false' : '',
              }))
            }
            disabled={isEditing}
          >
            <SelectTrigger id="feature-value-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(['boolean', 'string', 'number', 'json'] as const).map((vt) => (
                <SelectItem key={vt} value={vt}>
                  {t(`valueTypes.${vt}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="feature-default-value">{t('fields.defaultValue')}</Label>
          <FeatureValueInput
            value={draft.defaultValue}
            valueType={draft.valueType}
            onChange={(v) => onChange((c) => ({ ...c, defaultValue: v }))}
          />
        </div>
      </div>
    </div>
  );
}

export function FeatureValueInput({
  id = 'feature-default-value',
  value,
  valueType,
  disabled,
  onChange,
}: {
  id?: string;
  value: string;
  valueType: ValueType;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  if (valueType === 'boolean') {
    return (
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="true">true</SelectItem>
          <SelectItem value="false">false</SelectItem>
        </SelectContent>
      </Select>
    );
  }

  if (valueType === 'json') {
    return (
      <textarea
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        rows={4}
        className="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
      />
    );
  }

  return (
    <Input
      id={id}
      type={valueType === 'number' ? 'number' : 'text'}
      step={valueType === 'number' ? 'any' : undefined}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
