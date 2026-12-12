import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm, useWatch, type Control } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { z } from 'zod';

import type { Segment } from '@/api/types';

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
import { Switch } from '@/components/ui/switch';
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { usePermissions } from '@/hooks/use-permissions';
import { getVisibleErrorMessage } from '@/lib/display-error';
import { RESOURCE_KEY_PATTERN, slugifyResourceKey } from '@/lib/resource-key';
import { useCreateSegment, useUpdateSegment } from '@/mutations/segment-mutations';

const segmentSchema = z.object({
  name: z.string().trim().min(1).max(256),
  description: z.string().max(1024),
});

type FormValues = z.infer<typeof segmentSchema>;

interface SegmentFormProps {
  segment?: Segment;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: (key: string) => void;
}

function SegmentDerivedKey({ control }: { control: Control<FormValues> }) {
  const { t } = useTranslation('segments');
  const derivedKey = slugifyResourceKey(useWatch({ control, name: 'name' }));

  return (
    <div className="space-y-2">
      <Label>{t('fields.key')}</Label>
      <div className="text-muted-foreground border-border/70 bg-muted/35 flex min-h-10 items-center break-all rounded-md border px-3 font-mono text-sm">
        {derivedKey || t('form.generatedKey')}
      </div>
      <p className="text-muted-foreground min-h-4 text-xs">{t('form.generatedKeyHelp')}</p>
    </div>
  );
}

export function SegmentForm(props: SegmentFormProps) {
  const { can } = usePermissions();
  return props.open && can('segments.write') ? (
    <SegmentEditor key={props.segment?.key} {...props} />
  ) : null;
}

function useCacheSettings(initialEnabled?: boolean, initialTTL?: number) {
  const [enabled, onEnabledChange] = useState(initialEnabled ?? (initialTTL ?? 0) > 0);
  const [ttlSeconds, onTTLChange] = useState(initialTTL ? String(initialTTL) : '300');
  return { enabled, onEnabledChange, ttlSeconds, onTTLChange };
}

function useSegmentForm({ segment, onOpenChange, onSuccess }: SegmentFormProps) {
  const { t } = useTranslation('segments');
  const createSegment = useCreateSegment();
  const updateSegment = useUpdateSegment();
  const isEditing = !!segment;
  const membership = useCacheSettings(
    segment?.membershipCacheEnabled,
    segment?.membershipCacheTTLSeconds,
  );
  const record = useCacheSettings(segment?.recordCacheEnabled, segment?.recordCacheTTLSeconds);

  const {
    register,
    handleSubmit,
    setError,
    control,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(segmentSchema),
    defaultValues: {
      name: segment?.name ?? '',
      description: segment?.description ?? '',
    },
  });

  const onSubmit = (data: FormValues) => {
    if (isPending) return;
    const derivedKey = slugifyResourceKey(data.name);
    if (!isEditing && !RESOURCE_KEY_PATTERN.test(derivedKey)) {
      setError('name', { type: 'key' }, { shouldFocus: true });
      return;
    }

    const payload = {
      ...data,
      membershipCacheEnabled: membership.enabled,
      membershipCacheTTLSeconds: membership.enabled ? Number(membership.ttlSeconds) : 0,
      recordCacheEnabled: record.enabled,
      recordCacheTTLSeconds: record.enabled ? Number(record.ttlSeconds) : 0,
    };
    const callbacks = {
      onSuccess: (saved: Segment) => {
        toast.success(t('form.success'));
        onOpenChange(false);
        onSuccess?.(saved.key);
      },
      onError: (error: unknown) => toast.error(getVisibleErrorMessage(error, t('form.error'))),
    };
    if (isEditing) {
      updateSegment.mutate(
        { key: segment.key, data: { ...payload, expectedUpdatedAt: segment.updatedAt } },
        callbacks,
      );
    } else {
      createSegment.mutate({ key: derivedKey, ...payload }, callbacks);
    }
  };

  const isPending = createSegment.isPending || updateSegment.isPending;
  useSubmissionLoadingModal(isPending, isEditing ? 'update' : 'create');

  return {
    register,
    errors,
    control,
    membership,
    record,
    isPending,
    submit: handleSubmit(onSubmit),
  };
}

function SegmentEditor(props: SegmentFormProps) {
  const { t } = useTranslation('segments');
  const { open, onOpenChange, segment } = props;
  const { register, errors, control, membership, record, isPending, submit } =
    useSegmentForm(props);

  return (
    <Dialog open={open} onOpenChange={isPending ? undefined : onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{segment ? t('form.editTitle') : t('form.createTitle')}</DialogTitle>
          <DialogDescription>{t('form.dialogDescription')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="min-w-0 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="name">{t('fields.name')}</Label>
            <Input id="name" maxLength={256} aria-invalid={!!errors.name} {...register('name')} />
            {errors.name ? (
              <p role="alert" className="text-destructive text-sm">
                {t(errors.name.type === 'key' ? 'form.keyInvalid' : 'form.nameRequired')}
              </p>
            ) : null}
          </div>
          {!segment ? <SegmentDerivedKey control={control} /> : null}
          <div className="space-y-2">
            <Label htmlFor="description">{t('fields.description')}</Label>
            <Input id="description" maxLength={1024} {...register('description')} />
          </div>
          <CacheSection membership={membership} record={record} />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => onOpenChange(false)}
            >
              {t('actions.cancel', { ns: 'common' })}
            </Button>
            <Button type="submit" disabled={isPending}>
              {t('actions.save', { ns: 'common' })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CacheSection({
  membership,
  record,
}: {
  membership: ReturnType<typeof useCacheSettings>;
  record: ReturnType<typeof useCacheSettings>;
}) {
  const { t } = useTranslation('segments');

  return (
    <div className="space-y-3 rounded-2xl border border-border/70 bg-muted/10 p-4">
      <div className="space-y-1">
        <p className="text-sm font-semibold">{t('cache.title')}</p>
        <p className="text-muted-foreground text-xs">{t('cache.help')}</p>
      </div>
      <CacheRow
        {...membership}
        label={t('cache.membership')}
        help={t('cache.membershipHelp')}
        inputId="segment-membership-cache-ttl"
      />
      <CacheRow
        {...record}
        label={t('cache.record')}
        help={t('cache.recordHelp')}
        inputId="segment-record-cache-ttl"
      />
    </div>
  );
}

function CacheRow({
  enabled,
  ttlSeconds,
  label,
  help,
  inputId,
  onEnabledChange,
  onTTLChange,
}: {
  enabled: boolean;
  ttlSeconds: string;
  label: string;
  help: string;
  inputId: string;
  onEnabledChange: (value: boolean) => void;
  onTTLChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border/60 bg-background/80 p-3 md:flex-row md:items-center md:justify-between">
      <div className="flex items-center gap-3">
        <Switch checked={enabled} aria-label={label} onCheckedChange={onEnabledChange} />
        <div>
          <p className="text-sm font-medium">{label}</p>
          <p className="text-muted-foreground text-xs">{help}</p>
        </div>
      </div>
      <div className="flex w-full items-center gap-2 md:max-w-64">
        <Label htmlFor={inputId} className="shrink-0 text-sm">
          TTL
        </Label>
        <Input
          id={inputId}
          type="number"
          inputMode="numeric"
          min={30}
          max={3600}
          required={enabled}
          aria-label={label + ' TTL'}
          value={ttlSeconds}
          disabled={!enabled}
          onChange={(event) => onTTLChange(event.target.value)}
          placeholder="300"
        />
      </div>
    </div>
  );
}
