import { useTranslation } from 'react-i18next';

import { MAX_RULE_PRIORITY, validPriority, type RuleDraft } from './rule-builder-utils';

import type { ValueType } from '@/api/types';
import type { Dispatch, SetStateAction } from 'react';

import { FeatureValueInput } from '@/components/features/feature-step-value';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface StepRuleProps {
  draft: RuleDraft;
  valueType: ValueType;
  onChange: Dispatch<SetStateAction<RuleDraft>>;
}

export function StepRule({ draft, valueType, onChange }: StepRuleProps) {
  const { t } = useTranslation('rules');
  const invalidPriority = !validPriority(draft.priority, draft.legacyPriority);

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-1 py-1">
      <div className="flex items-center gap-3">
        <Label htmlFor="rule-enabled">{t('fields.enabled')}</Label>
        <Switch
          id="rule-enabled"
          checked={draft.enabled}
          onCheckedChange={(v) => onChange((c) => ({ ...c, enabled: v }))}
          aria-label={t('fields.enabled')}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="name">{t('fields.name')}</Label>
          <Input
            id="name"
            value={draft.name}
            onChange={(e) => onChange((c) => ({ ...c, name: e.target.value }))}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="priority">{t('fields.priority')}</Label>
          <Input
            id="priority"
            type="number"
            min={draft.legacyPriority === draft.priority ? undefined : 0}
            max={draft.legacyPriority === draft.priority ? undefined : MAX_RULE_PRIORITY}
            value={Number.isFinite(draft.priority) ? draft.priority : ''}
            aria-invalid={invalidPriority}
            aria-describedby={invalidPriority ? 'priority-error' : undefined}
            onChange={(e) => {
              const priority = e.currentTarget.valueAsNumber;
              onChange((c) => ({ ...c, priority }));
            }}
          />
          {invalidPriority && (
            <p id="priority-error" className="text-destructive text-sm" role="alert">
              {t('form.invalidPriority')}
            </p>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="value">{t('fields.value')}</Label>
        <FeatureValueInput
          id="value"
          value={draft.value}
          valueType={valueType}
          onChange={(v) => onChange((c) => ({ ...c, value: v }))}
        />
      </div>
    </div>
  );
}
