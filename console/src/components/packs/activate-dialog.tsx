import { Building2, GraduationCap, BookOpen } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import type { TargetType } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { localToUtc, utcToLocal } from '@/components/features/feature-builder-utils';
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
import { useDeadline } from '@/hooks/use-deadline';
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { usePermissions } from '@/hooks/use-permissions';
import { useActivatePack } from '@/mutations/pack-mutations';

interface ActivateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  packKey: string;
  onSuccess?: () => void;
}

const TARGET_TYPES: { value: TargetType; icon: React.ComponentType<{ className?: string }> }[] = [
  { value: 'tenant', icon: Building2 },
  { value: 'campus', icon: GraduationCap },
  { value: 'program', icon: BookOpen },
];

function TargetTypeSelector({
  targetType,
  onSelect,
}: {
  targetType: TargetType;
  onSelect: (value: TargetType) => void;
}) {
  const { t } = useTranslation('packs');

  return (
    <div className="space-y-2">
      <span id="target-type" className="text-sm font-medium">
        {t('activations.targetType')}
      </span>
      <div
        role="group"
        aria-labelledby="target-type"
        className="grid grid-cols-3 rounded-lg border"
      >
        {TARGET_TYPES.map(({ value, icon: Icon }) => (
          <button
            key={value}
            type="button"
            aria-pressed={targetType === value}
            onClick={() => onSelect(value)}
            className={`flex flex-col items-center justify-center gap-1 px-1 py-2 text-xs sm:text-sm font-medium transition-colors first:rounded-l-lg last:rounded-r-lg ${
              targetType === value ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'
            }`}
          >
            <Icon className="h-4 w-4" />
            {t(`targetTypes.${value}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

function ExpirationField({
  expiresAt,
  invalid,
  hasExpiry,
  onToggle,
  onValueChange,
}: {
  expiresAt: string;
  invalid: boolean;
  hasExpiry: boolean;
  onToggle: (checked: boolean) => void;
  onValueChange: (value: string) => void;
}) {
  const { t } = useTranslation('packs');

  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={hasExpiry}
          onChange={(event) => onToggle(event.target.checked)}
          className="accent-primary"
        />
        {t('activations.setExpiration')}
      </label>
      {hasExpiry ? (
        <Input
          type="datetime-local"
          aria-label={t('activations.expires')}
          required
          aria-invalid={invalid}
          aria-describedby={invalid ? 'activation-expiry-error' : undefined}
          value={expiresAt}
          onChange={(event) => onValueChange(event.target.value)}
        />
      ) : null}
      {invalid && (
        <p id="activation-expiry-error" role="alert" className="text-destructive text-sm">
          {t('activations.invalidExpiry')}
        </p>
      )}
    </div>
  );
}

export function ActivateDialog({ open, ...props }: ActivateDialogProps) {
  const { can } = usePermissions();
  return open && can('packs.write') ? <ActivationEditor key={props.packKey} {...props} /> : null;
}

type EditorProps = Omit<ActivateDialogProps, 'open'>;

function useExpiration() {
  const [hasExpiry, setHasExpiry] = useState(false);
  const [expiresAt, setExpiresAt] = useState('');
  const [rejectedExpiry, setRejectedExpiry] = useState<string | null>(null);
  const expiry = hasExpiry ? localToUtc(expiresAt) : null;
  const expired = useDeadline(expiry);
  // A skipped local hour during a clock change can silently roll forward.
  const invalidExpiry =
    hasExpiry &&
    !!expiresAt &&
    (expired ||
      rejectedExpiry === expiry ||
      !expiry ||
      utcToLocal(expiry) !== expiresAt.slice(0, 16));
  return {
    hasExpiry,
    setHasExpiry,
    expiresAt,
    setExpiresAt,
    expiry,
    invalidExpiry,
    reject: () => setRejectedExpiry(expiry),
  };
}

function useActivationForm({ packKey, onOpenChange, onSuccess }: EditorProps) {
  const { t } = useTranslation('packs');
  const activate = useActivatePack();
  const [targetType, setTargetType] = useState<TargetType>('tenant');
  const [targetId, setTargetId] = useState('');
  const expiration = useExpiration();
  const { hasExpiry, expiresAt, expiry, invalidExpiry } = expiration;
  const disabled =
    !targetId.trim() || activate.isPending || (hasExpiry && (!expiresAt || invalidExpiry));
  useSubmissionLoadingModal(activate.isPending, 'create');

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (disabled) return;
    if (expiry && Date.parse(expiry) <= Date.now()) {
      expiration.reject();
      return;
    }

    activate.mutate(
      {
        key: packKey,
        data: {
          targetType,
          targetId: new FormData(e.currentTarget).has('keepSpaces') ? targetId : targetId.trim(),
          expiresAt: expiry,
        },
      },
      {
        onSuccess: () => {
          onSuccess?.();
          onOpenChange(false);
          toast.success(t('activations.activateSuccess'));
        },
        onError: (error) => {
          if (error instanceof ApiClientError && error.messageKey === 'error.invalidExpiresAt') {
            expiration.reject();
            return;
          }
          toast.error(
            error instanceof ApiClientError && error.messageKey === 'error.packActivationExists'
              ? t('activations.conflict')
              : t('activations.activateError'),
          );
        },
      },
    );
  };

  return {
    targetType,
    targetId,
    setTargetId,
    hasExpiry,
    expiresAt,
    invalidExpiry,
    disabled,
    handleSubmit,
    pending: activate.isPending,
    selectTarget(type: TargetType) {
      if (type !== targetType) {
        setTargetType(type);
        setTargetId('');
      }
    },
    toggleExpiry: expiration.setHasExpiry,
    changeExpiry: expiration.setExpiresAt,
  };
}

function ActivationEditor(props: EditorProps) {
  const { t } = useTranslation('packs');
  const { packKey, onOpenChange } = props;
  const form = useActivationForm(props);

  return (
    <Dialog open onOpenChange={form.pending ? undefined : onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('activations.activateDialog.title')}</DialogTitle>
          <DialogDescription>
            {t('activations.activateDialog.description', { key: packKey })}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit} className="space-y-4">
          <TargetTypeSelector targetType={form.targetType} onSelect={form.selectTarget} />

          <div className="space-y-2">
            <Label htmlFor="targetId">{t(`activations.targetIdLabel.${form.targetType}`)}</Label>
            <Input
              id="targetId"
              value={form.targetId}
              onChange={(e) => form.setTargetId(e.target.value)}
              placeholder={t('activations.targetIdPlaceholder')}
              className="font-mono"
            />
            {form.targetId.trim() && form.targetId !== form.targetId.trim() && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  key={form.targetId}
                  type="checkbox"
                  name="keepSpaces"
                  className="accent-primary"
                />
                {t('activations.keepSpaces')}
              </label>
            )}
          </div>

          <ExpirationField
            expiresAt={form.expiresAt}
            hasExpiry={form.hasExpiry}
            invalid={form.invalidExpiry}
            onToggle={form.toggleExpiry}
            onValueChange={form.changeExpiry}
          />

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={form.pending}
              onClick={() => onOpenChange(false)}
            >
              {t('actions.cancel', { ns: 'common' })}
            </Button>
            <Button type="submit" disabled={form.disabled}>
              {t('activations.activate')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
