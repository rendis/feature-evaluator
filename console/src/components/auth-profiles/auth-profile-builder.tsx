import {
  ArrowLeft,
  ArrowRight,
  Check,
  Lock,
  Play,
  Save,
  Settings,
  Trash2,
  User,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { applyUseCase, buildPayload, summarizeDraft } from './auth-profile-builder-utils';
import { StepConfig } from './auth-profile-step-config';
import { StepProfile } from './auth-profile-step-profile';
import { StepTest } from './auth-profile-step-test';
import { StepValidation } from './auth-profile-step-validation';
import { useProfileDraft, useProfileTest } from './use-auth-profile-draft';

import type { DraftState } from './auth-profile-builder-utils';
import type { AuthProfile } from '@/api/types';

import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

type BuilderStep = 'profile' | 'config' | 'validation' | 'test';

interface StepDef {
  id: BuilderStep;
  icon: typeof User;
  label: string;
  disabledFor?: string[];
}

export function AuthProfileBuilder({ profile: initialProfile }: { profile?: AuthProfile }) {
  const { t } = useTranslation('settings');
  const [activeStep, setActiveStep] = useState<BuilderStep>('profile');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);
  const {
    draft,
    setDraft,
    profile,
    derivedKey,
    hasConflict,
    isDirty,
    isPending,
    isReloading,
    reload,
    save,
    handleDelete,
    isDeleting,
    handleBack,
    UnsavedDialog,
  } = useProfileDraft(initialProfile);
  const { runTest, testResult, isTesting } = useProfileTest(draft, derivedKey);

  const handleTypeChange = (type: DraftState['type']) => {
    setDraft((current) => applyUseCase(current, type, profile?.hasSecret ?? false));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6">
      <BuilderHeader
        isEditing={!!profile}
        hasConflict={hasConflict}
        isReloading={isReloading}
        saveDisabled={!isDirty || isPending || hasConflict || isReloading}
        handleBack={handleBack}
        onDelete={() => setDeleteOpen(true)}
        onReload={() => setReloadOpen(true)}
        save={save}
      />
      <div className="fe-panel-strong flex min-h-0 flex-1 flex-col p-6">
        <BuilderNavigation type={draft.type} activeStep={activeStep} onStepChange={setActiveStep} />
        <BuilderContent
          state={{
            draft,
            setDraft,
            derivedKey,
            handleTypeChange,
            activeStep,
            isEditing: !!profile,
            testResult,
            runTest,
            isTesting,
          }}
        />
        <PayloadPreview draft={draft} derivedKey={derivedKey} />
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('authProfiles.deleteTitle')}
        description={t('authProfiles.deleteDescription', { key: profile?.key ?? '' })}
        variant="destructive"
        onConfirm={handleDelete}
        loading={isDeleting}
      />

      <ConfirmDialog
        open={reloadOpen}
        onOpenChange={setReloadOpen}
        title={t('authProfiles.editConflict.reload')}
        description={t('authProfiles.editConflict.discardMessage')}
        confirmLabel={t('authProfiles.editConflict.discardAndReload')}
        variant="destructive"
        onConfirm={() => {
          void reload().then((reloaded) => {
            if (reloaded) setActiveStep('profile');
          });
        }}
      />

      <UnsavedDialog />
    </div>
  );
}

interface BuilderContentState {
  draft: DraftState;
  setDraft: React.Dispatch<React.SetStateAction<DraftState>>;
  derivedKey: string;
  handleTypeChange: (type: DraftState['type']) => void;
  activeStep: BuilderStep;
  isEditing: boolean;
  testResult: ReturnType<typeof useProfileTest>['testResult'];
  runTest: () => void;
  isTesting: boolean;
}

function BuilderContent({ state }: { state: BuilderContentState }) {
  const {
    activeStep,
    draft,
    derivedKey,
    setDraft,
    isEditing,
    handleTypeChange,
    testResult,
    runTest,
    isTesting,
  } = state;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {activeStep === 'profile' ? (
        <StepProfile
          draft={draft}
          derivedKey={derivedKey}
          isEditing={isEditing}
          onChange={setDraft}
          onTypeChange={handleTypeChange}
        />
      ) : null}
      {activeStep === 'config' ? <StepConfig draft={draft} onChange={setDraft} /> : null}
      {activeStep === 'validation' ? <StepValidation draft={draft} onChange={setDraft} /> : null}
      {activeStep === 'test' ? (
        <StepTest
          draft={draft}
          onChange={setDraft}
          testResult={testResult}
          onRunTest={runTest}
          isTesting={isTesting}
        />
      ) : null}
    </div>
  );
}

interface BuilderHeaderProps {
  isEditing: boolean;
  hasConflict: boolean;
  isReloading: boolean;
  saveDisabled: boolean;
  handleBack: () => void;
  onDelete: () => void;
  onReload: () => void;
  save: () => void;
}

function BuilderHeader({
  isEditing,
  hasConflict,
  isReloading,
  saveDisabled,
  handleBack,
  onDelete,
  onReload,
  save,
}: BuilderHeaderProps) {
  const { t } = useTranslation('settings');

  return (
    <>
      <PageHeader
        title={isEditing ? t('authProfiles.editTitle') : t('authProfiles.createTitle')}
        description={t('authProfiles.description')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={handleBack}>
              <ArrowLeft className="mr-2 h-4 w-4" />
              {t('actions.back', { ns: 'common' })}
            </Button>
            {isEditing ? (
              <Button type="button" variant="outline" onClick={onDelete}>
                <Trash2 className="mr-2 h-4 w-4" />
                {t('actions.delete', { ns: 'common' })}
              </Button>
            ) : null}
            <Button type="button" onClick={save} disabled={saveDisabled}>
              <Save className="mr-2 h-4 w-4" />
              {t('actions.save', { ns: 'common' })}
            </Button>
          </div>
        }
      />
      {hasConflict ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/5 px-4 py-3">
          <p role="alert" className="text-sm">
            {t('authProfiles.editConflict.message')}
          </p>
          <Button type="button" variant="outline" onClick={onReload} disabled={isReloading}>
            {t('authProfiles.editConflict.reload')}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function BuilderNavigation({
  type,
  activeStep,
  onStepChange,
}: {
  type: DraftState['type'];
  activeStep: BuilderStep;
  onStepChange: (step: BuilderStep) => void;
}) {
  const { t } = useTranslation('settings');
  const steps: StepDef[] = [
    { id: 'profile', icon: User, label: t('authProfiles.steps.profile') },
    { id: 'config', icon: Settings, label: t('authProfiles.steps.config') },
    {
      id: 'validation',
      icon: Check,
      label: t('authProfiles.steps.validation'),
      disabledFor: ['api_key', 'oidc_standard'],
    },
    { id: 'test', icon: Play, label: t('authProfiles.steps.test') },
  ];

  const isStepDisabled = (step: StepDef) => step.disabledFor?.includes(type) ?? false;

  const availableSteps = steps.filter((s) => !isStepDisabled(s));
  const currentStepIndex = availableSteps.findIndex((s) => s.id === activeStep);
  const previousStep = currentStepIndex > 0 ? availableSteps[currentStepIndex - 1] : null;
  const nextStep =
    currentStepIndex < availableSteps.length - 1 ? availableSteps[currentStepIndex + 1] : null;

  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="fe-tablist flex flex-wrap">
          {steps.map((step) => (
            <StepButton
              key={step.id}
              step={step}
              active={activeStep === step.id}
              disabled={isStepDisabled(step)}
              onClick={() => onStepChange(step.id)}
            />
          ))}
        </div>
        <div className="fe-tablist flex flex-wrap">
          <button
            type="button"
            onClick={() => previousStep && onStepChange(previousStep.id)}
            disabled={!previousStep}
            className="fe-tab-trigger"
          >
            <ArrowLeft className="h-4 w-4" />
            {t('authProfiles.steps.previous')}
          </button>
          <button
            type="button"
            onClick={() => nextStep && onStepChange(nextStep.id)}
            disabled={!nextStep}
            className="fe-tab-trigger"
          >
            {t('authProfiles.steps.next')}
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

function StepButton({
  step,
  active,
  disabled,
  onClick,
}: {
  step: StepDef;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation('settings');
  const Icon = disabled ? Lock : step.icon;
  const button = (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-active={active}
      className="fe-tab-trigger"
    >
      <Icon className="h-4 w-4" />
      {step.label}
    </button>
  );
  if (!disabled) return button;

  return (
    <TooltipProvider delayDuration={120}>
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent>{t('authProfiles.steps.validationDisabledTooltip')}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function PayloadPreview({ draft, derivedKey }: { draft: DraftState; derivedKey: string }) {
  const { t } = useTranslation('settings');
  const payload = buildPayload(draft, derivedKey);
  const preview = {
    ...payload,
    secretPayload: payload.secretPayload
      ? Object.fromEntries(Object.keys(payload.secretPayload).map((key) => [key, '***']))
      : undefined,
  };

  return (
    <details className="mt-6 border-t pt-5">
      <summary className="cursor-pointer text-sm font-semibold">
        {t('authProfiles.advancedTitle')}
      </summary>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <p className="text-sm font-medium">{t('authProfiles.humanSummary')}</p>
          <p className="text-muted-foreground text-sm">{summarizeDraft(draft, t)}</p>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">{t('authProfiles.generatedPayload')}</p>
          <pre className="bg-muted/25 max-w-full min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-xl border p-3 text-xs">
            {JSON.stringify(preview, null, 2)}
          </pre>
        </div>
      </div>
    </details>
  );
}
