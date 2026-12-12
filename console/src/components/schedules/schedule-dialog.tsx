import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useForm, useWatch, type UseFormReturn } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { z } from 'zod';

import type { Feature } from '@/api/types';

import { FeatureValueInput } from '@/components/features/feature-step-value';
import { parseFeatureValue, stringifyFeatureValue } from '@/components/features/feature-value';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { useCreateSchedule } from '@/mutations/schedule-mutations';
import { featureQueries } from '@/queries/feature-queries';

const scheduleSchema = z.object({
  changeType: z.enum(['toggle', 'default_value', 'environment']),
  scheduledAt: z
    .string()
    .min(1, 'required')
    .refine((date) => new Date(date).getTime() > Date.now(), 'future'),
  toggleValue: z.boolean(),
  defaultValue: z.string(),
  // Only an explicit "all" selection can send []. Null means no choice yet.
  environments: z.array(z.string()).nullable(),
});

type FormValues = z.infer<typeof scheduleSchema>;

interface ScheduleDialogProps {
  feature: Feature;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function EnvironmentField({
  form,
  options,
}: {
  form: UseFormReturn<FormValues>;
  options: UseQueryResult<string[]>;
}) {
  const { t } = useTranslation(['schedules', 'features', 'common']);
  const selected = useWatch({ control: form.control, name: 'environments' });
  const choose = (envs: string[] | null) => {
    form.setValue('environments', envs);
    form.clearErrors('environments');
  };

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{t('form.environments')}</legend>
      {!options.data?.length ? (
        options.isPending ? (
          <p role="status">{t('actions.loading', { ns: 'common' })}</p>
        ) : (
          <div role="alert">
            {t('form.environmentsError')}
            <Button type="button" variant="link" onClick={() => void options.refetch()}>
              {t('actions.retry', { ns: 'common' })}
            </Button>
          </div>
        )
      ) : (
        <div className="flex flex-wrap gap-4">
          <Label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={selected?.length === 0}
              onChange={(e) => choose(e.target.checked ? [] : null)}
            />
            {t('environments.all', { ns: 'features' })}
          </Label>
          {options.data.map((env) => (
            <Label key={env} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={selected?.includes(env) ?? false}
                onChange={(e) => {
                  const next = e.target.checked
                    ? [...(selected ?? []), env]
                    : selected?.filter((value) => value !== env);
                  choose(next?.length ? next : null);
                }}
              />
              {env}
            </Label>
          ))}
        </div>
      )}
      {form.formState.errors.environments && (
        <p className="text-destructive text-sm" role="alert">
          {t('form.environmentsRequired')}
        </p>
      )}
    </fieldset>
  );
}

function ScheduleDateField({ form }: { form: UseFormReturn<FormValues> }) {
  const { t } = useTranslation('schedules');
  const { errors } = form.formState;
  return (
    <div className="space-y-2">
      <Label htmlFor="sched-date">{t('form.scheduledAt')}</Label>
      <Input
        id="sched-date"
        type="datetime-local"
        aria-invalid={!!errors.scheduledAt}
        aria-describedby="sched-date-help"
        {...form.register('scheduledAt')}
      />
      {errors.scheduledAt && (
        <p className="text-destructive text-sm" role="alert">
          {t(errors.scheduledAt.message === 'future' ? 'form.dateFuture' : 'form.dateRequired')}
        </p>
      )}
      <p id="sched-date-help" className="text-muted-foreground text-xs">
        {t('form.scheduledAtHelper')}
      </p>
    </div>
  );
}

function ScheduleFields({
  feature,
  form,
  options,
}: {
  feature: Feature;
  form: UseFormReturn<FormValues>;
  options: UseQueryResult<string[]>;
}) {
  const { t } = useTranslation('schedules');
  const { control, setValue } = form;
  const [changeType, toggleValue, defaultValue] = useWatch({
    control,
    name: ['changeType', 'toggleValue', 'defaultValue'],
  });

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="sched-change">{t('form.changeType')}</Label>
        <Select
          value={changeType}
          onValueChange={(value) => setValue('changeType', value as FormValues['changeType'])}
        >
          <SelectTrigger id="sched-change">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {scheduleSchema.shape.changeType.options.map((type) => (
              <SelectItem key={type} value={type}>
                {t(`changeTypes.${type}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {changeType === 'toggle' && (
        <div className="space-y-2">
          <Label htmlFor="sched-toggle">{t('form.payload')}</Label>
          <Select
            value={String(toggleValue)}
            onValueChange={(value) => setValue('toggleValue', value === 'true')}
          >
            <SelectTrigger id="sched-toggle">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="true">{t('form.toggleEnable')}</SelectItem>
              <SelectItem value="false">{t('form.toggleDisable')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      {changeType === 'default_value' && (
        <div className="space-y-2">
          <Label htmlFor="sched-default-value">{t('form.newDefaultValue')}</Label>
          <FeatureValueInput
            id="sched-default-value"
            valueType={feature.valueType}
            value={defaultValue}
            onChange={(value) => {
              setValue('defaultValue', value);
              form.clearErrors('defaultValue');
            }}
          />
          {form.formState.errors.defaultValue && (
            <p className="text-destructive text-sm" role="alert">
              {t('form.invalidValue', { type: feature.valueType })}
            </p>
          )}
        </div>
      )}
      {changeType === 'environment' && <EnvironmentField form={form} options={options} />}
      <ScheduleDateField form={form} />
    </>
  );
}

export function ScheduleDialog({ open, ...props }: ScheduleDialogProps) {
  return open ? <OpenScheduleDialog key={props.feature.key} {...props} /> : null;
}

function OpenScheduleDialog({ feature, onOpenChange }: Omit<ScheduleDialogProps, 'open'>) {
  const { t } = useTranslation('schedules');
  const createSchedule = useCreateSchedule(feature.key);
  const form = useForm<FormValues>({
    resolver: zodResolver(scheduleSchema),
    defaultValues: {
      changeType: 'toggle',
      scheduledAt: '',
      toggleValue: !feature.enabled,
      defaultValue: stringifyFeatureValue(feature.defaultValue, feature.valueType),
      environments: feature.environments ?? [],
    },
  });
  const forEnvironment = useWatch({ control: form.control, name: 'changeType' }) === 'environment';
  const options = useQuery({ ...featureQueries.environments(), enabled: forEnvironment });
  useSubmissionLoadingModal(createSchedule.isPending, 'create');

  const onSubmit = (data: FormValues) => {
    if (createSchedule.isPending) return;
    const scheduledAt = new Date(data.scheduledAt);
    let payload: Record<string, unknown>;
    if (data.changeType === 'toggle') {
      payload = { enabled: data.toggleValue };
    } else if (data.changeType === 'default_value') {
      const value = parseFeatureValue(data.defaultValue, feature.valueType);
      if (value === undefined) return form.setError('defaultValue', { type: 'invalid' });
      payload = { defaultValue: value };
    } else {
      const { environments } = data;
      const available = options.data;
      if (!available?.length || !environments?.every((env) => available.includes(env))) {
        return form.setError('environments', { type: 'invalid' });
      }
      payload = { environments };
    }

    createSchedule.mutate(
      { changeType: data.changeType, payload, scheduledAt: scheduledAt.toISOString() },
      {
        onSuccess: () => {
          toast.success(t('form.success'));
          onOpenChange(false);
        },
        onError: () => toast.error(t('form.error')),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(next) => !createSchedule.isPending && onOpenChange(next)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('form.title')}</DialogTitle>
          <DialogDescription>{t('form.description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <ScheduleFields feature={feature} form={form} options={options} />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={createSchedule.isPending}
              onClick={() => onOpenChange(false)}
            >
              {t('actions.cancel', { ns: 'common' })}
            </Button>
            <Button
              type="submit"
              disabled={createSchedule.isPending || (forEnvironment && !options.data?.length)}
            >
              {t('scheduleChange')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
