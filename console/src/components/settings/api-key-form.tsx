import { zodResolver } from '@hookform/resolvers/zod';
import { useForm, useWatch } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { z } from 'zod';

import { AllowedAPIKeyPermissions } from '@/api/types';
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
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { getVisibleErrorMessage } from '@/lib/display-error';
import { useCreateApiKey } from '@/mutations/api-key-mutations';

const apiKeySchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().optional(),
  permissions: z.array(z.enum(AllowedAPIKeyPermissions)).min(1),
  expiresAt: z.string().optional(),
});

type FormValues = z.infer<typeof apiKeySchema>;

interface ApiKeyFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (rawKey: string) => void;
}

function ApiKeyPermissionsSection({
  permissionsValue,
  togglePermission,
}: {
  permissionsValue: FormValues['permissions'];
  togglePermission: (permission: FormValues['permissions'][number]) => void;
}) {
  const { t } = useTranslation('settings');

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">{t('apiKeys.permissions')}</legend>
      <div className="space-y-2">
        {AllowedAPIKeyPermissions.map((permission) => (
          <label key={permission} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={permissionsValue.includes(permission)}
              onChange={() => togglePermission(permission)}
              className="accent-primary"
            />
            {t(`apiKeys.perm.${permission}`)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function ApiKeyDetailsFields({
  register,
  invalidName,
}: {
  register: ReturnType<typeof useForm<FormValues>>['register'];
  invalidName: boolean;
}) {
  const { t } = useTranslation('settings');

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="apikey-name">{t('apiKeys.name')}</Label>
        <Input
          id="apikey-name"
          aria-invalid={invalidName}
          placeholder={t('apiKeys.namePlaceholder')}
          {...register('name')}
        />
        {invalidName ? (
          <p role="alert" className="text-destructive text-sm">
            {t('apiKeys.nameRequired')}
          </p>
        ) : null}
      </div>
      <div className="space-y-2">
        <Label htmlFor="apikey-description">{t('apiKeys.description')}</Label>
        <textarea
          id="apikey-description"
          className="border-input bg-background ring-offset-background placeholder:text-muted-foreground focus-visible:ring-ring flex min-h-[60px] w-full rounded-md border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          placeholder={t('apiKeys.descriptionPlaceholder')}
          {...register('description')}
        />
      </div>
    </>
  );
}

function ApiKeyExpirationField({
  register,
  error,
}: {
  register: ReturnType<typeof useForm<FormValues>>['register'];
  error?: string;
}) {
  const { t } = useTranslation('settings');

  return (
    <div className="space-y-2">
      <Label htmlFor="apikey-expires">{t('apiKeys.expiration')}</Label>
      <Input
        id="apikey-expires"
        type="date"
        aria-describedby="apikey-expiration-help"
        aria-invalid={!!error}
        {...register('expiresAt')}
      />
      <p id="apikey-expiration-help" className="text-muted-foreground text-xs">
        {t('apiKeys.expirationHelp')}
      </p>
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function ApiKeyDialogHeader() {
  const { t } = useTranslation('settings');

  return (
    <DialogHeader>
      <DialogTitle>{t('apiKeys.createTitle')}</DialogTitle>
      <DialogDescription>{t('apiKeys.createDescription')}</DialogDescription>
    </DialogHeader>
  );
}

function ApiKeyFormActions({ isPending, onClose }: { isPending: boolean; onClose: () => void }) {
  const { t } = useTranslation('settings');

  return (
    <DialogFooter>
      <Button type="button" variant="outline" disabled={isPending} onClick={onClose}>
        {t('actions.cancel', { ns: 'common' })}
      </Button>
      <Button type="submit" disabled={isPending}>
        {t('apiKeys.create')}
      </Button>
    </DialogFooter>
  );
}

export function ApiKeyForm({ open, onOpenChange, onCreated }: ApiKeyFormProps) {
  const { t } = useTranslation('settings');
  const createApiKey = useCreateApiKey();

  const {
    control,
    register,
    handleSubmit,
    setError,
    setValue,
    reset,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(apiKeySchema),
    defaultValues: { name: '', description: '', permissions: [], expiresAt: '' },
  });

  const permissionsValue = useWatch({ control, name: 'permissions' }) ?? [];
  useSubmissionLoadingModal(createApiKey.isPending, 'create');

  const togglePermission = (perm: FormValues['permissions'][number]) => {
    const current = permissionsValue;
    const next = current.includes(perm) ? current.filter((p) => p !== perm) : [...current, perm];
    setValue('permissions', next, { shouldValidate: true });
  };

  const onSubmit = (data: FormValues) => {
    if (createApiKey.isPending) return;
    const expiration = data.expiresAt ? new Date(`${data.expiresAt}T23:59:59.999`) : null;
    if (expiration && (!Number.isFinite(expiration.getTime()) || expiration <= new Date())) {
      setError('expiresAt', { message: t('apiKeys.expirationFuture') });
      return;
    }

    createApiKey.mutate(
      {
        name: data.name,
        description: data.description || undefined,
        type: 'admin',
        permissions: data.permissions,
        expiresAt: expiration?.toISOString() ?? null,
      },
      {
        onSuccess: (res) => {
          reset();
          onOpenChange(false);
          onCreated(res.key);
        },
        onError: (error) => {
          toast.error(getVisibleErrorMessage(error, t('apiKeys.createError')));
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={createApiKey.isPending ? undefined : onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <ApiKeyDialogHeader />
        <form onSubmit={handleSubmit(onSubmit)} className="min-w-0 space-y-4">
          <ApiKeyDetailsFields register={register} invalidName={!!errors.name} />

          <ApiKeyPermissionsSection
            permissionsValue={permissionsValue}
            togglePermission={togglePermission}
          />
          {errors.permissions ? (
            <p role="alert" className="text-destructive text-sm">
              {t('apiKeys.permissionRequired')}
            </p>
          ) : null}

          <ApiKeyExpirationField register={register} error={errors.expiresAt?.message} />
          <ApiKeyFormActions
            isPending={createApiKey.isPending}
            onClose={() => onOpenChange(false)}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}
