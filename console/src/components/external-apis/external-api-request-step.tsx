import { AlertCircle, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { BodyVisualEditor } from './body-visual-editor';
import { buildRequestConfigFromDraft, createDraftHeader } from './external-api-builder-utils';
import { FormatJsonButton } from './format-json-button';
import {
  HighlightedTemplateInput,
  HighlightedTemplateTextarea,
  HighlightedText,
} from './highlighted-template-field';

import type { BodyRootType, ExternalApiDraft, UpdateDraft } from './external-api-builder-utils';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

interface DraftViewProps {
  draft: ExternalApiDraft;
  updateDraft: UpdateDraft;
}

function RequestHeaders({ draft, updateDraft }: DraftViewProps) {
  const { t } = useTranslation('external-apis');
  return (
    <section className="shrink-0">
      <div className="mb-4 flex items-center justify-between border-b border-border pb-2">
        <h3 className="text-content-body text-base font-medium">{t('sections.headers')}</h3>
        <button
          type="button"
          onClick={() => updateDraft('headers', [...draft.headers, createDraftHeader()])}
          className="text-accent-soft-foreground hover:text-primary-foreground flex items-center gap-1 text-xs transition-colors"
        >
          <Plus className="h-4 w-4" />
          {t('actions.addHeader')}
        </button>
      </div>

      {draft.headers.length === 0 ? (
        <p className="text-content-subtle text-sm italic">{t('empty.headers')}</p>
      ) : (
        <div className="space-y-3">
          {draft.headers.map((header, index) => (
            <div key={header.id} className="flex items-start gap-3">
              <HighlightedTemplateInput
                label={t('placeholders.headerKey')}
                value={header.key}
                onChange={(value) =>
                  updateDraft(
                    'headers',
                    draft.headers.map((candidate) =>
                      candidate.id === header.id ? { ...candidate, key: value } : candidate,
                    ),
                  )
                }
                placeholder={t('placeholders.headerKey')}
                className="h-10 w-1/3 rounded-lg border border-border bg-background focus-within:border-ring"
              />
              <HighlightedTemplateInput
                label={t('placeholders.headerValue')}
                value={header.value}
                onChange={(value) =>
                  updateDraft(
                    'headers',
                    draft.headers.map((candidate) =>
                      candidate.id === header.id ? { ...candidate, value } : candidate,
                    ),
                  )
                }
                placeholder={t('placeholders.headerValue')}
                className="h-10 flex-1 rounded-lg border border-border bg-background focus-within:border-ring"
              />
              <button
                type="button"
                aria-label={t('a11y.removeHeader', { name: header.key.trim() || index + 1 })}
                onClick={() =>
                  updateDraft(
                    'headers',
                    draft.headers.filter((candidate) => candidate.id !== header.id),
                  )
                }
                className="text-danger-soft-foreground hover:text-danger-soft-foreground/80 h-10 px-2 transition-colors"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

type BodyEditorProps = DraftViewProps & {
  bodyJsonError: string | null;
  setBodyJsonError: (value: string | null) => void;
  handleBodyModeSwitch: (mode: ExternalApiDraft['bodyMode']) => void;
  handleFormatJson: (field: 'bodyRaw') => void;
};

export function RequestStep({
  draft,
  updateDraft,
  bodyJsonError,
  setBodyJsonError,
  handleBodyModeSwitch,
  handleFormatJson,
  hasSecrets,
  secretKeys,
  hasRequestBody,
}: BodyEditorProps & { hasSecrets: boolean; secretKeys: string[]; hasRequestBody: boolean }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto pr-1">
        <RequestHeaders draft={draft} updateDraft={updateDraft} />
        {hasRequestBody ? (
          <RequestBody
            draft={draft}
            updateDraft={updateDraft}
            bodyJsonError={bodyJsonError}
            setBodyJsonError={setBodyJsonError}
            handleBodyModeSwitch={handleBodyModeSwitch}
            handleFormatJson={handleFormatJson}
            secrets={
              <div className="min-h-0 xl:col-span-1">
                <SecretsPanel
                  draft={draft}
                  updateDraft={updateDraft}
                  hasSecrets={hasSecrets}
                  secretKeys={secretKeys}
                  fullHeight
                />
              </div>
            }
          />
        ) : (
          <section>
            <SecretsPanel
              draft={draft}
              updateDraft={updateDraft}
              hasSecrets={hasSecrets}
              secretKeys={secretKeys}
            />
          </section>
        )}
      </div>
    </div>
  );
}

function RequestBody({
  draft,
  updateDraft,
  bodyJsonError,
  setBodyJsonError,
  handleBodyModeSwitch,
  handleFormatJson,
  secrets,
}: BodyEditorProps & { secrets: ReactNode }) {
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <BodyModeHeader
        draft={draft}
        bodyJsonError={bodyJsonError}
        handleBodyModeSwitch={handleBodyModeSwitch}
      />
      <BodyTools
        draft={draft}
        updateDraft={updateDraft}
        onFormat={() => handleFormatJson('bodyRaw')}
      />
      <div className="grid min-h-[400px] flex-1 gap-6 xl:grid-cols-4 xl:items-stretch">
        <BodyContent draft={draft} updateDraft={updateDraft} setBodyJsonError={setBodyJsonError} />
        {secrets}
      </div>
    </section>
  );
}

function BodyModeHeader({
  draft,
  bodyJsonError,
  handleBodyModeSwitch,
}: Pick<BodyEditorProps, 'draft' | 'bodyJsonError' | 'handleBodyModeSwitch'>) {
  const { t } = useTranslation('external-apis');
  return (
    <div className="mb-4 flex items-center justify-between border-b border-border pb-2">
      <h3 className="text-content-body text-base font-medium">{t('sections.body')}</h3>

      <div className="fe-tablist gap-4">
        {bodyJsonError ? (
          <span className="text-danger-soft-foreground flex items-center gap-1 text-xs">
            <AlertCircle className="h-3 w-3" />
            {bodyJsonError}
          </span>
        ) : null}

        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => handleBodyModeSwitch('visual')}
            className={`rounded-md px-3 py-1 text-xs font-medium ${
              draft.bodyMode === 'visual'
                ? 'bg-surface-subtle text-content-strong'
                : 'text-content-muted hover:text-content-strong'
            }`}
          >
            {t('bodyModes.visual')}
          </button>
          <button
            type="button"
            onClick={() => handleBodyModeSwitch('json')}
            className={`rounded-md px-3 py-1 text-xs font-medium ${
              draft.bodyMode === 'json'
                ? 'bg-surface-subtle text-content-strong'
                : 'text-content-muted hover:text-content-strong'
            }`}
          >
            {t('bodyModes.raw')}
          </button>
        </div>
      </div>
    </div>
  );
}

function BodyTools({ draft, updateDraft, onFormat }: DraftViewProps & { onFormat: () => void }) {
  const { t } = useTranslation('external-apis');
  return (
    <>
      {draft.bodyMode === 'json' ? (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-content-subtle text-xs">{t('hints.body')}</p>
          <FormatJsonButton onClick={onFormat} />
        </div>
      ) : (
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-content-muted text-xs font-medium uppercase">
              {t('sections.bodyStructure')}
            </span>
            <select
              aria-label={t('fields.bodyRootType')}
              value={draft.bodyRootType}
              onChange={(event) => updateDraft('bodyRootType', event.target.value as BodyRootType)}
              className="rounded border border-border bg-background px-2 py-1 pr-8 text-[10px] text-content-body focus:outline-none"
            >
              <option value="object">{t('bodyRootTypes.object')}</option>
              <option value="array">{t('bodyRootTypes.array')}</option>
            </select>
          </div>
          <button
            type="button"
            onClick={() =>
              updateDraft('bodyVisual', [
                ...draft.bodyVisual,
                {
                  id: `${Date.now()}`,
                  key: '',
                  type: 'string',
                  value: '',
                  children: [],
                },
              ])
            }
            className="text-accent-soft-foreground hover:text-primary-foreground flex items-center gap-1 text-xs transition-colors"
          >
            <Plus className="h-3 w-3" />
            {draft.bodyRootType === 'array'
              ? t('bodyActions.addRootItem')
              : t('bodyActions.addRootField')}
          </button>
        </div>
      )}
    </>
  );
}

function BodyContent({
  draft,
  updateDraft,
  setBodyJsonError,
}: Pick<BodyEditorProps, 'draft' | 'updateDraft' | 'setBodyJsonError'>) {
  const { t } = useTranslation('external-apis');
  return (
    <div className="min-h-0 xl:col-span-3">
      {draft.bodyMode === 'json' ? (
        <div className="h-full min-h-[400px]">
          <HighlightedTemplateTextarea
            label={t('sections.body')}
            value={draft.bodyRaw}
            onChange={(value) => {
              updateDraft('bodyRaw', value);
              setBodyJsonError(null);
            }}
            placeholder={t('placeholders.requestBody')}
            className="h-full min-h-[400px] w-full rounded-lg border border-border bg-background focus-within:border-ring"
          />
        </div>
      ) : (
        <div className="grid h-full min-h-[400px] grid-cols-12 gap-6">
          <div className="col-span-12 min-h-0 lg:col-span-8">
            <div className="h-full min-h-[400px] overflow-y-auto pr-2 pb-4 lg:min-h-0">
              {draft.bodyVisual.length === 0 ? (
                <p className="text-content-subtle mt-4 text-center text-sm italic">
                  {t('bodyActions.empty')}
                </p>
              ) : (
                <BodyVisualEditor
                  nodes={draft.bodyVisual}
                  rootType={draft.bodyRootType}
                  onChange={(nodes) => updateDraft('bodyVisual', nodes)}
                  variant="dark"
                  showHeader={false}
                  addFieldLabel={t('actions.addField')}
                  addItemLabel={t('actions.addItem')}
                />
              )}
            </div>
          </div>

          <div className="fe-editor col-span-12 flex min-h-[400px] flex-col p-4 lg:col-span-4 lg:min-h-0 lg:h-full">
            <span className="text-content-muted mb-2 text-xs font-medium uppercase">
              {t('sections.bodyPreview')}
            </span>
            <pre className="flex-1 overflow-auto font-mono text-xs">
              <HighlightedText
                text={JSON.stringify(
                  buildRequestConfigFromDraft(draft).bodyTemplate ?? {},
                  null,
                  2,
                )}
                defaultClass="text-success-soft-foreground"
              />
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

function SecretsPanel({
  draft,
  updateDraft,
  hasSecrets,
  secretKeys,
  fullHeight,
}: DraftViewProps & { hasSecrets: boolean; secretKeys: string[]; fullHeight?: boolean }) {
  const { t } = useTranslation('external-apis');
  return (
    <div
      className={cn(
        'fe-panel-subtle p-4',
        fullHeight && 'flex h-full min-h-[400px] flex-col xl:min-h-0',
      )}
    >
      <div className="mb-3 flex items-center justify-between gap-4">
        <div>
          <h3 className="text-content-body text-sm font-semibold">{t('sections.secrets')}</h3>
          <p className="text-content-subtle text-sm">{t('hints.secrets')}</p>
        </div>
        {hasSecrets ? (
          <label className="text-content-body flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.replaceSecret}
              onChange={(event) => updateDraft('replaceSecret', event.target.checked)}
            />
            {t('fields.replaceSecrets')}
          </label>
        ) : null}
      </div>

      {secretKeys.length === 0 ? (
        <div className={cn(fullHeight && 'flex flex-1 items-center justify-center')}>
          <p className="text-content-subtle text-center text-sm italic">{t('empty.secrets')}</p>
        </div>
      ) : (
        <div className={cn('space-y-3', fullHeight && 'flex-1 overflow-y-auto pr-1')}>
          {secretKeys.map((secretKey) => (
            <div key={secretKey} className="space-y-2">
              <label className="text-content-body block text-sm">{`{{secret.${secretKey}}}`}</label>
              <input
                type="password"
                aria-label={`{{secret.${secretKey}}}`}
                value={draft.secretPayload[secretKey] ?? ''}
                onChange={(event) =>
                  updateDraft('secretPayload', {
                    ...draft.secretPayload,
                    [secretKey]: event.target.value,
                  })
                }
                placeholder={hasSecrets ? '••••••••' : t('placeholders.secret')}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none"
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
