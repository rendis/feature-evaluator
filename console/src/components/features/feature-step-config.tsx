import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { FeatureValueInput } from './feature-step-value';

import type { FeatureDraft } from './feature-builder-utils';
import type { Dispatch, SetStateAction } from 'react';

import { TagCombobox } from '@/components/shared/tag-combobox';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

const AVAILABLE_ENVIRONMENTS = ['dev', 'uat', 'production'] as const;

interface StepConfigProps {
  draft: FeatureDraft;
  onChange: Dispatch<SetStateAction<FeatureDraft>>;
}

export function StepConfig({ draft, onChange }: StepConfigProps) {
  const { t } = useTranslation('features');

  const toggleEnvironment = (env: string) => {
    onChange((c) => ({
      ...c,
      environments: c.environments.includes(env)
        ? c.environments.filter((e) => e !== env)
        : [...c.environments, env],
    }));
  };

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-1 py-1">
      <div className="space-y-2">
        <Label>{t('fields.tags')}</Label>
        <TagCombobox value={draft.tags} onChange={(tags) => onChange((c) => ({ ...c, tags }))} />
      </div>

      <div className="border-t pt-5">
        <CacheSettings draft={draft} onChange={onChange} />
        <div className="grid gap-4 sm:grid-cols-2">
          <DateField
            id="activeFrom"
            label={t('fields.activeFrom')}
            draft={draft}
            onChange={onChange}
          />
          <DateField
            id="activeUntil"
            label={t('fields.activeUntil')}
            draft={draft}
            onChange={onChange}
          />
          <p className="text-muted-foreground text-xs sm:col-span-2">{t('schedule.helper')}</p>
        </div>
      </div>

      <div className="border-t pt-5">
        <div className="space-y-2">
          <Label>{t('fields.environments')}</Label>
          <div className="flex flex-wrap gap-2">
            {AVAILABLE_ENVIRONMENTS.map((env) => (
              <Button
                key={env}
                type="button"
                size="sm"
                variant={draft.environments.includes(env) ? 'default' : 'outline'}
                aria-pressed={draft.environments.includes(env)}
                onClick={() => toggleEnvironment(env)}
              >
                {t(`environments.${env}`)}
              </Button>
            ))}
          </div>
          <p className="text-muted-foreground text-xs">{t('environments.helper')}</p>
        </div>
      </div>

      <div className="border-t pt-5">
        <div className="space-y-4">
          <Label className="text-base font-semibold">{t('trial.title')}</Label>
          <DateField id="trialUntil" label={t('trial.until')} draft={draft} onChange={onChange} />
          <FeatureTrialValue draft={draft} onChange={onChange} />
        </div>
      </div>
    </div>
  );
}

function FeatureTrialValue({ draft, onChange }: StepConfigProps) {
  const { t } = useTranslation('features');
  const hasTrialValue = draft.trialValue !== null;
  const change = (value: string | null) =>
    onChange((current) => ({ ...current, trialValue: value }));

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Switch
          id="feature-trial-value-enabled"
          checked={hasTrialValue}
          onCheckedChange={(enabled) =>
            change(enabled ? (draft.valueType === 'boolean' ? 'false' : '') : null)
          }
        />
        <Label htmlFor="feature-trial-value-enabled">{t('trial.enableValue')}</Label>
      </div>
      {hasTrialValue && (
        <>
          <Label htmlFor="trialValue">{t('trial.value')}</Label>
          <FeatureValueInput
            id="trialValue"
            value={draft.trialValue ?? ''}
            valueType={draft.valueType}
            onChange={change}
          />
        </>
      )}
      <p className="text-muted-foreground text-xs">{t('trial.helper')}</p>
      {draft.trialUntil && !hasTrialValue && (
        <p className="text-amber-600 text-xs">{t('trial.valueRequired')}</p>
      )}
    </div>
  );
}

function CacheSettings({ draft, onChange }: StepConfigProps) {
  const { t } = useTranslation('features');
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-4 rounded-2xl border border-border/70 bg-muted/10 p-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <Switch
            checked={draft.evalCacheEnabled}
            aria-label={t('cache.feature.enabled')}
            onCheckedChange={(checked) =>
              onChange((c) => ({
                ...c,
                evalCacheEnabled: checked,
                evalCacheTTLSeconds: c.evalCacheTTLSeconds || '300',
              }))
            }
          />
          <div>
            <p className="text-sm font-medium">{t('cache.feature.enabled')}</p>
            <p className="text-muted-foreground text-xs">{t('cache.feature.help')}</p>
          </div>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 md:max-w-64">
          <Label htmlFor="feature-cache-ttl" className="shrink-0 text-sm">
            {t('cache.feature.ttl')}
          </Label>
          <Input
            id="feature-cache-ttl"
            type="number"
            min={30}
            max={3600}
            value={draft.evalCacheTTLSeconds}
            disabled={!draft.evalCacheEnabled}
            onChange={(e) => onChange((c) => ({ ...c, evalCacheTTLSeconds: e.target.value }))}
            className="min-w-24 flex-1"
            placeholder="300"
          />
        </div>
      </div>
    </div>
  );
}

function DateField({
  id,
  label,
  draft,
  onChange,
}: StepConfigProps & { id: 'activeFrom' | 'activeUntil' | 'trialUntil'; label: string }) {
  const { t } = useTranslation('common');
  const change = (value: string) => onChange((current) => ({ ...current, [id]: value }));
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-1">
        <Input
          id={id}
          type="datetime-local"
          value={draft[id]}
          onChange={(e) => change(e.target.value)}
          className="min-w-0 flex-1"
        />
        {draft[id] ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label={`${t('actions.remove')} ${label}`}
            onClick={() => change('')}
          >
            <X className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
