import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Code } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { createEditorView } from './response-expression-codemirror';
import {
  buildResponseExpressionCatalog,
  DEFAULT_EXTERNAL_API_EXPRESSION_PROFILE,
} from './response-expression-language';

import type { DraftVariableConfig } from './external-api-builder-utils';
import type { ExternalApiExpressionProfile } from '@/api/types';
import type { EditorView as EditorViewInstance } from '@codemirror/view';

import { externalApisApi } from '@/api/external-apis';
import { useExpressionValidation } from '@/hooks/use-expression-validation';
import { cn } from '@/lib/utils';
import { externalApiQueries } from '@/queries/external-api-queries';

interface ResponseExpressionEditorProps {
  value: string;
  onChange: (value: string) => void;
  sampleResponseText?: string;
  schema?: Record<string, unknown>;
  variables?: Record<string, DraftVariableConfig>;
  responseHeaderKeys?: string[];
  className?: string;
}

export function ResponseExpressionEditor({
  value,
  onChange,
  sampleResponseText,
  schema,
  variables,
  responseHeaderKeys,
  className,
}: ResponseExpressionEditorProps) {
  const { t } = useTranslation('external-apis');
  const { data: profileData } = useQuery({
    ...externalApiQueries.expressionProfile(),
    retry: false,
  });

  const profile: ExternalApiExpressionProfile =
    profileData ?? DEFAULT_EXTERNAL_API_EXPRESSION_PROFILE;
  const catalog = useMemo(
    () =>
      buildResponseExpressionCatalog({
        profile,
        sampleResponseText,
        schema,
        variables,
        responseHeaderKeys,
      }),
    [profile, responseHeaderKeys, sampleResponseText, schema, variables],
  );
  const { validationError, validate } = useExpressionValidation(
    value,
    externalApisApi.validateExpression,
    t('errors.invalidExpression'),
  );
  const { containerRef } = useExpressionView({
    value,
    onChange,
    catalog,
    validate,
    label: t('fields.expression'),
  });

  const hasDynamicResponseSchema =
    typeof sampleResponseText === 'string' && sampleResponseText.trim().length > 0;

  return (
    <div className={cn('flex h-full min-h-[160px] w-full flex-col gap-2', className)}>
      <div
        className={cn(
          'flex min-h-[160px] flex-1 overflow-hidden rounded-lg border bg-slate-950',
          validationError ? 'border-rose-500/40' : 'border-slate-800',
        )}
      >
        <div ref={containerRef} className="min-h-[160px] flex-1" />
      </div>

      {!hasDynamicResponseSchema ? (
        <p className="text-xs text-slate-500">{t('expressionEditor.noSchema')}</p>
      ) : null}

      {validationError ? (
        <p className="flex items-start gap-2 text-xs text-rose-400">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{validationError}</span>
        </p>
      ) : (
        <p className="flex items-start gap-2 text-xs text-slate-500">
          <Code className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {t('expressionEditor.shortcuts')}{' '}
            <kbd className="rounded border border-slate-700 px-1 py-0.5">Ctrl</kbd>+
            <kbd className="rounded border border-slate-700 px-1 py-0.5">Space</kbd>
          </span>
        </p>
      )}
    </div>
  );
}

function useExpressionView({
  value,
  onChange,
  catalog,
  validate,
  label,
}: Pick<ResponseExpressionEditorProps, 'value' | 'onChange'> & {
  label: string;
  catalog: ReturnType<typeof buildResponseExpressionCatalog>;
  validate: (value: string) => Promise<void>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorViewInstance | null>(null);
  const readValue = useEffectEvent(() => value);
  const readLabel = useEffectEvent(() => label);
  const readCatalog = useEffectEvent(() => catalog);
  const emitChange = useEffectEvent((next: string) => {
    if (next !== value) onChange(next);
  });
  const onBlur = useEffectEvent((expression: string) => void validate(expression));

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;
    let cancelled = false;
    void createEditorView({
      parent,
      label: readLabel(),
      doc: readValue(),
      onChange: (next) => emitChange(next),
      getCatalog: () => readCatalog(),
      onBlur: (expression) => onBlur(expression),
    }).then((view) => {
      if (cancelled) {
        view.destroy();
        return;
      }
      viewRef.current = view;
      syncEditorDoc(view, readValue());
    });

    return () => {
      cancelled = true;
      viewRef.current?.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (viewRef.current) syncEditorDoc(viewRef.current, value);
  }, [value]);

  return { containerRef };
}

function syncEditorDoc(view: EditorViewInstance, value: string) {
  const current = view.state.doc.toString();
  if (current !== value) {
    view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
  }
}
