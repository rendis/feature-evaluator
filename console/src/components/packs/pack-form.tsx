import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { ChevronsUpDown, X } from 'lucide-react';
import { useState } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { z } from 'zod';

import type { CreatePackRequest, Pack } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { buildPackUpdate, MAX_PACK_FEATURES } from '@/api/packs';
import { localToUtc, utcToLocal } from '@/components/features/feature-builder-utils';
import { ApiErrorState } from '@/components/shared/error-state';
import { TierPicker } from '@/components/tiers/tier-picker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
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
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { usePermissions } from '@/hooks/use-permissions';
import { getVisibleErrorMessage } from '@/lib/display-error';
import {
  buildNormalizedKeyFieldProps,
  resourceKeySchema,
  slugifyResourceKey,
} from '@/lib/resource-key';
import { useCreatePack, useUpdatePack } from '@/mutations/pack-mutations';
import { featureQueries } from '@/queries/feature-queries';
import { packQueries } from '@/queries/pack-queries';

const packSchema = z.object({
  key: resourceKeySchema,
  name: z.string().trim().min(1).max(256),
  description: z.string().max(1024),
});

type FormValues = z.infer<typeof packSchema>;

interface PackFormProps {
  pack?: Pack;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: (key: string) => void;
}

function PackMetadataFields({
  form,
  isEditing,
}: {
  form: UseFormReturn<FormValues>;
  isEditing: boolean;
}) {
  const { t } = useTranslation('packs');
  const [autoSlug, setAutoSlug] = useState(!isEditing);
  const {
    register,
    setValue,
    formState: { errors },
  } = form;
  const keyField = buildNormalizedKeyFieldProps({
    name: 'key',
    onChangeNormalized: () => setAutoSlug(false),
    register,
    setValue,
  });
  const nameField = register('name');
  const onNameChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    void nameField.onChange(event);
    if (autoSlug)
      setValue('key', slugifyResourceKey(event.target.value), {
        shouldDirty: true,
        shouldValidate: true,
      });
  };

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="pack-name">{t('fields.name')}</Label>
        <Input
          maxLength={256}
          id="pack-name"
          aria-invalid={!!errors.name}
          aria-describedby={errors.name ? 'pack-name-error' : undefined}
          {...nameField}
          onChange={onNameChange}
        />
        {errors.name ? (
          <p role="alert" id="pack-name-error" className="text-destructive text-sm">
            {t('form.nameRequired')}
          </p>
        ) : null}
      </div>

      <div className="space-y-2">
        <Label htmlFor="pack-key">{t('fields.key')}</Label>
        <Input
          id="pack-key"
          maxLength={128}
          aria-invalid={!!errors.key}
          aria-describedby={errors.key ? 'pack-key-error' : 'pack-key-help'}
          {...keyField}
          readOnly={isEditing}
          className="font-mono read-only:bg-muted"
        />
        {errors.key ? (
          <p id="pack-key-error" role="alert" className="text-destructive text-sm">
            {t('form.keyInvalid')}
          </p>
        ) : null}
        <p id="pack-key-help" className="text-muted-foreground text-xs">
          {t('form.keyPattern')}
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="pack-description">{t('fields.description')}</Label>
        <Input maxLength={1024} id="pack-description" {...register('description')} />
      </div>
    </>
  );
}

interface PackPickerProps {
  label: string;
  placeholder: string;
  empty: string;
  items: { key: string; name: string }[];
  selected: string[];
  onChange: (keys: string[]) => void;
  limit?: number;
}

function SelectedKeys({
  items,
  selected,
  onChange,
}: Pick<PackPickerProps, 'items' | 'selected' | 'onChange'>) {
  const { t } = useTranslation('packs');
  if (!selected.length) return null;
  const names = new Map(items.map(({ key, name }) => [key, name]));
  return (
    <div className="flex flex-wrap gap-1">
      {selected.map((key) => (
        <Badge key={key} variant="secondary" className="max-w-full gap-1 pr-1">
          <span className="min-w-0 truncate">{names.get(key) ?? key}</span>
          <button
            type="button"
            aria-label={t('form.remove', { key })}
            onClick={() => onChange(selected.filter((k) => k !== key))}
            className="hover:bg-background hover:text-destructive rounded-full p-1"
          >
            <X className="size-3.5" />
          </button>
        </Badge>
      ))}
    </div>
  );
}

function PackPicker({
  label,
  placeholder,
  empty,
  items,
  selected,
  onChange,
  limit,
}: PackPickerProps) {
  const [open, setOpen] = useState(false);
  const selectedKeys = new Set(selected);
  const full = limit !== undefined && selected.length >= limit;
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex justify-between gap-2">
        <span className="text-sm font-medium">{label}</span>
        {limit && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {selected.length} / {limit}
          </span>
        )}
      </div>
      <SelectedKeys items={items} selected={selected} onChange={onChange} />
      <Popover open={open} onOpenChange={setOpen} modal>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className="w-full justify-between font-normal text-muted-foreground"
            disabled={full}
          >
            <span className="truncate">{placeholder}</span>
            <ChevronsUpDown className="size-4 shrink-0" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
          <Command label={label}>
            <CommandInput placeholder={placeholder} />
            <CommandList className="max-h-48 overscroll-contain">
              <CommandEmpty>{empty}</CommandEmpty>
              {items
                .filter(({ key }) => !selectedKeys.has(key))
                .map(({ key, name }) => (
                  <CommandItem
                    key={key}
                    value={key}
                    keywords={[name]}
                    onSelect={() => {
                      onChange([...selected, key]);
                      setOpen(false);
                    }}
                  >
                    <span className="min-w-0 wrap-anywhere">
                      {name}
                      <code className="block text-xs text-muted-foreground">{key}</code>
                    </span>
                  </CommandItem>
                ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function PackTrialField({
  trialUntil,
  onTrialUntilChange,
}: {
  trialUntil: string;
  onTrialUntilChange: (value: string) => void;
}) {
  const { t } = useTranslation('packs');

  return (
    <div className="space-y-2">
      <Label htmlFor="pack-trialUntil">{t('trial.label')}</Label>
      <div className="flex gap-1">
        <Input
          id="pack-trialUntil"
          type="datetime-local"
          value={trialUntil}
          onChange={(e) => onTrialUntilChange(e.target.value)}
          className="flex-1"
        />
        {trialUntil ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label={t('trial.clear')}
            onClick={() => onTrialUntilChange('')}
          >
            <X className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
      <p className="text-muted-foreground text-xs">{t('trial.helper')}</p>
    </div>
  );
}

export function PackForm({ open, ...props }: PackFormProps) {
  const { t } = useTranslation('packs');
  const { can } = usePermissions();
  if (!can('packs.write')) return null;
  return (
    <Dialog open={open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{props.pack ? t('form.editTitle') : t('form.createTitle')}</DialogTitle>
          <DialogDescription>{t('form.dialogDescription')}</DialogDescription>
        </DialogHeader>
        {open ? <PackFormFields key={props.pack?.key} {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function PackFormFields(props: Omit<PackFormProps, 'open'>) {
  const { t } = useTranslation('common');
  const features = useQuery(featureQueries.catalog());
  const packs = useQuery(packQueries.list());
  if (!features.data || !packs.data) {
    const failed = [features, packs].find((result) => result.isError && !result.data);
    return failed ? (
      <ApiErrorState error={failed.error} onRetry={() => void failed.refetch()} />
    ) : (
      <p className="text-muted-foreground py-10 text-center text-sm" role="status">
        {t('actions.loading')}
      </p>
    );
  }
  return <PackEditor {...props} features={features.data} packs={packs.data.data} />;
}

type PackEditorProps = Omit<PackFormProps, 'open'> & {
  features: PackPickerProps['items'];
  packs: PackPickerProps['items'];
};

function useSavePack({ pack, onOpenChange, onSuccess }: Omit<PackFormProps, 'open'>) {
  const { t } = useTranslation('packs');
  const createPack = useCreatePack();
  const updatePack = useUpdatePack();
  const isPending = createPack.isPending || updatePack.isPending;
  useSubmissionLoadingModal(isPending, pack ? 'update' : 'create');
  const save = ({ key, ...data }: CreatePackRequest) => {
    if (isPending) return;
    const handlers = {
      onSuccess: (saved: Pack) => {
        toast.success(t('form.success'));
        onOpenChange(false);
        onSuccess?.(saved.key);
      },
      onError: (error: unknown) =>
        toast.error(
          error instanceof ApiClientError && error.messageKey === 'error.packVersionConflict'
            ? t('form.conflict')
            : getVisibleErrorMessage(error, t('form.error')),
        ),
    };
    if (pack) updatePack.mutate({ key: pack.key, data: buildPackUpdate(pack, data) }, handlers);
    else createPack.mutate({ key, ...data }, handlers);
  };
  return { save, isPending };
}

function PackEditor({
  pack: initialPack,
  onOpenChange,
  onSuccess,
  features,
  packs,
}: PackEditorProps) {
  const [pack] = useState(initialPack);
  const { t } = useTranslation('packs');
  const { save, isPending } = useSavePack({ pack, onOpenChange, onSuccess });
  const [selectedKeys, setSelectedKeys] = useState<string[]>(pack?.featureKeys ?? []);
  const [enabled, setEnabled] = useState(pack?.enabled ?? false);
  const [tierKey, setTierKey] = useState(pack?.tierKey ?? '');
  const [inheritsFrom, setInheritsFrom] = useState<string[]>(pack?.inheritsFrom ?? []);
  const [trialUntil, setTrialUntil] = useState(utcToLocal(pack?.trialUntil));
  const form = useForm<FormValues>({
    resolver: zodResolver(packSchema),
    defaultValues: pack
      ? { key: pack.key, name: pack.name, description: pack.description ?? '' }
      : { key: '', name: '', description: '' },
  });
  const onSubmit = ({ key, name, description }: FormValues) => {
    save({
      key,
      name,
      description,
      featureKeys: selectedKeys,
      enabled,
      tierKey: tierKey || null,
      inheritsFrom,
      trialUntil: localToUtc(trialUntil, pack?.trialUntil),
    });
  };
  return (
    <form onSubmit={form.handleSubmit(onSubmit)} className="min-w-0 space-y-4">
      <PackMetadataFields form={form} isEditing={!!pack} />
      <PackPicker
        label={t('fields.features')}
        placeholder={t('form.featureSearchPlaceholder')}
        empty={t('form.noFeaturesFound')}
        items={features}
        selected={selectedKeys}
        onChange={setSelectedKeys}
        limit={MAX_PACK_FEATURES}
      />
      <PackPicker
        label={t('inheritance.label')}
        placeholder={t('inheritance.placeholder')}
        empty={t('inheritance.noResults')}
        items={packs.filter((p) => p.key !== pack?.key)}
        selected={inheritsFrom}
        onChange={setInheritsFrom}
      />
      <div className="space-y-2 border-t pt-4">
        <Label htmlFor="pack-tier">{t('tier.label')}</Label>
        <TierPicker initialTier={pack?.tier} value={tierKey} onChange={setTierKey} />
      </div>
      <PackTrialField trialUntil={trialUntil} onTrialUntilChange={setTrialUntil} />
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="pack-enabled">{t('form.enabled')}</Label>
        <Switch id="pack-enabled" checked={enabled} onCheckedChange={setEnabled} />
      </div>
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
  );
}
