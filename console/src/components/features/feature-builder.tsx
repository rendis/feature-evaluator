import { useNavigate } from '@tanstack/react-router';
import { Code, FileText, Save, Settings, ToggleLeft, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  buildCreatePayload,
  buildUpdatePayload,
  createDraft,
  serializeSnapshot,
  summarizeDraft,
  validateDraft,
  type FeatureDraft,
} from './feature-builder-utils';
import { StepConfig } from './feature-step-config';
import { StepFeature } from './feature-step-feature';
import { StepInputs } from './feature-step-inputs';
import { StepValue } from './feature-step-value';

import type { Feature } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { BuilderPreview } from '@/components/shared/builder-preview';
import { BuilderSteps, type BuilderStep as Step } from '@/components/shared/builder-steps';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { getVisibleErrorMessage } from '@/lib/display-error';
import {
  useCreateFeature,
  useDeleteFeature,
  useUpdateFeature,
} from '@/mutations/feature-mutations';

type BuilderStep = 'feature' | 'value' | 'inputs' | 'config';

interface FeatureBuilderProps {
  feature?: Feature;
}

function useFeatureEditor(current?: Feature) {
  const [feature] = useState(current);
  const { t } = useTranslation('features');
  const navigate = useNavigate();
  const createFeature = useCreateFeature();
  const updateFeature = useUpdateFeature();
  const deleteFeature = useDeleteFeature();

  const [draft, setDraft] = useState<FeatureDraft>(() => createDraft(feature));
  const [savedSnapshot, setSavedSnapshot] = useState(() => serializeSnapshot(draft));

  const isPending = createFeature.isPending || updateFeature.isPending;
  const isDirty = serializeSnapshot(draft) !== savedSnapshot;

  const { handleBack, UnsavedDialog, markClean } = useUnsavedChanges({
    isDirty,
    backTo: feature ? '/features/$featureKey' : '/features',
    backParams: feature ? { featureKey: feature.key } : undefined,
    blockNavigation: true,
  });

  useSubmissionLoadingModal(isPending, feature ? 'update' : 'create');

  const validationError = validateDraft(draft, t, feature);

  const onSaved = (featureKey: string) => {
    markClean();
    setSavedSnapshot(serializeSnapshot(draft));
    toast.success(t('form.success'));
    void navigate({ to: '/features/$featureKey', params: { featureKey } });
  };

  const save = () => {
    if (validationError) {
      toast.error(validationError);
      return;
    }

    if (feature) {
      updateFeature.mutate(
        { key: feature.key, data: buildUpdatePayload(draft, feature) },
        {
          onSuccess: () => onSaved(feature.key),
          onError: (error) =>
            toast.error(
              error instanceof ApiClientError && error.messageKey === 'error.featureConflict'
                ? t('errors.editConflict', { ns: 'common' })
                : getVisibleErrorMessage(error, t('form.error')),
            ),
        },
      );
      return;
    }

    createFeature.mutate(buildCreatePayload(draft), {
      onSuccess: (created) => onSaved(created.key),
      onError: (error) => toast.error(getVisibleErrorMessage(error, t('form.error'))),
    });
  };

  const handleDelete = () => {
    if (!feature) return;
    deleteFeature.mutate(feature.key, {
      onSuccess: () => {
        markClean();
        toast.success(t('delete.success'));
        void navigate({ to: '/features' });
      },
      onError: () => toast.error(t('delete.error')),
    });
  };

  return {
    feature,
    draft,
    setDraft,
    handleBack,
    UnsavedDialog,
    validationError,
    save,
    handleDelete,
    canSave: isDirty && !isPending,
    deleting: deleteFeature.isPending,
  };
}

export function FeatureBuilder({ feature: current }: FeatureBuilderProps) {
  const { t } = useTranslation('features');
  const editor = useFeatureEditor(current);
  const { feature, draft, setDraft, UnsavedDialog } = editor;
  const isEditing = !!feature;
  const [activeStep, setActiveStep] = useState<BuilderStep>('feature');
  const [deleteOpen, setDeleteOpen] = useState(false);

  const steps = useBuilderSteps();

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-6">
      <PageHeader
        onBack={editor.handleBack}
        title={isEditing ? t('form.editTitle') : t('form.createTitle')}
        description={feature?.key}
        actions={
          <div className="flex flex-wrap gap-2">
            {isEditing ? (
              <Button
                type="button"
                variant="outline"
                className="text-destructive"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 className="size-4" />
                {t('actions.delete', { ns: 'common' })}
              </Button>
            ) : null}
            <Button type="button" onClick={editor.save} disabled={!editor.canSave}>
              <Save className="size-4" />
              {t('actions.save', { ns: 'common' })}
            </Button>
          </div>
        }
      />

      <div className="fe-panel flex min-h-0 min-w-0 flex-1 flex-col p-3 sm:p-6">
        <BuilderSteps steps={steps} active={activeStep} onChange={setActiveStep} />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {activeStep === 'feature' ? (
            <StepFeature draft={draft} isEditing={isEditing} onChange={setDraft} />
          ) : null}
          {activeStep === 'value' ? (
            <StepValue draft={draft} isEditing={isEditing} onChange={setDraft} />
          ) : null}
          {activeStep === 'inputs' ? <StepInputs draft={draft} onChange={setDraft} /> : null}
          {activeStep === 'config' ? <StepConfig draft={draft} onChange={setDraft} /> : null}
        </div>

        <BuilderPreview
          summary={() => summarizeDraft(draft, t)}
          payload={() => (feature ? buildUpdatePayload(draft, feature) : buildCreatePayload(draft))}
          error={editor.validationError}
        />
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('delete.title')}
        description={t('delete.description', { key: feature?.key ?? '' })}
        variant="destructive"
        onConfirm={editor.handleDelete}
        loading={editor.deleting}
      />

      <UnsavedDialog />
    </div>
  );
}

function useBuilderSteps() {
  const { t } = useTranslation('features');
  return useMemo<Step<BuilderStep>[]>(
    () => [
      {
        id: 'feature',
        icon: FileText,
        label: t('builder.steps.feature', { defaultValue: 'Feature' }),
      },
      { id: 'value', icon: ToggleLeft, label: t('builder.steps.value', { defaultValue: 'Valor' }) },
      { id: 'inputs', icon: Code, label: t('builder.steps.inputs', { defaultValue: 'Inputs' }) },
      {
        id: 'config',
        icon: Settings,
        label: t('builder.steps.config', { defaultValue: 'Configuracion' }),
      },
    ],
    [t],
  );
}
