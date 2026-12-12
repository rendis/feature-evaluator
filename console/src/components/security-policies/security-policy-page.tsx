import { useSuspenseQuery } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';
import { AlertTriangle, Plus, Save, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import type { SecurityPolicy, UpdateSecurityPolicyRequest } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { normalizeSecurityPolicy } from '@/api/security-policies';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { PageHeader } from '@/components/shared/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { usePermissions } from '@/hooks/use-permissions';
import { getVisibleErrorMessage } from '@/lib/display-error';
import { useUpdateSecurityPolicy } from '@/mutations/security-policy-mutations';
import { securityPolicyQueries } from '@/queries/security-policy-queries';

const UNINITIALIZED_POLICY_REVISION = '0001-01-01T00:00:00Z';

interface PolicySectionState {
  values: string[];
  input: string;
}

function sanitizeValues(values: string[]) {
  return Array.from(
    new Set(values.map((value) => value.trim()).filter((value) => value.length > 0)),
  );
}

function sameValues(left: string[], right: string[]) {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function shouldWarnForCurrentOriginRemoval(params: {
  currentOrigin: string;
  currentEffective: string[];
  inherited: string[];
  nextManaged: string[];
}) {
  const currentOrigin = params.currentOrigin.trim();
  if (!currentOrigin) return false;
  if (params.inherited.includes(currentOrigin)) return false;

  const currentEffective = sanitizeValues(params.currentEffective);
  const nextEffective = sanitizeValues([...params.inherited, ...params.nextManaged]);

  return currentEffective.includes(currentOrigin) && !nextEffective.includes(currentOrigin);
}

function SectionCard({
  children,
  description,
  title,
}: {
  children: ReactNode;
  description: string;
  title: string;
}) {
  return (
    <section className="space-y-4 rounded-xl border bg-card p-6 shadow-sm">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-muted-foreground text-sm">{description}</p>
      </div>
      {children}
    </section>
  );
}

function ValuePills({
  disabled = false,
  emptyLabel,
  values,
}: {
  disabled?: boolean;
  emptyLabel: string;
  values: string[];
}) {
  if (values.length === 0) {
    return <p className="text-muted-foreground text-sm">{emptyLabel}</p>;
  }

  return (
    <div className="flex flex-wrap gap-2">
      {values.map((value) =>
        disabled ? (
          <button
            key={value}
            type="button"
            disabled
            className="cursor-not-allowed rounded-full border px-3 py-1 text-xs opacity-70"
          >
            {value}
          </button>
        ) : (
          <Badge key={value} variant="outline" className="px-3 py-1 font-mono text-xs">
            {value}
          </Badge>
        ),
      )}
    </div>
  );
}

function ManagedValuesEditor({
  state,
  onChange,
}: {
  state: PolicySectionState;
  onChange: React.Dispatch<React.SetStateAction<PolicySectionState>>;
}) {
  const { t } = useTranslation('security-policies');

  const addOrigin = () => {
    if (!state.input.trim()) return;
    onChange({ input: '', values: sanitizeValues([...state.values, state.input]) });
  };

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <h3 className="text-sm font-medium">{t('managed.title')}</h3>
        <label className="block text-sm text-muted-foreground" htmlFor="managed-origin">
          {t('cors.origin')}
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="managed-origin"
            value={state.input}
            onChange={(event) => onChange({ ...state, input: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              addOrigin();
            }}
            placeholder={t('cors.placeholder')}
            className="font-mono"
          />
          <Button type="button" variant="outline" onClick={addOrigin}>
            <Plus className="mr-2 h-4 w-4" />
            {t('cors.add')}
          </Button>
        </div>
      </div>
      {state.values.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('managed.empty')}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {state.values.map((value) => (
            <div
              key={value}
              className="bg-muted inline-flex items-center gap-2 rounded-full border px-3 py-1"
            >
              <span className="font-mono text-xs wrap-anywhere">{value}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                onClick={() =>
                  onChange({ ...state, values: state.values.filter((entry) => entry !== value) })
                }
                aria-label={t('managed.removeValue', { value })}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SecurityPolicyRoutePage() {
  const { can } = usePermissions();

  if (!can('security.manage')) {
    return <Navigate to="/auth/access-denied" />;
  }

  return <SecurityPolicyPage />;
}

export function SecurityPolicyPage() {
  const { t } = useTranslation('security-policies');
  const { data, refetch } = useSuspenseQuery(securityPolicyQueries.detail());
  const policy = normalizeSecurityPolicy(data);
  const updateSecurityPolicy = useUpdateSecurityPolicy();

  const submit = (
    nextPayload: UpdateSecurityPolicyRequest,
    onSaved: () => void,
    onConflict: () => void,
  ) => {
    updateSecurityPolicy.mutate(nextPayload, {
      onSuccess: () => {
        onSaved();
        toast.success(t('messages.saved'));
      },
      onError: (error) => {
        if (
          error instanceof ApiClientError &&
          error.messageKey === 'error.securityPolicyConflict'
        ) {
          onConflict();
          return;
        }
        toast.error(getVisibleErrorMessage(error, t('messages.saveError')));
      },
    });
  };

  return (
    <SecurityPolicyEditor
      policy={policy}
      submit={submit}
      reloadPolicy={() => refetch({ throwOnError: true })}
      isPending={updateSecurityPolicy.isPending}
    />
  );
}

type CorsConfirmation = 'remove' | 'reload' | null;

function SecurityPolicyEditor({
  policy,
  submit,
  reloadPolicy,
  isPending,
}: {
  policy: SecurityPolicy;
  submit: (
    payload: UpdateSecurityPolicyRequest,
    onSaved: () => void,
    onConflict: () => void,
  ) => void;
  reloadPolicy: () => Promise<unknown>;
  isPending: boolean;
}) {
  const { t } = useTranslation('security-policies');
  const { reload, isReloading } = useReloadCorsPolicy(reloadPolicy);
  const revision = policy.updatedAt ?? UNINITIALIZED_POLICY_REVISION;
  const pending = isPending || isReloading;
  const draft = useCorsDraft(policy.corsOrigins.managed, revision, pending);
  const [confirmation, setConfirmation] = useState<CorsConfirmation>(null);
  const {
    corsOrigins,
    setCorsOrigins,
    hasConflict,
    isDirty,
    reset,
    markConflict,
    expectedUpdatedAt,
  } = draft;
  const payload = { corsOrigins: sanitizeValues(corsOrigins.values), expectedUpdatedAt };
  const currentOrigin = window.location.origin;
  const warnForCurrentOrigin = shouldWarnForCurrentOriginRemoval({
    currentOrigin,
    currentEffective: policy.corsOrigins.effective,
    inherited: policy.corsOrigins.inherited,
    nextManaged: payload.corsOrigins,
  });
  const save = () => {
    if (!hasConflict && !pending) submit(payload, reset, markConflict);
  };

  const handleSave = () => {
    if (hasConflict || pending) return;
    if (warnForCurrentOrigin) setConfirmation('remove');
    else save();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <Button onClick={handleSave} disabled={!isDirty || pending || hasConflict}>
            <Save className="mr-2 h-4 w-4" />
            {t('actions.save')}
          </Button>
        }
      />

      {hasConflict && (
        <CorsConflictNotice pending={pending} onReload={() => setConfirmation('reload')} />
      )}
      <fieldset disabled={pending} className="min-w-0">
        <CorsOriginsEditor policy={policy} state={corsOrigins} onChange={setCorsOrigins} />
      </fieldset>
      <PolicyNotes policy={policy} />

      <CorsConfirmationDialog
        confirmation={confirmation}
        currentOrigin={currentOrigin}
        onClose={() => setConfirmation(null)}
        onConfirm={() => {
          setConfirmation(null);
          if (confirmation === 'reload') void reload(reset);
          else save();
        }}
        loading={pending}
      />
    </div>
  );
}

function CorsConfirmationDialog({
  confirmation,
  currentOrigin,
  onClose,
  onConfirm,
  loading,
}: {
  confirmation: CorsConfirmation;
  currentOrigin: string;
  onClose: () => void;
  onConfirm: () => void;
  loading: boolean;
}) {
  const { t } = useTranslation('security-policies');
  const reloadLabel = t('conflict.reload');
  const confirmsReload = confirmation === 'reload';
  return (
    <ConfirmDialog
      open={confirmation !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={confirmsReload ? reloadLabel : t('warning.title')}
      description={
        confirmsReload ? t('conflict.discard') : t('warning.description', { origin: currentOrigin })
      }
      confirmLabel={confirmsReload ? reloadLabel : t('warning.confirm')}
      variant="destructive"
      onConfirm={onConfirm}
      loading={loading}
    />
  );
}

function CorsConflictNotice({ pending, onReload }: { pending: boolean; onReload: () => void }) {
  const { t } = useTranslation('security-policies');
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning/5 p-4">
      <p role="alert" className="text-sm">
        {t('conflict.message')}
      </p>
      <Button type="button" variant="outline" disabled={pending} onClick={onReload}>
        {t('conflict.reload')}
      </Button>
    </div>
  );
}

function useReloadCorsPolicy(fetchLatest: () => Promise<unknown>) {
  const { t } = useTranslation('security-policies');
  const [isReloading, setIsReloading] = useState(false);
  const reload = async (reset: () => void) => {
    setIsReloading(true);
    try {
      await fetchLatest();
      reset();
    } catch {
      toast.error(t('conflict.reloadError'));
    } finally {
      setIsReloading(false);
    }
  };
  return { reload, isReloading };
}

interface CorsDraft {
  baseline: string[];
  revision: string;
  state: PolicySectionState;
}

function useCorsDraft(managed: string[], revision: string, pending: boolean) {
  const [draft, setDraft] = useState<CorsDraft | null>(null);
  const [serverConflict, setServerConflict] = useState(false);
  const unchanged: PolicySectionState = { values: managed, input: '' };
  const corsOrigins = draft?.state ?? unchanged;
  const isDirty = !!draft && !sameValues(sanitizeValues(corsOrigins.values), draft.baseline);
  const hasConflict =
    serverConflict ||
    (!!draft && (draft.revision !== revision || !sameValues(draft.baseline, managed)));
  const setCorsOrigins: React.Dispatch<React.SetStateAction<PolicySectionState>> = (update) => {
    if (pending) return;
    setDraft((current) => {
      const baseline = current?.baseline ?? managed;
      const state = typeof update === 'function' ? update(current?.state ?? unchanged) : update;
      return state.input || !sameValues(sanitizeValues(state.values), baseline)
        ? { baseline, revision: current?.revision ?? revision, state }
        : null;
    });
  };

  const reset = () => {
    setDraft(null);
    setServerConflict(false);
  };
  return {
    corsOrigins,
    setCorsOrigins,
    isDirty,
    hasConflict,
    reset,
    expectedUpdatedAt: draft?.revision ?? revision,
    markConflict: () => setServerConflict(true),
  };
}

function CorsOriginsEditor({
  policy,
  state,
  onChange,
}: {
  policy: SecurityPolicy;
  state: PolicySectionState;
  onChange: React.Dispatch<React.SetStateAction<PolicySectionState>>;
}) {
  const { t } = useTranslation('security-policies');
  const inherited = policy.corsOrigins.inherited;

  return (
    <SectionCard title={t('cors.title')} description={t('cors.description')}>
      <ManagedValuesEditor state={state} onChange={onChange} />

      <div className="space-y-2">
        <h3 className="text-sm font-medium">{t('inherited.title')}</h3>
        <p className="text-muted-foreground text-sm">{t('inherited.description')}</p>
        <ValuePills disabled values={inherited} emptyLabel={t('inherited.empty')} />
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-medium">{t('effective.title')}</h3>
        <ValuePills
          values={sanitizeValues([...inherited, ...state.values])}
          emptyLabel={t('effective.empty')}
        />
      </div>
    </SectionCard>
  );
}

function PolicyNotes({ policy }: { policy: SecurityPolicy }) {
  const { t } = useTranslation('security-policies');

  return (
    <section className="rounded-xl border bg-card p-6 shadow-sm">
      <div className="flex items-start gap-3">
        <AlertTriangle className="text-warning mt-0.5 h-4 w-4 shrink-0" />
        <div className="space-y-1">
          <p className="font-medium">{t('notes.title')}</p>
          <p className="text-muted-foreground text-sm">{t('notes.description')}</p>
          {policy.updatedAt ? (
            <p className="text-muted-foreground text-xs">
              {t('notes.updatedBy', {
                updatedAt: policy.updatedAt,
                updatedBy: policy.updatedBy || t('notes.system'),
              })}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
