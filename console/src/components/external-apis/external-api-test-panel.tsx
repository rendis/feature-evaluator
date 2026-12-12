import { ListChecks, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  formatExternalApiPreview,
  getExternalApiTestResponseBody,
} from './external-api-test-utils';

import type {
  ExternalApiInputDescriptor,
  RenderedDraftRequest,
} from './external-api-builder-utils';
import type {
  ExternalApiHTTPValidationMode,
  ExternalApiTestDetails,
  ExternalApiTestEvaluations,
  ExternalApiTestResponse,
} from '@/api/types';
import type { Dispatch, ReactNode, SetStateAction } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

interface ExternalApiTestPanelProps {
  inputs: ExternalApiInputDescriptor[];
  paramInputValues: Record<string, string>;
  onParamInputValuesChange: Dispatch<SetStateAction<Record<string, string>>>;
  testResult: ExternalApiTestResponse | null;
  isTesting: boolean;
  onRunTest: () => void;
  onUseResponseAsSchema?: () => void;
  className?: string;
  title?: string;
  description?: string;
  previewRequest?: RenderedDraftRequest;
}

export function ExternalApiTestPanel({
  inputs,
  paramInputValues,
  onParamInputValuesChange,
  testResult,
  isTesting,
  onRunTest,
  onUseResponseAsSchema,
  className,
  title,
  description,
  previewRequest,
}: ExternalApiTestPanelProps) {
  const { t } = useTranslation('external-apis');
  const [evaluationModalOpen, setEvaluationModalOpen] = useState(false);
  const requestPreview = getRequestPreview(testResult?.details, previewRequest);
  const responseBody = getExternalApiTestResponseBody(testResult);
  const responseText = getResponseText(testResult?.details, responseBody);
  const responseHeaders = testResult?.details?.responseHeaders ?? {};
  const evaluations = testResult?.details?.evaluations;
  const httpStatus = testResult?.httpStatus;
  const hasPreviewRequest = requestHasContent(requestPreview);

  return (
    <div className={cn('grid min-h-0 flex-1 gap-6 xl:grid-cols-[340px_1fr]', className)}>
      <TestInputs
        inputs={inputs}
        title={title}
        description={description}
        paramInputValues={paramInputValues}
        onParamInputValuesChange={onParamInputValuesChange}
        onRunTest={onRunTest}
        isTesting={isTesting}
      />
      <div className="flex min-h-0 flex-1 flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">{t('sections.trafficInspection')}</h3>
            <p className="text-muted-foreground text-sm">{t('hints.testInspection')}</p>
          </div>

          {responseBody !== undefined && onUseResponseAsSchema ? (
            <Button type="button" variant="outline" size="sm" onClick={onUseResponseAsSchema}>
              {t('actions.useResponseAsSchema')}
            </Button>
          ) : null}
        </div>

        {(isTesting || testResult) && (
          <EvaluationStatus
            evaluations={evaluations}
            isTesting={isTesting}
            testPassed={testResult?.ok}
            httpStatus={httpStatus}
            onOpen={() => setEvaluationModalOpen(true)}
          />
        )}
        <TestTraffic
          requestPreview={requestPreview}
          hasTraffic={Boolean(testResult) || hasPreviewRequest}
          responseText={responseText}
          responseHeaders={responseHeaders}
          httpStatus={httpStatus}
        />

        <EvaluationDebugDialog
          open={evaluationModalOpen}
          onOpenChange={setEvaluationModalOpen}
          evaluations={evaluations}
        />
      </div>
    </div>
  );
}

interface TrafficBlockProps {
  testId?: string;
  title: string;
  header?: string;
  headers: Record<string, string>;
  body: unknown;
  emptyText: string;
}

function TrafficBlock({ testId, title, header, headers, body, emptyText }: TrafficBlockProps) {
  const hasHeaders = Object.keys(headers).length > 0;
  const bodyText = formatPreview(body);

  return (
    <div data-testid={testId} className="flex h-full min-h-[420px] flex-col bg-background">
      <div className="shrink-0 border-b px-4 py-2">
        <p className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">
          {title}
        </p>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
        {header ? <p className="font-mono text-xs font-medium">{header}</p> : null}
        {hasHeaders ? (
          <div className="space-y-1 rounded-md border bg-muted/20 p-3 font-mono text-xs">
            {Object.entries(headers).map(([key, value]) => (
              <div key={key}>
                <span className="text-muted-foreground">{key}:</span> {value}
              </div>
            ))}
          </div>
        ) : null}
        <pre className="flex-1 overflow-auto rounded-md border bg-muted/20 p-3 text-xs whitespace-pre-wrap break-words">
          {bodyText || emptyText}
        </pre>
      </div>
    </div>
  );
}

interface RequestPreview {
  method?: string;
  url?: string;
  headers: Record<string, string>;
  body: unknown;
}

function requestHasContent(preview: RequestPreview) {
  return Boolean(
    preview.method || preview.url || Object.keys(preview.headers).length || preview.body != null,
  );
}

function getRequestPreview(
  details: ExternalApiTestDetails | undefined,
  previewRequest?: RenderedDraftRequest,
): RequestPreview {
  const request = details?.request;
  if (!request && previewRequest) {
    return {
      method: previewRequest.method,
      url: previewRequest.url,
      headers: previewRequest.headers,
      body: previewRequest.body,
    };
  }

  return {
    method: request?.method,
    url: request?.url,
    headers: request?.headers ?? {},
    body: request?.body,
  };
}

function getResponseText(
  details: ExternalApiTestDetails | undefined,
  responseBody: unknown,
): string | undefined {
  const responseText = details?.responseText;
  if (responseText != null) {
    return responseText;
  }
  return responseBody === undefined ? undefined : formatPreview(responseBody);
}

interface EvaluationDebugDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  evaluations?: ExternalApiTestEvaluations;
}

function EvaluationDebugDialog({ open, onOpenChange, evaluations }: EvaluationDebugDialogProps) {
  const { t } = useTranslation('external-apis');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="external-api-evaluation-modal"
        className="max-h-[85vh] max-w-2xl overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>{t('evaluationDebug.title')}</DialogTitle>
          <DialogDescription>{t('evaluationDebug.description')}</DialogDescription>
        </DialogHeader>

        {evaluations ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-border bg-muted/20 p-4">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <Badge variant={evaluations.final.passed ? 'success-soft' : 'danger-soft'}>
                  {evaluations.final.passed ? t('badges.passed') : t('badges.failed')}
                </Badge>
                <Badge variant="neutral-soft">{t(`responseModes.${evaluations.final.mode}`)}</Badge>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <EvaluationRow label={t('evaluationDebug.fields.finalResult')}>
                  <EvaluationResultBadge passed={evaluations.final.passed} />
                </EvaluationRow>
                <EvaluationRow label={t('evaluationDebug.fields.mode')}>
                  <span>{t(`responseModes.${evaluations.final.mode}`)}</span>
                </EvaluationRow>
              </div>
            </div>

            <HttpEvaluation evaluation={evaluations.http} />
            <ExpressionEvaluation evaluation={evaluations.expression} />
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">{t('evaluationDebug.pendingTooltip')}</p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function EvaluationRow({
  label,
  children,
  stacked = false,
}: {
  label: string;
  children: ReactNode;
  stacked?: boolean;
}) {
  return (
    <div className={cn('gap-2', stacked ? 'grid' : 'grid grid-cols-[140px_1fr] items-start')}>
      <span className="text-muted-foreground text-xs font-semibold uppercase tracking-wide">
        {label}
      </span>
      <div className="text-sm">{children}</div>
    </div>
  );
}

function EvaluationResultBadge({ passed }: { passed: boolean }) {
  const { t } = useTranslation('external-apis');

  return (
    <Badge variant={passed ? 'success-soft' : 'danger-soft'}>
      {passed ? t('evaluationDebug.values.true') : t('evaluationDebug.values.false')}
    </Badge>
  );
}

function getHTTPModeLabel(mode: ExternalApiHTTPValidationMode, t: (key: string) => string): string {
  return mode === 'any_2xx' ? t('httpModes.2xx') : t('httpModes.custom');
}

function formatPreview(value: unknown): string {
  return formatExternalApiPreview(value);
}

function HttpEvaluation({ evaluation }: { evaluation: ExternalApiTestEvaluations['http'] }) {
  const { t } = useTranslation('external-apis');

  return (
    <div className="rounded-lg border border-border bg-background p-4">
      <h4 className="text-sm font-semibold">{t('evaluationDebug.httpTitle')}</h4>
      <div className="mt-3 space-y-3">
        <EvaluationRow label={t('evaluationDebug.fields.applied')}>
          <span>
            {evaluation.applied
              ? t('evaluationDebug.values.yes')
              : t('evaluationDebug.notApplicable')}
          </span>
        </EvaluationRow>

        {evaluation.applied ? (
          <>
            <EvaluationRow label={t('evaluationDebug.fields.mode')}>
              <span>{getHTTPModeLabel(evaluation.mode, t)}</span>
            </EvaluationRow>
            {evaluation.mode === 'status_codes' ? (
              <EvaluationRow label={t('evaluationDebug.fields.expectedCodes')}>
                <span>{evaluation.expectedCodes.join(', ')}</span>
              </EvaluationRow>
            ) : null}
            <EvaluationRow label={t('evaluationDebug.fields.actualStatus')}>
              <span>{evaluation.actualStatus}</span>
            </EvaluationRow>
            <EvaluationRow label={t('evaluationDebug.fields.passed')}>
              <EvaluationResultBadge passed={evaluation.passed} />
            </EvaluationRow>
          </>
        ) : null}
      </div>
    </div>
  );
}

function ExpressionEvaluation({
  evaluation,
}: {
  evaluation: ExternalApiTestEvaluations['expression'];
}) {
  const { t } = useTranslation('external-apis');

  return (
    <div className="rounded-lg border border-border bg-background p-4">
      <h4 className="text-sm font-semibold">{t('evaluationDebug.expressionTitle')}</h4>
      <div className="mt-3 space-y-3">
        <EvaluationRow label={t('evaluationDebug.fields.applied')}>
          <span>
            {evaluation.applied
              ? t('evaluationDebug.values.yes')
              : t('evaluationDebug.notApplicable')}
          </span>
        </EvaluationRow>

        {evaluation.applied ? (
          <>
            <EvaluationRow label={t('evaluationDebug.fields.expression')} stacked>
              <pre className="overflow-auto rounded-md border bg-muted/20 p-3 font-mono text-xs whitespace-pre-wrap break-words">
                {evaluation.expression}
              </pre>
            </EvaluationRow>
            <EvaluationRow label={t('evaluationDebug.fields.resolution')} stacked>
              <pre className="overflow-auto rounded-md border bg-muted/20 p-3 font-mono text-xs whitespace-pre-wrap break-words">
                {evaluation.resolvedExpression ?? evaluation.expression}
              </pre>
            </EvaluationRow>
            <EvaluationRow label={t('evaluationDebug.fields.passed')}>
              <EvaluationResultBadge passed={evaluation.passed} />
            </EvaluationRow>
            {evaluation.error ? (
              <EvaluationRow label={t('evaluationDebug.fields.error')} stacked>
                <div className="rounded-md border border-danger-soft bg-danger-soft/40 p-3 text-sm text-danger-soft-foreground">
                  {evaluation.error}
                </div>
              </EvaluationRow>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

function TestInputs({
  inputs,
  title,
  description,
  paramInputValues,
  onParamInputValuesChange,
  onRunTest,
  isTesting,
}: Pick<
  ExternalApiTestPanelProps,
  | 'inputs'
  | 'title'
  | 'description'
  | 'paramInputValues'
  | 'onParamInputValuesChange'
  | 'onRunTest'
  | 'isTesting'
>) {
  const { t } = useTranslation('external-apis');

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <div className="shrink-0">
        <h3 className="text-sm font-semibold">{title ?? t('sections.testInputs')}</h3>
        <p className="text-muted-foreground text-sm">{description ?? t('hints.testInputs')}</p>
      </div>

      {inputs.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('empty.params')}</p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1">
          <div className="space-y-3">
            {inputs.map((param) => (
              <TestInput
                key={param.name}
                param={param}
                value={paramInputValues[param.name] ?? ''}
                onChange={(value) =>
                  onParamInputValuesChange((current) => ({ ...current, [param.name]: value }))
                }
              />
            ))}
          </div>
        </div>
      )}

      <Button
        type="button"
        className="mt-auto w-full shrink-0"
        onClick={onRunTest}
        disabled={isTesting}
      >
        <Play className="mr-2 h-4 w-4" />
        {isTesting ? t('actions.testing') : t('actions.test')}
      </Button>
    </div>
  );
}

function TestInput({
  param,
  value,
  onChange,
}: {
  param: ExternalApiInputDescriptor;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation('external-apis');

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Label htmlFor={`external-api-test-input-${param.name}`}>{param.name}</Label>
        <Badge variant={param.required ? 'destructive' : 'secondary'}>
          {param.required ? t('badges.required') : t('badges.optional')}
        </Badge>
      </div>
      {param.type === 'bool' ? (
        <select
          id={`external-api-test-input-${param.name}`}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-10 w-full rounded-md border bg-background px-3 pr-10 text-sm"
        >
          <option value="">-</option>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      ) : (
        <Input
          id={`external-api-test-input-${param.name}`}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={
            param.type === 'any' ? t('placeholders.requestBody') : t('placeholders.paramValue')
          }
        />
      )}
    </div>
  );
}

function EvaluationStatus({
  evaluations,
  isTesting,
  testPassed,
  httpStatus,
  onOpen,
}: {
  evaluations?: ExternalApiTestEvaluations;
  isTesting: boolean;
  testPassed?: boolean;
  httpStatus?: number;
  onOpen: () => void;
}) {
  const { t } = useTranslation('external-apis');
  const debugDisabled = !evaluations;
  const highlightEvaluations = useEvaluationPulse(evaluations);
  const debugTooltip = t(
    debugDisabled ? 'evaluationDebug.pendingTooltip' : 'evaluationDebug.openTooltip',
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <TooltipProvider delayDuration={120}>
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              tabIndex={debugDisabled ? 0 : undefined}
              className="relative inline-flex h-7 w-7 items-center justify-center"
            >
              {highlightEvaluations ? (
                <>
                  <span
                    aria-hidden
                    className="absolute -inset-1 rounded-full bg-primary/20 animate-ping"
                  />
                  <span
                    aria-hidden
                    className="absolute -inset-1 rounded-full border border-primary/40 animate-pulse"
                  />
                </>
              ) : null}
              <button
                type="button"
                data-testid="external-api-evaluation-debug-button"
                aria-label={t('evaluationDebug.buttonLabel')}
                onClick={() => {
                  if (!debugDisabled) {
                    onOpen();
                  }
                }}
                disabled={debugDisabled}
                className={cn(
                  'relative z-10 inline-flex h-7 w-7 items-center justify-center rounded-full border border-border bg-background text-content-muted transition-colors hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-70',
                  highlightEvaluations &&
                    'animate-pulse border-primary/60 bg-primary/10 text-primary shadow-md shadow-primary/30',
                )}
              >
                <ListChecks className="h-4 w-4" />
              </button>
            </span>
          </TooltipTrigger>
          <TooltipContent>{debugTooltip}</TooltipContent>
        </Tooltip>
      </TooltipProvider>

      <Badge variant={isTesting ? 'neutral-soft' : testPassed ? 'success-soft' : 'danger-soft'}>
        {isTesting ? t('actions.testing') : testPassed ? t('badges.passed') : t('badges.failed')}
      </Badge>
      {typeof httpStatus === 'number' ? (
        <Badge variant="neutral-soft">HTTP {httpStatus}</Badge>
      ) : null}
    </div>
  );
}

function useEvaluationPulse(evaluations?: ExternalApiTestEvaluations) {
  const [previous, setPrevious] = useState(evaluations);
  const [pulse, setPulse] = useState(false);
  if (previous !== evaluations) {
    setPrevious(evaluations);
    setPulse(Boolean(evaluations));
  }
  useEffect(() => {
    if (!pulse) return;
    const timer = window.setTimeout(() => setPulse(false), 3000);
    return () => window.clearTimeout(timer);
  }, [evaluations, pulse]);
  return pulse;
}

function TestTraffic({
  requestPreview,
  hasTraffic,
  responseText,
  responseHeaders,
  httpStatus,
}: {
  requestPreview: RequestPreview;
  hasTraffic: boolean;
  responseText?: string;
  responseHeaders: Record<string, string>;
  httpStatus?: number;
}) {
  const { t } = useTranslation('external-apis');
  if (!hasTraffic) {
    return (
      <div className="text-muted-foreground flex min-h-[420px] flex-1 items-center justify-center rounded-md border bg-muted/10 text-sm italic">
        {t('empty.testPending')}
      </div>
    );
  }
  const requestLine =
    requestPreview.method && requestPreview.url
      ? `${requestPreview.method} ${requestPreview.url}`
      : undefined;
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden rounded-md border bg-muted/10">
      <div
        data-testid="external-api-traffic-grid"
        className="grid h-full flex-1 gap-px bg-border xl:grid-cols-2"
      >
        <TrafficBlock
          testId="external-api-request-block"
          title={t('sections.requestSent')}
          header={requestLine}
          headers={requestPreview.headers}
          body={requestPreview.body}
          emptyText={t('empty.requestPreview')}
        />
        <TrafficBlock
          testId="external-api-response-block"
          title={t('sections.responseReceived')}
          header={
            typeof httpStatus === 'number' ? `${t('fields.httpStatus')} ${httpStatus}` : undefined
          }
          headers={responseHeaders}
          body={responseText}
          emptyText={t('empty.responsePreview')}
        />
      </div>
    </div>
  );
}
