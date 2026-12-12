import { useNavigate } from '@tanstack/react-router';
import { FileText, GaugeCircle, Save, SquareFunction, Trash2 } from 'lucide-react';
import { Activity, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  buildPayload,
  cloneRuleDraft,
  createDraft,
  serializeSnapshot,
  summarizeDraft,
  validateDraft,
  type RuleDraft,
} from './rule-builder-utils';
import { StepExpression } from './rule-step-expression';
import { StepRollout } from './rule-step-rollout';
import { StepRule } from './rule-step-rule';
import { useRuleDeletion } from './use-rule-deletion';

import type { Feature, Rule } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { BuilderPreview } from '@/components/shared/builder-preview';
import { BuilderSteps, type BuilderStep as Step } from '@/components/shared/builder-steps';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { getVisibleErrorMessage } from '@/lib/display-error';
import { useCreateRule, useUpdateRule } from '@/mutations/rule-mutations';

type BuilderStep = 'rule' | 'expression' | 'rollout';

interface RuleBuilderProps {
  feature: Feature;
  rule?: Rule;
  nextPriority?: number;
  initialDraft?: RuleDraft;
}

export function RuleBuilder(props: RuleBuilderProps) {
  const { feature, rule } = props;
  const { t } = useTranslation('rules');
  const isEditing = !!rule;
  const editor = useRuleDraft(props);
  const {
    draft,
    setDraft,
    validationError,
    expectedUpdatedAt,
    handleBack,
    UnsavedDialog,
    isDirty,
  } = editor;
  const { save, deletion, isPending } = useRuleActions(props, editor);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6">
      <PageHeader
        onBack={handleBack}
        title={isEditing ? t('editRule') : t('createRule')}
        description={isEditing ? `${feature.key} / ${rule.name}` : feature.key}
        actions={
          <div className="flex flex-wrap gap-2">
            {isEditing ? (
              <Button
                type="button"
                variant="outline"
                className="text-destructive"
                disabled={isPending || deletion.pending}
                onClick={() =>
                  deletion.request({
                    id: rule.id,
                    name: rule.name,
                    updatedAt: expectedUpdatedAt ?? rule.updatedAt,
                  })
                }
              >
                <Trash2 className="size-4" />
                {t('actions.delete', { ns: 'common' })}
              </Button>
            ) : null}
            <Button
              type="button"
              onClick={save}
              disabled={!isDirty || isPending || deletion.pending}
            >
              <Save className="size-4" />
              {t('actions.save', { ns: 'common' })}
            </Button>
          </div>
        }
      />

      <RuleEditorSteps feature={feature} draft={draft} setDraft={setDraft}>
        <BuilderPreview
          summary={() => summarizeDraft(draft, t)}
          payload={() => ({ ...buildPayload(draft, feature.valueType), expectedUpdatedAt })}
          error={validationError}
        />
      </RuleEditorSteps>
      {deletion.dialog}

      <UnsavedDialog />
    </div>
  );
}

function RuleEditorSteps({
  feature,
  draft,
  setDraft,
  children,
}: {
  feature: Feature;
  draft: RuleDraft;
  setDraft: React.Dispatch<React.SetStateAction<RuleDraft>>;
  children: React.ReactNode;
}) {
  const { t } = useTranslation('rules');
  const [activeStep, setActiveStep] = useState<BuilderStep>('rule');
  const steps = useMemo<Step<BuilderStep>[]>(
    () => [
      { id: 'rule', icon: FileText, label: t('builder.steps.rule', { defaultValue: 'Regla' }) },
      {
        id: 'expression',
        icon: SquareFunction,
        label: t('builder.steps.expression', { defaultValue: 'Expresion' }),
      },
      {
        id: 'rollout',
        icon: GaugeCircle,
        label: t('builder.steps.rollout', { defaultValue: 'Despliegue' }),
      },
    ],
    [t],
  );
  return (
    <div className="fe-panel flex min-h-0 min-w-0 flex-1 flex-col p-3 sm:p-6">
      <BuilderSteps steps={steps} active={activeStep} onChange={setActiveStep} />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {activeStep === 'rule' ? (
          <StepRule draft={draft} valueType={feature.valueType} onChange={setDraft} />
        ) : null}
        <Activity mode={activeStep === 'expression' ? 'visible' : 'hidden'}>
          <StepExpression draft={draft} feature={feature} onChange={setDraft} />
        </Activity>
        {activeStep === 'rollout' ? <StepRollout draft={draft} onChange={setDraft} /> : null}
      </div>

      {children}
    </div>
  );
}

function useRuleDraft({ feature, rule, nextPriority = 1, initialDraft }: RuleBuilderProps) {
  const { t } = useTranslation('rules');
  const isEditing = !!rule;
  const [expectedUpdatedAt] = useState(rule?.updatedAt);
  const [draft, setDraft] = useState<RuleDraft>(() =>
    initialDraft ? cloneRuleDraft(initialDraft) : createDraft(rule, feature, nextPriority),
  );
  const [savedSnapshot, setSavedSnapshot] = useState(() =>
    serializeSnapshot(
      isEditing || !initialDraft ? draft : createDraft(undefined, feature, nextPriority),
    ),
  );
  const isDirty = serializeSnapshot(draft) !== savedSnapshot;

  const { handleBack, UnsavedDialog, markClean } = useUnsavedChanges({
    isDirty,
    backTo: '/features/$featureKey',
    backParams: { featureKey: feature.key },
    blockNavigation: true,
  });
  const validationError = validateDraft(draft, feature.valueType, t);

  const markSaved = () => {
    markClean();
    setSavedSnapshot(serializeSnapshot(draft));
  };
  return {
    draft,
    setDraft,
    validationError,
    expectedUpdatedAt,
    handleBack,
    UnsavedDialog,
    markClean,
    markSaved,
    isDirty,
  };
}

function useRuleActions(
  { feature, rule }: RuleBuilderProps,
  {
    draft,
    expectedUpdatedAt,
    validationError,
    markSaved,
    markClean,
  }: ReturnType<typeof useRuleDraft>,
) {
  const { t } = useTranslation('rules');
  const navigate = useNavigate();
  const isEditing = !!rule;
  const createRule = useCreateRule(feature.key);
  const updateRule = useUpdateRule(feature.key);
  const deletion = useRuleDeletion(feature.key, () => {
    markClean();
    void navigate({ to: '/features/$featureKey', params: { featureKey: feature.key } });
  });
  const isPending = createRule.isPending || updateRule.isPending;
  useSubmissionLoadingModal(isPending, isEditing ? 'update' : 'create');
  const save = () => {
    if (validationError) {
      toast.error(validationError);
      return;
    }

    const payload = buildPayload(draft, feature.valueType);
    const callbacks = {
      onSuccess: () => {
        markSaved();
        toast.success(t('form.success'));
        void navigate({
          to: '/features/$featureKey',
          params: { featureKey: feature.key },
        });
      },
      onError: (error: Error) =>
        toast.error(
          error instanceof ApiClientError && error.messageKey === 'error.ruleConflict'
            ? t('errors.editConflict', { ns: 'common' })
            : getVisibleErrorMessage(error, t('form.error')),
        ),
    };

    if (isEditing && rule) {
      updateRule.mutate({ ruleId: rule.id, data: { ...payload, expectedUpdatedAt } }, callbacks);
      return;
    }

    createRule.mutate(payload, callbacks);
  };

  return { save, deletion, isPending };
}
