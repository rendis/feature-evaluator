import { AlertCircle, Code, FileJson } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { HighlightedTemplateInput } from './highlighted-template-field';
import { ResponseExpressionEditor } from './response-expression-editor';

import type {
  DraftVariableConfig,
  ExternalApiDraft,
  UpdateDraft,
} from './external-api-builder-utils';
import type { ExternalApiRequestConfig, ExternalApiResponseValidation } from '@/api/types';

import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

interface DraftViewProps {
  draft: ExternalApiDraft;
  updateDraft: UpdateDraft;
}
type UrlVariables = [string, DraftVariableConfig][];

export function UrlStep({
  draft,
  updateDraft,
  derivedKey,
  urlVariables,
}: DraftViewProps & { derivedKey: string; urlVariables: UrlVariables }) {
  const { t } = useTranslation('external-apis');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto pr-1">
        <ExternalApiActiveSwitch
          active={draft.active}
          onChange={(value) => updateDraft('active', value)}
        />

        <div className="grid gap-4 md:grid-cols-[minmax(0,1.4fr)_minmax(260px,0.8fr)]">
          <div>
            <label className="text-content-muted mb-1 block text-sm font-medium">
              {t('fields.name')}
            </label>
            <input
              type="text"
              aria-label={t('fields.name')}
              value={draft.name}
              onChange={(event) => updateDraft('name', event.target.value)}
              className="w-full rounded-lg border border-border bg-background px-4 py-2 text-foreground focus:border-ring focus:outline-none"
            />
          </div>

          <div>
            <label className="text-content-muted mb-1 block text-sm font-medium">
              {t('fields.key')}
            </label>
            <div
              title={derivedKey || t('empty.generatedKey')}
              className="text-content-body flex h-11 min-w-0 items-center overflow-hidden rounded-lg border border-border bg-background px-4 font-mono text-sm"
            >
              <span className="block min-w-0 truncate">
                {derivedKey || t('empty.generatedKey')}
              </span>
            </div>
          </div>
        </div>

        <p className="text-content-subtle -mt-2 text-xs">{t('hints.key')}</p>

        <div>
          <label className="text-content-muted mb-1 block text-sm font-medium">
            {t('fields.url')}
          </label>
          <div className="flex gap-2">
            <select
              aria-label={t('fields.method')}
              value={draft.method}
              onChange={(event) =>
                updateDraft('method', event.target.value as ExternalApiRequestConfig['method'])
              }
              className="w-32 rounded-lg border border-border bg-background px-4 py-2 pr-10 text-foreground focus:border-ring focus:outline-none"
            >
              {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method) => (
                <option key={method} value={method}>
                  {method}
                </option>
              ))}
            </select>
            <HighlightedTemplateInput
              label={t('fields.url')}
              value={draft.url}
              onChange={(value) => updateDraft('url', value)}
              placeholder={t('placeholders.urlTemplate')}
              className="flex-1 rounded-lg border border-border bg-background focus-within:border-ring"
            />
          </div>
          <p className="text-content-subtle mt-2 flex items-center gap-1 text-xs">
            <AlertCircle className="h-3 w-3" />
            {t('hints.url')}
          </p>
        </div>

        <UrlVariables urlVariables={urlVariables} />
      </div>
    </div>
  );
}

function UrlVariables({ urlVariables }: { urlVariables: UrlVariables }) {
  const { t } = useTranslation('external-apis');
  return (
    <div className="fe-panel-subtle p-4">
      <div className="mb-3">
        <h3 className="text-content-body text-sm font-medium">{t('sections.params')}</h3>
        <p className="text-content-subtle text-sm">{t('hints.urlDetectedParams')}</p>
      </div>

      {urlVariables.length === 0 ? (
        <p className="text-content-subtle text-sm italic">{t('empty.params')}</p>
      ) : (
        <div className="space-y-3">
          {urlVariables.map(([name, config]) => (
            <div
              key={name}
              className="fe-editor flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div>
                <div className="text-accent-soft-foreground font-mono text-sm">
                  {'{{'}
                  {name}
                  {'}}'}
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {[...config.locations]
                    .filter((location) => location.startsWith('url_'))
                    .sort()
                    .map((location) => (
                      <span key={`${name}-${location}`} className="fe-inline-meta">
                        {location.replace('_', ' ')}
                      </span>
                    ))}
                </div>
              </div>

              <div className="text-content-subtle text-xs">
                {config.required ? t('hints.forcedRequired') : t('hints.optionalSupported')}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function HttpValidationFields({ draft, updateDraft }: DraftViewProps) {
  const { t } = useTranslation('external-apis');
  return (
    <div className="fe-panel-subtle shrink-0 p-4">
      <label className="text-content-body mb-2 block text-sm font-medium">
        {t('fields.httpValidation')}
      </label>
      <div className="flex items-center gap-4">
        <select
          aria-label={t('fields.httpValidation')}
          value={draft.httpCodeMode}
          onChange={(event) =>
            updateDraft('httpCodeMode', event.target.value as ExternalApiDraft['httpCodeMode'])
          }
          className="w-full rounded-lg border border-border bg-background px-4 py-2.5 pr-10 text-sm text-content-body focus:border-ring focus:outline-none md:w-1/3"
        >
          <option value="2xx">{t('httpModes.2xx')}</option>
          <option value="custom">{t('httpModes.custom')}</option>
        </select>

        {draft.httpCodeMode === 'custom' ? (
          <input
            type="text"
            aria-label={t('fields.httpCodes')}
            value={draft.httpCodeCustom}
            onChange={(event) => updateDraft('httpCodeCustom', event.target.value)}
            className="flex-1 rounded-lg border border-border bg-background px-4 py-2.5 font-mono text-sm text-foreground focus:border-ring focus:outline-none"
            placeholder={t('placeholders.httpCodes')}
          />
        ) : null}
      </div>
      {draft.httpCodeMode === '2xx' ? (
        <p className="text-content-subtle mt-2 ml-1 text-xs">{t('hints.http2xx')}</p>
      ) : null}
    </div>
  );
}

export function ValidationStep({
  draft,
  updateDraft,
  responseValidation,
  responseHeaderKeys,
  hasSchema,
  schemaPreview,
  onSchemaOpen,
}: DraftViewProps & {
  responseValidation: ExternalApiResponseValidation;
  responseHeaderKeys: string[];
  hasSchema: boolean;
  schemaPreview: string;
  onSchemaOpen: () => void;
}) {
  const { t } = useTranslation('external-apis');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pr-1">
        <div className="shrink-0 rounded-lg border border-accent-soft bg-accent-soft p-4">
          <p className="text-accent-soft-foreground text-sm">{t('validationIntro')}</p>
        </div>

        <HttpValidationFields draft={draft} updateDraft={updateDraft} />
        <ResponseValidationFields
          draft={draft}
          updateDraft={updateDraft}
          responseValidation={responseValidation}
          responseHeaderKeys={responseHeaderKeys}
          hasSchema={hasSchema}
          schemaPreview={schemaPreview}
          onSchemaOpen={onSchemaOpen}
        />
      </div>
    </div>
  );
}

function ValidationModeButtons({ draft, updateDraft }: DraftViewProps) {
  const { t } = useTranslation('external-apis');
  return (
    <>
      {' '}
      {[
        { id: 'httpCode', label: t('responseModes.httpCode') },
        { id: 'responseBody', label: t('responseModes.responseBody') },
        { id: 'both', label: t('responseModes.both') },
      ].map((mode) => (
        <button
          key={mode.id}
          type="button"
          onClick={() =>
            updateDraft('validationMode', mode.id as ExternalApiDraft['validationMode'])
          }
          className={`rounded-md px-3 py-1 text-xs font-medium ${
            draft.validationMode === mode.id
              ? 'bg-surface-subtle text-content-strong'
              : 'text-content-muted hover:text-content-strong'
          }`}
        >
          {mode.label}
        </button>
      ))}
    </>
  );
}

function ResponseSchemaCard({
  hasSchema,
  schemaPreview,
  onSchemaOpen,
}: {
  hasSchema: boolean;
  schemaPreview: string;
  onSchemaOpen: () => void;
}) {
  const { t } = useTranslation('external-apis');
  return (
    <>
      {' '}
      {hasSchema ? (
        <div className="fe-editor group relative col-span-12 flex min-h-[400px] flex-col overflow-hidden lg:col-span-4 lg:min-h-0 lg:h-full">
          <div className="fe-traffic-header absolute top-0 z-10 w-full">
            <span className="fe-traffic-title flex items-center gap-1.5">
              <FileJson className="h-3 w-3" />
              {t('schemaCard.configured')}
            </span>
            <button
              type="button"
              onClick={onSchemaOpen}
              aria-label={t('actions.editSchema')}
              title={t('actions.editSchema')}
              className="bg-accent-soft text-accent-soft-foreground hover:bg-accent-soft/80 rounded border border-accent-soft p-1.5 transition-colors"
            >
              <FileJson className="h-3.5 w-3.5" />
            </button>
          </div>
          <pre className="text-content-muted min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap p-4 pt-12 font-mono text-[10px]">
            {schemaPreview}
          </pre>
        </div>
      ) : (
        <div className="fe-empty-surface col-span-12 flex min-h-[400px] flex-col items-center justify-center p-4 text-center lg:col-span-4 lg:min-h-0 lg:h-full">
          <FileJson className="text-content-subtle mb-3 h-10 w-10" />
          <h4 className="text-content-body mb-1 text-sm font-medium">
            {t('schemaModal.emptySchemaTitle')}
          </h4>
          <p className="text-content-subtle mb-4 px-2 text-[11px]">
            {t('schemaModal.emptySchemaDescription')}
          </p>
          <button
            type="button"
            onClick={onSchemaOpen}
            className="rounded-lg border border-border bg-surface-panel px-4 py-2 text-xs font-medium text-content-body transition-colors hover:bg-surface-subtle"
          >
            {t('actions.configureSchema')}
          </button>
        </div>
      )}
    </>
  );
}

function ResponseValidationFields({
  draft,
  updateDraft,
  responseValidation,
  responseHeaderKeys,
  hasSchema,
  schemaPreview,
  onSchemaOpen,
}: DraftViewProps & {
  responseValidation: ExternalApiResponseValidation;
  responseHeaderKeys: string[];
  hasSchema: boolean;
  schemaPreview: string;
  onSchemaOpen: () => void;
}) {
  const { t } = useTranslation('external-apis');
  return (
    <>
      {' '}
      {draft.validationMode === 'responseBody' || draft.validationMode === 'both' ? (
        <div className="fe-panel-subtle flex min-h-0 flex-1 flex-col p-4">
          <div className="mb-4 flex items-center justify-between">
            <label className="text-content-body block text-sm font-medium">
              {t('sections.responseLogic')}
            </label>
            <div className="flex gap-2">
              <ValidationModeButtons draft={draft} updateDraft={updateDraft} />
            </div>
          </div>

          <div className="grid h-full min-h-[400px] flex-1 grid-cols-12 gap-6 lg:items-stretch">
            <ResponseSchemaCard
              hasSchema={hasSchema}
              schemaPreview={schemaPreview}
              onSchemaOpen={onSchemaOpen}
            />
            <div className="col-span-12 lg:col-span-8">
              <div className="fe-editor flex min-h-[400px] flex-col overflow-hidden lg:min-h-0 lg:h-full">
                <div className="fe-traffic-header">
                  <label className="fe-traffic-title flex items-center gap-1.5">
                    <Code className="text-accent-soft-foreground h-3.5 w-3.5" />
                    {t('fields.expression')}
                  </label>
                </div>
                <div className="min-h-0 flex-1 p-3">
                  <ResponseExpressionEditor
                    value={draft.expression}
                    onChange={(value) => updateDraft('expression', value)}
                    sampleResponseText={draft.responseSchema}
                    schema={responseValidation.body.schema}
                    variables={draft.variables}
                    responseHeaderKeys={responseHeaderKeys}
                    className="min-h-0"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="fe-panel-subtle p-4">
          <div className="flex gap-2">
            <ValidationModeButtons draft={draft} updateDraft={updateDraft} />
          </div>
        </div>
      )}
    </>
  );
}

function ExternalApiActiveSwitch({
  active,
  onChange,
}: {
  active: boolean;
  onChange: (value: boolean) => void;
}) {
  const { t } = useTranslation('external-apis');
  return (
    <div className="flex items-center gap-4">
      <TooltipProvider delayDuration={120}>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">
              <Switch
                id="external-api-active"
                aria-label={active ? t('fields.active') : t('fields.inactive')}
                checked={active}
                onCheckedChange={onChange}
              />
            </span>
          </TooltipTrigger>
          <TooltipContent>{active ? t('fields.active') : t('fields.inactive')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  );
}
