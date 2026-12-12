import { zodResolver } from '@hookform/resolvers/zod';
import { useState, type ReactElement } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { z } from 'zod';

import type { Workspace } from '@/api/workspaces';

import { ApiClientError } from '@/api/client';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import {
  buildNormalizedKeyFieldProps,
  resourceKeySchema,
  slugifyResourceKey,
} from '@/lib/resource-key';
import { useCreateWorkspace, useUpdateWorkspace } from '@/mutations/workspace-mutations';

const workspaceSchema = z.object({
  key: resourceKeySchema,
  name: z.string().trim().min(1).max(256),
  description: z.string().max(1024).optional(),
});

type FormValues = z.infer<typeof workspaceSchema>;

interface WorkspaceFormDialogProps {
  workspace?: Workspace;
  open: boolean;
  trigger?: ReactElement;
  onOpenChange: (open: boolean) => void;
  onSuccess?: (workspace: Workspace) => void;
}

function WorkspaceDialogHeader({ isEditing }: { isEditing: boolean }) {
  const { t } = useTranslation('workspaces');

  return (
    <DialogHeader>
      <DialogTitle>{isEditing ? t('form.editTitle') : t('form.createTitle')}</DialogTitle>
      <DialogDescription>
        {isEditing ? t('form.editDescription') : t('form.createDescription')}
      </DialogDescription>
    </DialogHeader>
  );
}

function WorkspaceFormFields({
  form,
  isEditing,
}: {
  form: UseFormReturn<FormValues>;
  isEditing: boolean;
}) {
  const { t } = useTranslation('workspaces');
  const {
    register,
    setValue,
    formState: { errors },
  } = form;
  const [autoSlug, setAutoSlug] = useState(!isEditing);
  const keyField = buildNormalizedKeyFieldProps({
    name: 'key',
    onChangeNormalized: () => setAutoSlug(false),
    register,
    setValue,
  });
  const nameField = register('name');

  const handleNameChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const name = event.target.value;
    void nameField.onChange(event);
    if (autoSlug && !isEditing) {
      setValue('key', slugifyResourceKey(name), {
        shouldDirty: true,
        shouldValidate: true,
      });
    }
  };

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="ws-name">{t('fields.name')}</Label>
        <Input
          id="ws-name"
          maxLength={256}
          aria-invalid={!!errors.name}
          aria-describedby={errors.name ? 'ws-name-error' : undefined}
          {...nameField}
          onChange={handleNameChange}
        />
        {errors.name && (
          <p id="ws-name-error" role="alert" className="text-destructive text-sm">
            {t('form.nameRequired')}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="ws-key">{t('fields.key')}</Label>
        <Input
          id="ws-key"
          maxLength={128}
          aria-invalid={!!errors.key}
          aria-describedby={errors.key ? 'ws-key-error' : 'ws-key-help'}
          {...keyField}
          disabled={isEditing}
          className="font-mono"
        />
        {errors.key && (
          <p id="ws-key-error" role="alert" className="text-destructive text-sm">
            {t('form.keyInvalid')}
          </p>
        )}
        <p id="ws-key-help" className="text-muted-foreground text-xs">
          {t(isEditing ? 'form.keyFixed' : 'form.keyPattern')}
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="ws-description">{t('fields.description')}</Label>
        <Input id="ws-description" maxLength={1024} {...register('description')} />
      </div>
    </>
  );
}

export function WorkspaceFormButton({
  children,
  workspace,
  onSuccess,
}: {
  children: ReactElement;
  workspace?: Workspace;
  onSuccess?: (workspace: Workspace) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <WorkspaceFormDialog
      workspace={workspace}
      trigger={children}
      open={open}
      onOpenChange={setOpen}
      onSuccess={onSuccess}
    />
  );
}

export function WorkspaceFormDialog({ open, trigger, ...props }: WorkspaceFormDialogProps) {
  return (
    <Dialog open={open} onOpenChange={props.onOpenChange}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      {open && <WorkspaceEditor key={props.workspace?.key} {...props} />}
    </Dialog>
  );
}

function WorkspaceEditor({
  workspace: initial,
  onOpenChange,
  onSuccess,
}: Omit<WorkspaceFormDialogProps, 'open' | 'trigger'>) {
  // Refetching the list must not change the version paired with the current draft.
  const [workspace] = useState(initial);
  const { t } = useTranslation('workspaces');
  const createWorkspace = useCreateWorkspace();
  const updateWorkspace = useUpdateWorkspace(workspace?.key ?? '');
  const isEditing = !!workspace;
  const form = useForm<FormValues>({
    resolver: zodResolver(workspaceSchema),
    defaultValues: {
      key: workspace?.key ?? '',
      name: workspace?.name ?? '',
      description: workspace?.description ?? '',
    },
  });
  const {
    handleSubmit,
    setError,
    formState: { errors },
  } = form;
  const isPending = createWorkspace.isPending || updateWorkspace.isPending;
  useSubmissionLoadingModal(isPending, isEditing ? 'update' : 'create');
  const onSubmit = (data: FormValues) => {
    if (isPending) return;
    const handleSuccess = (savedWorkspace: Workspace) => {
      toast.success(t('form.success'));
      onOpenChange(false);
      onSuccess?.(savedWorkspace);
    };
    const onError = (error: unknown) => {
      if (
        error instanceof ApiClientError &&
        error.messageKey === 'error.workspaceVersionConflict'
      ) {
        setError('root', { message: t('errors.editConflict', { ns: 'common' }) });
      } else {
        toast.error(t('form.error'));
      }
    };

    if (isEditing) {
      updateWorkspace.mutate(
        { name: data.name, description: data.description, expectedUpdatedAt: workspace.updatedAt },
        { onSuccess: handleSuccess, onError },
      );
    } else {
      createWorkspace.mutate(data, { onSuccess: handleSuccess, onError });
    }
  };
  return (
    <DialogContent className="sm:max-w-lg">
      <WorkspaceDialogHeader isEditing={isEditing} />
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        <WorkspaceFormFields isEditing={isEditing} form={form} />
        {errors.root?.message && (
          <p role="alert" className="text-destructive text-sm">
            {errors.root.message}
          </p>
        )}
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
  );
}
