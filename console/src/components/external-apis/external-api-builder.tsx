import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  DatabaseZap,
  Globe,
  ListTree,
  Play,
  Save,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  areDraftVariablesEqual,
  buildExternalApiConfig,
  collectSecretKeys,
  createExternalApiDraft,
  detectDraftVariables,
  draftVariablesToInputDescriptors,
  jsonToVisualNodes,
  parseParamInputValue,
  renderDraftRequest,
  visualNodesToJson,
  type DraftVariableConfig,
  type ExternalApiDraft,
  type UpdateDraft,
} from './external-api-builder-utils';
import { UrlStep, ValidationStep } from './external-api-configuration-steps';
import { RequestStep } from './external-api-request-step';
import { ExternalApiTestPanel } from './external-api-test-panel';
import {
  canUseSchemaTestResponse,
  getExternalApiTestResponseBody,
} from './external-api-test-utils';
import { ResponseSchemaModal } from './response-schema-modal';
import { VariablesManagerModal } from './variables-manager-modal';

import type { ExternalApiUpsertRequest } from '@/api/external-apis';
import type {
  ExternalApi,
  ExternalApiResponseValidation,
  ExternalApiTestResponse,
} from '@/api/types';
import type { Dispatch, SetStateAction } from 'react';

import { ApiClientError } from '@/api/client';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { useGlobalLoadingModal } from '@/hooks/use-global-loading';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { getVisibleErrorMessage } from '@/lib/display-error';
import { slugifyResourceKey } from '@/lib/resource-key';
import {
  useCreateExternalApi,
  useDeleteExternalApi,
  useTestExternalApi,
  useUpdateExternalApi,
} from '@/mutations/external-api-mutations';
import { externalApiQueries } from '@/queries/external-api-queries';
import { reloadEditDetail } from '@/queries/reload-edit-detail';

type BuilderStep = 'url' | 'request' | 'validation' | 'test';

interface ExternalApiBuilderProps {
  externalApi?: ExternalApi;
}

export function ExternalApiBuilder({ externalApi }: ExternalApiBuilderProps) {
  const editor = useExternalApiEditor(externalApi);
  return (
    <div className="flex h-[calc(100dvh-6.5rem)] min-h-0 flex-col gap-6">
      <BuilderHeader editor={editor} />
      <div className="fe-panel-strong flex min-h-0 flex-1 flex-col p-6">
        <BuilderNavigation
          activeStep={editor.activeStep}
          setActiveStep={editor.setActiveStep}
          variableCount={Object.keys(editor.draft.variables).length}
          setVariablesModalOpen={editor.setVariablesModalOpen}
        />
        <BuilderPanels editor={editor} />
      </div>
      <BuilderDialogs editor={editor} />
    </div>
  );
}

const requestFields = [
  'method',
  'url',
  'headers',
  'bodyMode',
  'bodyRootType',
  'bodyRaw',
  'bodyVisual',
  'variables',
  'secretPayload',
  'replaceSecret',
  'testInputs',
] as const;

function useApiDraft(initialExternalApi?: ExternalApi) {
  const mutation = useTestExternalApi();
  const [state, setState] = useState(() => ({
    draft: createExternalApiDraft(initialExternalApi),
    responseHeaderKeys: [] as string[],
  }));
  const setDraft: SetDraft = (change) => {
    // Detach in-flight requests so late results and toasts cannot reach a new draft.
    mutation.reset();
    setState((current) => {
      const draft = typeof change === 'function' ? change(current.draft) : change;
      // Header names remain useful for completion while editing only the validation.
      const requestChanged = requestFields.some((key) => current.draft[key] !== draft[key]);
      return { draft, responseHeaderKeys: requestChanged ? [] : current.responseHeaderKeys };
    });
  };
  const setHeaderKeys = (responseHeaderKeys: string[]) =>
    setState((current) => ({ ...current, responseHeaderKeys }));
  return { ...state, setDraft, setHeaderKeys, mutation };
}

function useExternalApiEditor(initialExternalApi?: ExternalApi) {
  const [externalApi, setExternalApi] = useState(initialExternalApi);
  const { draft, setDraft, setHeaderKeys, responseHeaderKeys, mutation } =
    useApiDraft(initialExternalApi);
  const [activeStep, setActiveStep] = useState<BuilderStep>('url');
  const [variablesModalOpen, setVariablesModalOpen] = useState(false);
  const [schemaModalOpen, setSchemaModalOpen] = useState(false);
  const updateDraft = useDraftFieldUpdates(setDraft);
  const body = useRequestBodyEditor(draft, updateDraft);
  const variables = useVariableActions(setDraft);
  const derivedKey = externalApi?.key || slugifyResourceKey(draft.name);
  const { payload, signature, previewRequest } = useMemo(() => {
    const config = buildExternalApiConfig(draft);
    const secretPayload = Object.fromEntries(
      Object.entries(draft.secretPayload).filter(([, value]) => value.trim()),
    );
    return {
      payload: { ...config, key: derivedKey, secretPayload },
      signature: JSON.stringify(config),
      previewRequest: renderDraftRequest(draft, draft.testInputs),
    };
  }, [draft, derivedKey]);
  const inputDescriptors = useMemo(
    () => draftVariablesToInputDescriptors(draft.variables),
    [draft.variables],
  );
  const test = useApiTestActions({
    draft,
    payload,
    mutation,
    setHeaderKeys,
    inputDescriptors,
    currentKey: externalApi?.key,
  });
  const persistence = useApiPersistence({
    externalApi,
    setExternalApi,
    draft,
    setDraft,
    payload,
    signature,
    bodyJsonError: body.bodyJsonError,
    setBodyJsonError: body.setBodyJsonError,
    setActiveStep,
  });
  const schema = useSchemaActions(test.validationResult, setDraft, setActiveStep);

  const setTestInputs: Dispatch<SetStateAction<Record<string, string>>> = (nextValue) => {
    setDraft((current) => ({
      ...current,
      testInputs: typeof nextValue === 'function' ? nextValue(current.testInputs) : nextValue,
    }));
  };

  return {
    externalApi,
    draft,
    activeStep,
    setActiveStep,
    variablesModalOpen,
    setVariablesModalOpen,
    schemaModalOpen,
    setSchemaModalOpen,
    updateDraft,
    derivedKey,
    inputDescriptors,
    responseHeaderKeys,
    responseValidation: payload.responseValidation,
    request: payload.request,
    previewRequest,
    setTestInputs,
    body,
    variables,
    test,
    persistence,
    schema,
  };
}

interface EditorProps {
  editor: ReturnType<typeof useExternalApiEditor>;
}

function BuilderHeader({ editor }: EditorProps) {
  const { t } = useTranslation('external-apis');
  const { draft } = editor;
  const {
    handleBack,
    setDeleteOpen,
    handleSave,
    saveEnabled,
    hasConflict,
    setReloadOpen,
    isReloading,
  } = editor.persistence;
  const isEditing = Boolean(editor.externalApi);
  return (
    <>
      <PageHeader
        title={isEditing ? t('editTitle', { name: draft.name }) : t('createTitle')}
        description={t('subtitle')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={handleBack}>
              <ArrowLeft className="mr-2 h-4 w-4" />
              {t('actions.back')}
            </Button>
            {isEditing ? (
              <Button type="button" variant="outline" onClick={() => setDeleteOpen(true)}>
                <Trash2 className="mr-2 h-4 w-4" />
                {t('actions.delete')}
              </Button>
            ) : null}
            <Button
              type="button"
              onClick={handleSave}
              disabled={!saveEnabled}
              className={
                saveEnabled
                  ? 'animate-pulse [animation-iteration-count:1] motion-reduce:animate-none'
                  : undefined
              }
            >
              <Save className="mr-2 h-4 w-4" />
              {t('actions.save')}
            </Button>
          </div>
        }
      />

      {hasConflict ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/5 px-4 py-3">
          <p role="alert" className="text-sm">
            {t('editConflict.message')}
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => setReloadOpen(true)}
            disabled={isReloading}
          >
            {t('editConflict.reload')}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function BuilderNavigation({
  activeStep,
  setActiveStep,
  variableCount,
  setVariablesModalOpen,
}: {
  activeStep: BuilderStep;
  setActiveStep: (step: BuilderStep) => void;
  variableCount: number;
  setVariablesModalOpen: (open: boolean) => void;
}) {
  const { t } = useTranslation('external-apis');
  const steps = useMemo(
    () =>
      [
        { id: 'url', icon: Globe, label: t('steps.urlMethod') },
        { id: 'request', icon: DatabaseZap, label: t('steps.request') },
        { id: 'validation', icon: Check, label: t('steps.validation') },
        { id: 'test', icon: Play, label: t('steps.test') },
      ] satisfies { id: BuilderStep; icon: typeof Globe; label: string }[],
    [t],
  );

  const currentStepIndex = steps.findIndex((step) => step.id === activeStep);
  const previousStep = currentStepIndex > 0 ? steps[currentStepIndex - 1] : null;
  const nextStep = currentStepIndex < steps.length - 1 ? steps[currentStepIndex + 1] : null;

  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="fe-tablist flex flex-wrap">
          {steps.map((step) => (
            <button
              key={step.id}
              type="button"
              onClick={() => setActiveStep(step.id)}
              data-active={activeStep === step.id}
              className="fe-tab-trigger"
            >
              <step.icon className="h-4 w-4" />
              {step.label}
            </button>
          ))}
        </div>

        <div className="fe-tablist flex flex-wrap">
          <button
            type="button"
            onClick={() => previousStep && setActiveStep(previousStep.id)}
            disabled={!previousStep}
            className="fe-tab-trigger"
          >
            <ArrowLeft className="h-4 w-4" />
            {t('actions.previous')}
          </button>

          <button
            type="button"
            onClick={() => nextStep && setActiveStep(nextStep.id)}
            disabled={!nextStep}
            className="fe-tab-trigger"
          >
            {t('actions.next')}
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setVariablesModalOpen(true)}
        className="bg-accent-soft text-accent-soft-foreground hover:bg-accent-soft/80 flex items-center gap-2 rounded-lg border border-accent-soft px-4 py-2 text-sm font-medium shadow-lg transition-colors"
      >
        <ListTree className="h-4 w-4" />
        {t('actions.variablesManager', { count: variableCount })}
      </button>
    </div>
  );
}

function BuilderPanels({ editor }: EditorProps) {
  const {
    activeStep,
    draft,
    updateDraft,
    derivedKey,
    externalApi,
    responseValidation,
    setSchemaModalOpen,
    inputDescriptors,
    setTestInputs,
  } = editor;
  const { handleTest, isTesting, validationResult } = editor.test;
  const { handleUseLastResponseAsSchema } = editor.schema;
  const { urlVariables, hasSchema, schemaPreview } = useStepPresentation(draft, responseValidation);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {activeStep === 'url' && (
        <UrlStep
          draft={draft}
          updateDraft={updateDraft}
          derivedKey={derivedKey}
          urlVariables={urlVariables}
        />
      )}

      {activeStep === 'request' && (
        <RequestStep
          draft={draft}
          updateDraft={updateDraft}
          {...editor.body}
          hasSecrets={Boolean(externalApi?.hasSecrets)}
          secretKeys={collectSecretKeys(editor.request)}
          hasRequestBody={['POST', 'PUT', 'PATCH'].includes(draft.method)}
        />
      )}

      {activeStep === 'validation' && (
        <ValidationStep
          draft={draft}
          updateDraft={updateDraft}
          responseValidation={responseValidation}
          responseHeaderKeys={editor.responseHeaderKeys}
          hasSchema={hasSchema}
          schemaPreview={schemaPreview}
          onSchemaOpen={() => setSchemaModalOpen(true)}
        />
      )}

      {activeStep === 'test' ? (
        <ExternalApiTestPanel
          inputs={inputDescriptors}
          paramInputValues={draft.testInputs}
          onParamInputValuesChange={setTestInputs}
          testResult={validationResult}
          isTesting={isTesting}
          onRunTest={handleTest}
          onUseResponseAsSchema={
            canUseSchemaTestResponse(validationResult) ? handleUseLastResponseAsSchema : undefined
          }
          previewRequest={editor.previewRequest}
          className="min-h-0 flex-1"
        />
      ) : null}
    </div>
  );
}

function useStepPresentation(
  draft: ExternalApiDraft,
  responseValidation: ExternalApiResponseValidation,
) {
  const urlVariables = useMemo(
    () =>
      Object.entries(draft.variables)
        .filter(([, config]) =>
          [...config.locations].some((location) => location.startsWith('url_')),
        )
        .sort(([left], [right]) => left.localeCompare(right)),
    [draft.variables],
  );

  const hasSchema = hasResponseSchemaSample(draft.responseSchema);
  const schemaPreview = JSON.stringify(responseValidation.body.schema ?? {}, null, 2);
  return { urlVariables, hasSchema, schemaPreview };
}

function BuilderDialogs({ editor }: EditorProps) {
  const { t } = useTranslation('external-apis');
  const {
    externalApi,
    draft,
    derivedKey,
    variablesModalOpen,
    setVariablesModalOpen,
    schemaModalOpen,
    setSchemaModalOpen,
    responseValidation,
    inputDescriptors,
    setTestInputs,
  } = editor;
  const { addManualVariable, renameManualVariable, removeManualVariable, updateVariableConfig } =
    editor.variables;
  const { isTesting, handleSchemaTest } = editor.test;
  const { handleSchemaApply } = editor.schema;
  const {
    deleteOpen,
    setDeleteOpen,
    handleDelete,
    isDeleting,
    reloadOpen,
    setReloadOpen,
    reload,
    UnsavedDialog,
  } = editor.persistence;
  return (
    <>
      <VariablesManagerModal
        open={variablesModalOpen}
        onOpenChange={setVariablesModalOpen}
        variables={draft.variables}
        onAddVariable={addManualVariable}
        onRenameVariable={renameManualVariable}
        onRemoveVariable={removeManualVariable}
        onTypeChange={(name, type) => updateVariableConfig(name, 'type', type)}
        onRequiredChange={(name, required) => updateVariableConfig(name, 'required', required)}
      />

      <ResponseSchemaModal
        open={schemaModalOpen}
        onOpenChange={setSchemaModalOpen}
        schema={responseValidation.body.schema}
        sampleResponseText={draft.responseSchema}
        inputs={inputDescriptors}
        paramInputValues={draft.testInputs}
        onParamInputValuesChange={setTestInputs}
        testResult={editor.test.sample}
        isTesting={isTesting}
        onRunTest={handleSchemaTest}
        previewRequest={editor.previewRequest}
        onApply={handleSchemaApply}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('delete.title')}
        description={t('delete.description', { key: externalApi?.key ?? derivedKey })}
        variant="destructive"
        onConfirm={handleDelete}
        loading={isDeleting}
      />

      <ConfirmDialog
        open={reloadOpen}
        onOpenChange={setReloadOpen}
        title={t('editConflict.reload')}
        description={t('editConflict.discardMessage')}
        confirmLabel={t('editConflict.discardAndReload')}
        variant="destructive"
        onConfirm={() => void reload()}
      />

      <UnsavedDialog />
    </>
  );
}

interface PersistenceArgs {
  externalApi?: ExternalApi;
  setExternalApi: (api: ExternalApi) => void;
  draft: ExternalApiDraft;
  setDraft: SetDraft;
  payload: ExternalApiUpsertRequest;
  signature: string;
  bodyJsonError: string | null;
  setBodyJsonError: (error: string | null) => void;
  setActiveStep: (step: BuilderStep) => void;
}

function useApiPersistence(args: PersistenceArgs) {
  const { externalApi, signature, payload, setDraft, setBodyJsonError } = args;
  const [savedSignature, setSavedSignature] = useState(signature);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [hasConflict, setHasConflict] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);
  // Stored secrets are never loaded into the editor. Only new values can be dirty.
  const isDirty =
    signature !== savedSignature || Object.keys(payload.secretPayload ?? {}).length > 0;
  const { handleBack, UnsavedDialog, markClean } = useUnsavedChanges({
    isDirty,
    backTo: '/settings/external-apis',
    blockNavigation: true,
  });
  const syncSavedState = (saved: ExternalApi) => {
    const nextDraft = createExternalApiDraft(saved);
    setDraft(nextDraft);
    setSavedSignature(JSON.stringify(buildExternalApiConfig(nextDraft)));
    setBodyJsonError(null);
  };
  const { reload, isReloading } = useReloadApi(args, { syncSavedState, markClean, setHasConflict });
  const { handleSave, isSaving } = useSaveApi(args, { syncSavedState, markClean, setHasConflict });
  const { handleDelete, isDeleting } = useDeleteApi(externalApi, markClean);
  const saveEnabled =
    isDirty && !isSaving && !hasConflict && !isReloading && args.bodyJsonError == null;

  return {
    handleBack,
    UnsavedDialog,
    handleSave,
    saveEnabled,
    hasConflict,
    reloadOpen,
    setReloadOpen,
    reload,
    isReloading,
    deleteOpen,
    setDeleteOpen,
    handleDelete,
    isDeleting,
  };
}

interface BaselineActions {
  syncSavedState: (saved: ExternalApi) => void;
  markClean: () => void;
  setHasConflict: (conflict: boolean) => void;
}

function useReloadApi(
  { externalApi, setExternalApi, setActiveStep }: PersistenceArgs,
  { syncSavedState, markClean, setHasConflict }: BaselineActions,
) {
  const { t } = useTranslation('external-apis');
  const queryClient = useQueryClient();
  const [isReloading, setIsReloading] = useState(false);
  useGlobalLoadingModal(isReloading, { title: t('editConflict.reloading') });
  const reload = async () => {
    if (!externalApi) return;
    setIsReloading(true);
    try {
      const latest = await reloadEditDetail(
        queryClient,
        externalApiQueries.detail(externalApi.key),
      );
      setExternalApi(latest);
      syncSavedState(latest);
      setActiveStep('url');
      markClean();
      setHasConflict(false);
    } catch {
      toast.error(t('editConflict.reloadError'));
    } finally {
      setIsReloading(false);
    }
  };

  return { reload, isReloading };
}

function useSaveApi(
  { externalApi, setExternalApi, draft, payload }: PersistenceArgs,
  { syncSavedState, markClean, setHasConflict }: BaselineActions,
) {
  const { t } = useTranslation('external-apis');
  const navigate = useNavigate();
  const createExternalApi = useCreateExternalApi();
  const updateExternalApi = useUpdateExternalApi();

  const navigateToSavedApi = (saved: ExternalApi) =>
    void navigate({ to: '/settings/external-apis/$key', params: { key: saved.key } });

  const handleSave = () => {
    const validationError = validateExternalApiDraft(draft, true);
    if (validationError) {
      toast.error(t(validationError));
      return;
    }

    if (externalApi) {
      updateExternalApi.mutate(
        {
          key: externalApi.key,
          data: { ...payload, expectedId: externalApi.id, expectedVersion: externalApi.version },
        },
        {
          onSuccess: (saved) => {
            markClean();
            setExternalApi(saved);
            syncSavedState(saved);
            toast.success(t('messages.updated'));
            navigateToSavedApi(saved);
          },
          onError: (error) => {
            if (
              error instanceof ApiClientError &&
              error.status === 409 &&
              error.messageKey === 'error.externalAPIConflict'
            ) {
              setHasConflict(true);
            } else {
              toast.error(getVisibleErrorMessage(error, t('messages.saveError')));
            }
          },
        },
      );
      return;
    }

    createExternalApi.mutate(payload, {
      onSuccess: (saved) => {
        markClean();
        toast.success(t('messages.created'));
        navigateToSavedApi(saved);
      },
      onError: (error) => toast.error(getVisibleErrorMessage(error, t('messages.saveError'))),
    });
  };

  return { handleSave, isSaving: createExternalApi.isPending || updateExternalApi.isPending };
}

function useDeleteApi(externalApi: ExternalApi | undefined, markClean: () => void) {
  const { t } = useTranslation('external-apis');
  const navigate = useNavigate();
  const deleteExternalApi = useDeleteExternalApi();
  const handleDelete = () => {
    if (!externalApi) {
      return;
    }

    deleteExternalApi.mutate(externalApi.key, {
      onSuccess: () => {
        markClean();
        toast.success(t('messages.deleted'));
        void navigate({ to: '/settings/external-apis' });
      },
      onError: (error) => toast.error(getVisibleErrorMessage(error, t('messages.deleteError'))),
    });
  };

  return { handleDelete, isDeleting: deleteExternalApi.isPending };
}

function useSchemaActions(
  validationResult: ExternalApiTestResponse | null,
  setDraft: SetDraft,
  setActiveStep: (step: BuilderStep) => void,
) {
  const { t } = useTranslation('external-apis');
  const lastTestResponseBody = getExternalApiTestResponseBody(validationResult);
  const handleSchemaApply = ({
    sampleResponseText,
  }: {
    schema: Record<string, unknown>;
    sampleResponseText: string;
  }) => {
    try {
      const parsed = JSON.parse(sampleResponseText || '{}') as unknown;
      if (parsed == null || typeof parsed !== 'object') {
        toast.error(t('errors.schemaExampleObject'));
        return;
      }

      setDraft((current) => ({
        ...current,
        responseSchema: JSON.stringify(parsed, null, 2),
        responseSchemaRootType: Array.isArray(parsed) ? 'array' : 'object',
        responseSchemaVisual: buildVisualNodes(parsed),
      }));
    } catch {
      toast.error(t('errors.invalidJson'));
    }
  };

  const handleUseLastResponseAsSchema = () => {
    if (lastTestResponseBody === undefined) {
      return;
    }

    handleSchemaApply({
      schema: {},
      sampleResponseText: JSON.stringify(lastTestResponseBody, null, 2),
    });
    setActiveStep('validation');
  };

  return { handleSchemaApply, handleUseLastResponseAsSchema };
}

function buildNextManualVariableName(variables: Record<string, DraftVariableConfig>) {
  let index = 1;
  while (variables[`manual_var_${index}`]) {
    index += 1;
  }
  return `manual_var_${index}`;
}

function hasResponseSchemaSample(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.length > 0;
    }
    if (parsed && typeof parsed === 'object') {
      return Object.keys(parsed as Record<string, unknown>).length > 0;
    }
  } catch {
    return false;
  }

  return false;
}

function buildVisualNodes(value: unknown) {
  if (value == null || typeof value !== 'object') {
    return [];
  }
  return jsonToVisualNodes(value);
}

type SetDraft = Dispatch<SetStateAction<ExternalApiDraft>>;

function renameVariable(current: ExternalApiDraft, currentName: string, nextName: string) {
  const variable = current.variables[currentName];
  if (!variable || variable.origin !== 'manual' || currentName === nextName) {
    return current;
  }

  const { [currentName]: _removedVariable, ...nextVariables } = current.variables;
  nextVariables[nextName] = variable;

  const currentInputValue = current.testInputs[currentName];
  const { [currentName]: _removedInput, ...nextInputs } = current.testInputs;
  if (currentInputValue != null) {
    nextInputs[nextName] = currentInputValue;
  }

  return {
    ...current,
    variables: nextVariables,
    testInputs: nextInputs,
  };
}

function useVariableActions(setDraft: SetDraft) {
  const updateVariableConfig = (
    name: string,
    field: keyof Pick<DraftVariableConfig, 'type' | 'required'>,
    value: DraftVariableConfig[typeof field],
  ) => {
    setDraft((current) => {
      const currentVariable = current.variables[name];
      if (!currentVariable) {
        return current;
      }

      return {
        ...current,
        variables: {
          ...current.variables,
          [name]: {
            ...currentVariable,
            [field]: value,
          },
        },
      };
    });
  };

  const addManualVariable = () => {
    setDraft((current) => {
      const name = buildNextManualVariableName(current.variables);
      return {
        ...current,
        variables: {
          ...current.variables,
          [name]: {
            origin: 'manual',
            type: 'any',
            required: false,
            locations: new Set(),
          },
        },
      };
    });
  };

  const removeManualVariable = (name: string) => {
    setDraft((current) => {
      const variable = current.variables[name];
      if (!variable || variable.origin !== 'manual') {
        return current;
      }

      const { [name]: _removedVariable, ...nextVariables } = current.variables;
      const { [name]: _removedInput, ...nextInputs } = current.testInputs;

      return {
        ...current,
        variables: nextVariables,
        testInputs: nextInputs,
      };
    });
  };

  const renameManualVariable = (currentName: string, nextName: string) =>
    setDraft((current) => renameVariable(current, currentName, nextName));

  return { updateVariableConfig, addManualVariable, renameManualVariable, removeManualVariable };
}

function useDraftFieldUpdates(setDraft: SetDraft): UpdateDraft {
  const syncDetectedVariables = (nextDraft: ExternalApiDraft): ExternalApiDraft => {
    const nextVariables = detectDraftVariables(nextDraft);
    if (areDraftVariablesEqual(nextDraft.variables, nextVariables)) {
      return nextDraft;
    }
    return {
      ...nextDraft,
      variables: nextVariables,
    };
  };

  const updateDraft = <Key extends keyof ExternalApiDraft>(
    key: Key,
    value: ExternalApiDraft[Key],
  ) => {
    setDraft((current) => {
      const nextDraft = { ...current, [key]: value };
      return key === 'url' ||
        key === 'headers' ||
        key === 'bodyMode' ||
        key === 'bodyRaw' ||
        key === 'bodyVisual' ||
        key === 'method'
        ? syncDetectedVariables(nextDraft)
        : nextDraft;
    });
  };

  return updateDraft;
}

function useRequestBodyEditor(draft: ExternalApiDraft, updateDraft: UpdateDraft) {
  const { t } = useTranslation('external-apis');
  const [bodyJsonError, setBodyJsonError] = useState<string | null>(null);
  const handleFormatJson = (field: 'bodyRaw') => {
    try {
      const formatted = JSON.stringify(JSON.parse(draft[field]), null, 2);
      updateDraft(field, formatted);
      setBodyJsonError(null);
    } catch {
      setBodyJsonError(t('errors.invalidJson'));
    }
  };

  const handleBodyModeSwitch = (nextMode: ExternalApiDraft['bodyMode']) => {
    setBodyJsonError(null);

    if (nextMode === 'visual' && draft.bodyMode === 'json') {
      try {
        const parsed = JSON.parse(draft.bodyRaw || '{}') as unknown;
        if (parsed == null || typeof parsed !== 'object') {
          setBodyJsonError(t('errors.bodyObject'));
          return;
        }
        updateDraft('bodyRootType', Array.isArray(parsed) ? 'array' : 'object');
        updateDraft('bodyVisual', buildVisualNodes(parsed));
        updateDraft('bodyMode', nextMode);
        return;
      } catch {
        setBodyJsonError(t('errors.invalidJson'));
        return;
      }
    }

    if (nextMode === 'json' && draft.bodyMode === 'visual') {
      updateDraft(
        'bodyRaw',
        JSON.stringify(visualNodesToJson(draft.bodyVisual, draft.bodyRootType), null, 2),
      );
      updateDraft('bodyMode', nextMode);
      return;
    }

    updateDraft('bodyMode', nextMode);
  };

  return { bodyJsonError, setBodyJsonError, handleFormatJson, handleBodyModeSwitch };
}

function validateJsonObject(raw: string, objectError: string) {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed == null || typeof parsed !== 'object' ? objectError : null;
  } catch {
    return 'errors.invalidJson';
  }
}

function validateExternalApiDraft(draft: ExternalApiDraft, requireResponseValidation: boolean) {
  if (!draft.name.trim()) return 'errors.nameRequired';
  if (!draft.url.trim()) return 'errors.urlRequired';

  if (['POST', 'PUT', 'PATCH'].includes(draft.method) && draft.bodyMode === 'json') {
    const error = validateJsonObject(draft.bodyRaw || '{}', 'errors.bodyObject');
    if (error) return error;
  }

  if (draft.httpCodeMode === 'custom') {
    const codes = draft.httpCodeCustom
      .split(',')
      .map((value) => Number(value.trim()))
      .filter((value) => !Number.isNaN(value));
    if (codes.length === 0) {
      return 'errors.httpCodesRequired';
    }
  }

  if (
    requireResponseValidation &&
    (draft.validationMode === 'responseBody' || draft.validationMode === 'both')
  ) {
    if (!draft.expression.trim()) {
      return 'errors.expressionRequired';
    }

    return validateJsonObject(draft.responseSchema || '{}', 'errors.schemaExampleObject');
  }

  return null;
}

interface ApiTestActions {
  draft: ExternalApiDraft;
  mutation: ReturnType<typeof useTestExternalApi>;
  setHeaderKeys: (keys: string[]) => void;
  payload: ExternalApiUpsertRequest;
  inputDescriptors: ReturnType<typeof draftVariablesToInputDescriptors>;
  currentKey?: string;
}

function useApiTestActions({
  draft,
  mutation: { mutate, data, isPending },
  setHeaderKeys,
  payload,
  inputDescriptors,
  currentKey,
}: ApiTestActions) {
  const { t } = useTranslation('external-apis');
  const [schemaOnly, setSchemaOnly] = useState(false);

  const runTest = (schemaValidation?: ExternalApiResponseValidation) => {
    const validationError = validateExternalApiDraft(draft, !schemaValidation);
    if (validationError) {
      toast.error(t(validationError));
      return;
    }

    const paramValues = testInputValues(inputDescriptors, draft.testInputs);

    setSchemaOnly(!!schemaValidation);
    mutate(
      {
        ...payload,
        currentKey,
        responseValidation: schemaValidation ?? payload.responseValidation,
        paramValues,
      },
      {
        onSuccess: (result) => {
          setHeaderKeys(Object.keys(result.details?.responseHeaders ?? {}).sort());
          if (schemaValidation) return;
          toast.success(result.ok ? t('messages.testPassed') : t('messages.testBlocked'));
        },
        onError: (error) => {
          setHeaderKeys([]);
          toast.error(getVisibleErrorMessage(error, t('messages.testError')));
        },
      },
    );
  };

  const handleTest = () => runTest();

  const handleSchemaTest = () => {
    runTest({
      mode: 'httpCode',
      http: { mode: 'any_2xx', codes: [] },
      body: { ...payload.responseValidation.body, expression: '' },
    });
  };

  return {
    handleTest,
    handleSchemaTest,
    isTesting: isPending,
    sample: data ?? null,
    validationResult: schemaOnly ? null : (data ?? null),
  };
}

function testInputValues(
  inputs: ReturnType<typeof draftVariablesToInputDescriptors>,
  testInputs: Record<string, string>,
) {
  return Object.fromEntries(
    inputs
      .map(
        (param) =>
          [param.name, parseParamInputValue(testInputs[param.name] ?? '', param.type)] as const,
      )
      .filter(([, value]) => value !== undefined),
  );
}
