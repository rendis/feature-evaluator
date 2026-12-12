import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { experimentErrorMessage } from './experiment-error';

import type { Experiment, ExperimentMetric, FeatureSummary, ValueType, Variant } from '@/api/types';

import { MetricEditor } from '@/components/experiments/metric-editor';
import { VariantEditor } from '@/components/experiments/variant-editor';
import { parseFeatureValue, stringifyFeatureValue } from '@/components/features/feature-value';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { useCreateExperiment, useUpdateExperiment } from '@/mutations/experiment-mutations';

interface ExperimentFormProps {
  experiment?: Experiment;
  readOnly?: boolean;
  onDraftBusyChange?: (busy: boolean) => void;
  features: Pick<FeatureSummary, 'key' | 'valueType'>[];
}

type CreateExperimentMutation = ReturnType<typeof useCreateExperiment>;
type UpdateExperimentMutation = ReturnType<typeof useUpdateExperiment>;

interface SubmitExperimentParams {
  createExperiment: CreateExperimentMutation;
  updateExperiment: UpdateExperimentMutation;
  expectedUpdatedAt?: string;
  description: string;
  featureKey: string;
  lookupCacheEnabled: boolean;
  lookupCacheTTLSeconds: string;
  markClean: () => void;
  isEditing: boolean;
  metrics: ExperimentMetric[];
  name: string;
  navigate: ReturnType<typeof useNavigate>;
  t: ReturnType<typeof useTranslation<'experiments'>>['t'];
  variants: Variant[];
}

function submitExperiment({
  createExperiment,
  updateExperiment,
  expectedUpdatedAt,
  description,
  featureKey,
  lookupCacheEnabled,
  lookupCacheTTLSeconds,
  markClean,
  isEditing,
  metrics,
  name,
  navigate,
  t,
  variants,
}: SubmitExperimentParams) {
  const callbacks = {
    onSuccess: () => {
      markClean();
      toast.success(t('form.success'));
      void navigate({ to: '/experiments' });
    },
    onError: (error: Error) => toast.error(experimentErrorMessage(error, t, 'form.error')),
  };

  const data = {
    name,
    description,
    lookupCacheEnabled,
    lookupCacheTTLSeconds: lookupCacheEnabled ? Number(lookupCacheTTLSeconds) : 0,
    variants,
    metrics,
  };
  if (isEditing) {
    updateExperiment.mutate({ ...data, expectedUpdatedAt }, callbacks);
  } else if (featureKey) {
    createExperiment.mutate({ ...data, featureKey }, callbacks);
  }
}

function validateDraft(params: SubmitExperimentParams) {
  const { lookupCacheEnabled, lookupCacheTTLSeconds, metrics, name, variants } = params;
  if (!name.trim()) return 'form.nameRequired';
  if (variants.length < 2 || variants.some(({ key }) => !key.trim()))
    return 'form.variantKeysRequired';
  if (new Set(variants.map(({ key }) => key)).size !== variants.length)
    return 'form.duplicateVariants';
  if (variants.some(({ weight }) => !Number.isInteger(weight) || weight < 0 || weight > 100)) {
    return 'form.invalidWeight';
  }
  if (variants.reduce((total, { weight }) => total + weight, 0) !== 100) return 'form.weightSum';
  if (metrics.some(({ key, name }) => !key.trim() || !name.trim()))
    return 'form.metricFieldsRequired';
  if (new Set(metrics.map(({ key }) => key)).size !== metrics.length)
    return 'form.duplicateMetrics';
  if (lookupCacheEnabled) {
    const ttl = Number(lookupCacheTTLSeconds);
    if (!Number.isInteger(ttl) || ttl < 30 || ttl > 3600) return 'cache.lookup.invalidTTL';
  }
  return null;
}

function createSubmitHandler(
  params: SubmitExperimentParams,
  valueType: ValueType | undefined,
  isBlocked: boolean,
  setError: (error: string | null) => void,
) {
  return (event: React.FormEvent) => {
    event.preventDefault();
    if (isBlocked || !valueType) return;
    const validationError = validateDraft(params);
    if (validationError) {
      setError(params.t(validationError));
      return;
    }

    const variants = params.variants.map((variant) => ({
      ...variant,
      value: parseFeatureValue(String(variant.value), valueType),
    }));
    const invalidVariant = variants.find(({ value }) => value === undefined);
    if (invalidVariant) {
      setError(params.t('form.invalidValue', { key: invalidVariant.key }));
      return;
    }
    setError(null);
    submitExperiment({ ...params, name: params.name.trim(), variants });
  };
}

function getFormAction(isEditing: boolean) {
  return isEditing ? 'update' : 'create';
}

function isDraftExperiment(experiment?: Experiment) {
  return !experiment || experiment.status === 'draft';
}

interface ExperimentFormContentProps {
  featureKey: string;
  featureKeys: string[];
  valueType?: ValueType;
  isDraft: boolean;
  isEditing: boolean;
  isPending: boolean;
  lookupCacheEnabled: boolean;
  lookupCacheTTLSeconds: string;
  name: string;
  onCancel: () => void;
  error: string | null;
  readOnly: boolean;
  onDescriptionChange: (value: string) => void;
  onFeatureKeyChange: (value: string) => void;
  onMetricsChange: (value: ExperimentMetric[]) => void;
  onNameChange: (value: string) => void;
  onLookupCacheEnabledChange: (value: boolean) => void;
  onLookupCacheTTLChange: (value: string) => void;
  onSubmit: (event: React.FormEvent) => void;
  onVariantsChange: (value: Variant[]) => void;
  description: string;
  metrics: ExperimentMetric[];
  variants: Variant[];
}

function ExperimentFormContent({
  featureKey,
  featureKeys,
  valueType,
  isDraft,
  isEditing,
  isPending,
  lookupCacheEnabled,
  lookupCacheTTLSeconds,
  name,
  onCancel,
  error,
  readOnly,
  onDescriptionChange,
  onFeatureKeyChange,
  onNameChange,
  onLookupCacheEnabledChange,
  onLookupCacheTTLChange,
  onSubmit,
  onMetricsChange,
  onVariantsChange,
  description,
  metrics,
  variants,
}: ExperimentFormContentProps) {
  const { t } = useTranslation('experiments');
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  return (
    <form noValidate onSubmit={onSubmit} className="space-y-6">
      <fieldset disabled={readOnly || isPending} className="min-w-0 space-y-6">
        {!isEditing ? (
          <FeatureKeySelect
            featureKeys={featureKeys}
            value={featureKey}
            onChange={onFeatureKeyChange}
          />
        ) : null}
        <FormFields
          name={name}
          onNameChange={onNameChange}
          description={description}
          onDescriptionChange={onDescriptionChange}
        />
        <CacheSettings
          enabled={lookupCacheEnabled}
          ttlSeconds={lookupCacheTTLSeconds}
          onEnabledChange={onLookupCacheEnabledChange}
          onTTLChange={onLookupCacheTTLChange}
        />
        <VariantEditor
          variants={variants}
          valueType={valueType}
          onChange={onVariantsChange}
          disabled={!isDraft || !valueType}
        />
        <MetricEditor metrics={metrics} onChange={onMetricsChange} disabled={!isDraft} />
      </fieldset>
      {error && (
        <p ref={errorRef} role="alert" tabIndex={-1} className="text-destructive text-sm">
          {error}
        </p>
      )}
      {!readOnly && (
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={isPending || !valueType || !isDraft}>
            {t(isEditing ? 'form.save' : 'form.create')}
          </Button>
          <Button type="button" variant="outline" onClick={onCancel} disabled={isPending}>
            {t('actions.cancel', { ns: 'common' })}
          </Button>
        </div>
      )}
    </form>
  );
}

function initialCacheSettings(experiment?: Experiment) {
  const ttl = experiment?.lookupCacheTTLSeconds ?? 0;
  return {
    enabled: experiment?.lookupCacheEnabled ?? ttl > 0,
    ttl: ttl ? String(ttl) : '300',
  };
}

function useExperimentDraft({ experiment, features }: ExperimentFormProps) {
  // The revision belongs to these draft values, even if the detail query refetches.
  const [expectedUpdatedAt] = useState(experiment?.updatedAt);
  const [name, setName] = useState(experiment?.name ?? '');
  const [description, setDescription] = useState(experiment?.description ?? '');
  const [featureKey, setFeatureKey] = useState(experiment?.featureKey ?? '');
  const cache = initialCacheSettings(experiment);
  const [lookupCacheEnabled, setLookupCacheEnabled] = useState(cache.enabled);
  const [lookupCacheTTLSeconds, setLookupCacheTTLSeconds] = useState(cache.ttl);
  const valueType = features.find((f) => f.key === featureKey)?.valueType;
  const [variants, setVariants] = useState<Variant[]>(
    () =>
      experiment?.variants.map((variant) => ({
        ...variant,
        value: stringifyFeatureValue(variant.value, valueType ?? 'string'),
      })) ?? [
        { key: 'control', value: '', weight: 50 },
        { key: 'treatment', value: '', weight: 50 },
      ],
  );
  const [metrics, setMetrics] = useState<ExperimentMetric[]>(experiment?.metrics ?? []);

  return {
    valueType,
    values: {
      expectedUpdatedAt,
      name,
      description,
      featureKey,
      lookupCacheEnabled,
      lookupCacheTTLSeconds,
      variants,
      metrics,
    },
    handlers: {
      onDescriptionChange: setDescription,
      onFeatureKeyChange: setFeatureKey,
      onMetricsChange: setMetrics,
      onNameChange: setName,
      onLookupCacheEnabledChange: setLookupCacheEnabled,
      onLookupCacheTTLChange: setLookupCacheTTLSeconds,
      onVariantsChange: setVariants,
    },
  };
}

export function ExperimentForm({
  experiment,
  features,
  readOnly = false,
  onDraftBusyChange,
}: ExperimentFormProps) {
  const { t } = useTranslation('experiments');
  const navigate = useNavigate();
  const isEditing = !!experiment;
  const createExperiment = useCreateExperiment();
  const updateExperiment = useUpdateExperiment(experiment?.id ?? '');

  const { valueType, values, handlers } = useExperimentDraft({ experiment, features });
  const isPending = createExperiment.isPending || updateExperiment.isPending;
  const isDraft = isDraftExperiment(experiment);
  const [error, setError] = useState<string | null>(null);
  const snapshot = JSON.stringify(values);
  const [initialSnapshot] = useState(snapshot);
  const isDirty = !readOnly && snapshot !== initialSnapshot;
  const { handleBack, markClean, UnsavedDialog } = useUnsavedChanges({
    isDirty,
    backTo: '/experiments',
    blockNavigation: true,
  });

  useEffect(() => {
    onDraftBusyChange?.(isDirty || isPending);
  }, [isDirty, isPending, onDraftBusyChange]);
  useSubmissionLoadingModal(isPending, getFormAction(isEditing));

  const handleSubmit = createSubmitHandler(
    { ...values, createExperiment, updateExperiment, markClean, isEditing, navigate, t },
    valueType,
    readOnly || !isDraft || isPending,
    setError,
  );

  return (
    <>
      <ExperimentFormContent
        {...values}
        {...handlers}
        featureKeys={features.map((f) => f.key)}
        valueType={valueType}
        isDraft={isDraft}
        isEditing={isEditing}
        isPending={isPending}
        onCancel={handleBack}
        error={error}
        readOnly={readOnly}
        onSubmit={handleSubmit}
      />
      <UnsavedDialog />
    </>
  );
}

function FeatureKeySelect({
  featureKeys,
  value,
  onChange,
}: {
  featureKeys: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  const { t } = useTranslation('experiments');
  return (
    <div className="space-y-2">
      <Label htmlFor="exp-feature">{t('form.featureKey')}</Label>
      <select
        id="exp-feature"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="border-input bg-background flex h-9 w-full rounded-md border px-3 py-1 pr-8 text-sm"
        required
      >
        <option value="">{t('form.selectFeature')}</option>
        {featureKeys.map((k) => (
          <option key={k} value={k}>
            {k}
          </option>
        ))}
      </select>
    </div>
  );
}

function FormFields({
  name,
  onNameChange,
  description,
  onDescriptionChange,
}: {
  name: string;
  onNameChange: (v: string) => void;
  description: string;
  onDescriptionChange: (v: string) => void;
}) {
  const { t } = useTranslation('experiments');
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="exp-name">{t('form.name')}</Label>
        <Input id="exp-name" value={name} onChange={(e) => onNameChange(e.target.value)} required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="exp-desc">{t('form.description')}</Label>
        <Input
          id="exp-desc"
          value={description}
          onChange={(e) => onDescriptionChange(e.target.value)}
        />
      </div>
    </>
  );
}

function CacheSettings({
  enabled,
  ttlSeconds,
  onEnabledChange,
  onTTLChange,
}: {
  enabled: boolean;
  ttlSeconds: string;
  onEnabledChange: (value: boolean) => void;
  onTTLChange: (value: string) => void;
}) {
  const { t } = useTranslation('experiments');

  return (
    <div className="rounded-2xl border border-border/70 bg-muted/10 p-4">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <Switch
            checked={enabled}
            aria-label={t('cache.lookup.enabled')}
            onCheckedChange={onEnabledChange}
          />
          <div>
            <p className="text-sm font-medium">{t('cache.lookup.enabled')}</p>
            <p className="text-muted-foreground text-xs">{t('cache.lookup.help')}</p>
          </div>
        </div>
        <div className="flex w-full items-center gap-2 md:max-w-64">
          <Label htmlFor="experiment-cache-ttl" className="shrink-0 text-sm">
            {t('cache.lookup.ttl')}
          </Label>
          <Input
            id="experiment-cache-ttl"
            type="number"
            min={30}
            max={3600}
            step={1}
            value={ttlSeconds}
            disabled={!enabled}
            onChange={(event) => onTTLChange(event.target.value)}
            placeholder="300"
          />
        </div>
      </div>
    </div>
  );
}
