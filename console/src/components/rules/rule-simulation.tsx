import { Code2, Database, Loader2, TestTube2, Waypoints } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isRecord } from './conditions-builder-types';

import type { SerializedConditionTree } from './conditions-builder-types';
import type {
  Feature,
  FeatureExpressionTestResponse,
  InputHeader,
  SourceBindings,
} from '@/api/types';
import type { TFunction } from 'i18next';

import { expressionApi } from '@/api/expression';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { getVisibleErrorMessage } from '@/lib/display-error';
import { parseJsonWithSafeIntegers } from '@/lib/json-numbers';
import { cn } from '@/lib/utils';
import { useWorkspaceMutation } from '@/mutations/workspace-mutation';

class ScenarioInputError extends Error {}

interface RuleSimulationProps {
  feature: Feature;
  value: SerializedConditionTree;
  disabled: boolean;
}

export function RuleSimulation({ feature, value, disabled }: RuleSimulationProps) {
  const { t } = useTranslation('rules');
  const [scenarioAuthenticated, setScenarioAuthenticated] = useState(false);
  const fields = feature.inputContract?.headers ?? [];
  const [scenarioHeaders, setScenarioHeaders] = useState<Record<string, string>>({});
  const [requestBodyText, setRequestBodyText] = useState(() =>
    JSON.stringify(feature.inputContract?.requestBodyExample ?? {}, null, 2),
  );

  const { testExpression, scenario, lastTestResult, scenarioError } = useRuleSimulation(
    feature.key,
    value,
    {
      authenticated: Boolean(feature.authProfileKey) && scenarioAuthenticated,
      headers: scenarioHeaders,
      requestBodyText,
    },
  );
  return (
    <div className="min-w-0 border-b pb-5 last:border-0">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <TestTube2 className="h-4 w-4 text-muted-foreground" />
            {t('canvas.simulation.title')}
          </div>
          <p className="max-w-2xl text-sm text-muted-foreground">{t('canvas.simulation.help')}</p>
        </div>
        <Button
          type="button"
          size="sm"
          onClick={() => testExpression.mutate(scenario)}
          disabled={disabled || testExpression.isPending}
        >
          {testExpression.isPending ? (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <TestTube2 className="mr-1.5 h-3.5 w-3.5" />
          )}
          {t('canvas.simulation.run')}
        </Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          {feature.authProfileKey ? (
            <SimulatedAuth
              checked={scenarioAuthenticated}
              disabled={testExpression.isPending}
              onChange={setScenarioAuthenticated}
            />
          ) : null}
          {fields.length > 0 && (
            <ScenarioHeadersCard
              fields={fields}
              headers={scenarioHeaders}
              onChange={setScenarioHeaders}
            />
          )}
          <RequestBodyCard requestBodyText={requestBodyText} onChange={setRequestBodyText} />
        </div>
        <div className="flex flex-col gap-4">
          {scenarioError ? (
            <div
              role="alert"
              className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
            >
              {scenarioError}
            </div>
          ) : null}
          <SimulationResultCard
            isPending={testExpression.isPending}
            result={lastTestResult}
            sourceBindings={value.sourceBindings}
          />
        </div>
      </div>
    </div>
  );
}

function SimulatedAuth({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation('rules');
  const authSwitchId = useId();
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border p-4">
      <div className="space-y-1">
        <Label htmlFor={authSwitchId}>{t('expression.simulateAuthenticated')}</Label>
        <p id={`${authSwitchId}-help`} className="text-sm text-muted-foreground">
          {t('expression.simulateAuthenticatedHelp')}
        </p>
      </div>
      <Switch
        id={authSwitchId}
        aria-describedby={`${authSwitchId}-help`}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </div>
  );
}

function useRuleSimulation(
  featureKey: string,
  value: SerializedConditionTree,
  {
    authenticated,
    headers,
    requestBodyText,
  }: { authenticated: boolean; headers: Record<string, string>; requestBodyText: string },
) {
  const { t } = useTranslation('rules');
  const { expression, sourceBindings, externalApiBindings } = value;
  const scenario = useMemo(
    () => ({
      expression,
      sourceBindings,
      externalApiBindings,
      authenticated,
      headers,
      requestBodyText,
    }),
    [expression, sourceBindings, externalApiBindings, authenticated, headers, requestBodyText],
  );
  const testExpression = useWorkspaceMutation({
    mutationFn: async (snapshot: typeof scenario) => {
      return expressionApi.featureTest(featureKey, {
        expression: snapshot.expression,
        sourceBindings: snapshot.sourceBindings,
        externalApiBindings: snapshot.externalApiBindings,
        scenario: {
          authenticated: snapshot.authenticated,
          headers: cleanScenarioHeaders(snapshot.headers),
          requestBody: parseScenarioRequestBody(snapshot.requestBodyText, t),
        },
      });
    },
  });

  // Only report the result for the exact draft that was tested.
  const currentTest = testExpression.variables === scenario;
  const lastTestResult = currentTest ? (testExpression.data ?? null) : null;
  const currentError = currentTest ? testExpression.error : null;
  const scenarioError =
    currentError instanceof ScenarioInputError
      ? currentError.message
      : currentError && getVisibleErrorMessage(currentError, t('expression.testError'));

  return { testExpression, scenario, lastTestResult, scenarioError };
}

function ScenarioHeadersCard({
  fields,
  headers,
  onChange,
}: {
  fields: InputHeader[];
  headers: Record<string, string>;
  onChange: React.Dispatch<React.SetStateAction<Record<string, string>>>;
}) {
  const { t } = useTranslation('rules');
  const id = useId();

  return (
    <div className="min-w-0 rounded-xl border bg-surface-subtle/40 p-3">
      <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
        <Database className="h-4 w-4 text-muted-foreground" />
        {t('canvas.simulation.headers')}
      </div>
      <div className="space-y-3">
        {fields.map((header) => (
          <div key={header.headerName} className="space-y-1">
            <Label
              htmlFor={`${id}-${header.headerName}`}
              className="text-sm font-medium text-foreground"
            >
              {header.label || header.headerName}
            </Label>
            <Input
              id={`${id}-${header.headerName}`}
              aria-required={header.required}
              value={headers[header.headerName] ?? ''}
              onChange={(event) =>
                onChange((current) => ({
                  ...current,
                  [header.headerName]: event.target.value,
                }))
              }
              placeholder={
                header.required
                  ? t('canvas.simulation.requiredHeader', { name: header.headerName })
                  : header.headerName
              }
              className="rounded-xl bg-background"
            />
            <p className="text-xs text-muted-foreground">
              {header.expressionKey} · {t(`canvas.types.${humanizeSchemaType(header.type)}`)}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

function RequestBodyCard({
  onChange,
  requestBodyText,
}: {
  onChange: (value: string) => void;
  requestBodyText: string;
}) {
  const { t } = useTranslation('rules');
  const id = useId();

  return (
    <div className="min-w-0 rounded-xl border bg-surface-subtle/40 p-3">
      <Label htmlFor={id} className="mb-3 flex items-center gap-2 text-sm font-semibold">
        <Code2 className="h-4 w-4 text-muted-foreground" />
        {t('canvas.simulation.body')}
      </Label>
      <textarea
        id={id}
        aria-describedby={`${id}-help`}
        value={requestBodyText}
        onChange={(event) => onChange(event.target.value)}
        rows={6}
        className="flex min-h-32 w-full rounded-lg border border-input bg-background px-4 py-3 font-mono text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <p id={`${id}-help`} className="mt-2 text-xs text-muted-foreground">
        {t('canvas.simulation.packsHelp')}{' '}
        <code>{'{"context":{"tenant":{"id":"tenant_123"}}}'}</code>
      </p>
    </div>
  );
}

function SimulationResultCard({
  isPending,
  result,
  sourceBindings,
}: {
  isPending: boolean;
  result?: FeatureExpressionTestResponse | null;
  sourceBindings: SourceBindings;
}) {
  const { t } = useTranslation('rules');
  return (
    <div className="flex min-h-0 flex-1 flex-col min-w-0 rounded-xl border bg-surface-subtle/40 p-3">
      <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
        <Waypoints className="h-4 w-4 text-muted-foreground" />
        {t('canvas.simulation.result')}
        {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
      </div>

      {result ? (
        <div
          className={cn(
            'space-y-4 transition-opacity duration-150',
            isPending && 'pointer-events-none opacity-40',
          )}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={result.matched ? 'success' : 'outline'}
              className="rounded-full px-3 py-1"
            >
              {t(result.matched ? 'expression.testMatched' : 'expression.testNotMatched')}
            </Badge>
          </div>

          <ResultBlock title={t('canvas.simulation.conditionResult')} value={result.result} />
          <ResultBlock title={t('canvas.simulation.derived')} value={result.derived ?? {}} />
          <ResolvedSourcesBlock
            resolvedSources={result.resolvedSources ?? []}
            sourceBindings={sourceBindings}
          />
          {result.error ? (
            <div className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              {result.error}
            </div>
          ) : null}
        </div>
      ) : isPending ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t('canvas.simulation.pending')}
        </div>
      ) : (
        <p className="flex-1 text-sm text-muted-foreground">{t('canvas.simulation.empty')}</p>
      )}
    </div>
  );
}

function ResolvedSourcesBlock({
  resolvedSources,
  sourceBindings,
}: {
  resolvedSources: NonNullable<FeatureExpressionTestResponse['resolvedSources']>;
  sourceBindings: SourceBindings;
}) {
  const { t } = useTranslation('rules');
  const visibleSources = resolvedSources.length > 0 ? resolvedSources : sourceBindings.segments;

  return (
    <div className="space-y-2">
      <div className="text-sm font-medium">{t('canvas.simulation.sources')}</div>
      {visibleSources.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('canvas.simulation.noSegments')}</p>
      ) : (
        <div className="space-y-2">
          {visibleSources.map((source) => {
            const isResolved = 'found' in source;
            const data = 'data' in source ? source.data : undefined;
            const found = 'found' in source ? (source as Record<string, unknown>).found : undefined;

            return (
              <div
                key={`${source.segmentKey}:${source.lookupPath}`}
                className="rounded-xl border border-border/60 bg-background px-4 py-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={isResolved && found ? 'success' : 'outline'}
                    className="rounded-full px-3 py-1"
                  >
                    {source.segmentKey}
                  </Badge>
                  <span className="text-sm text-muted-foreground">
                    {t('canvas.segment.lookup', { path: source.lookupPath })}
                  </span>
                  {isResolved ? (
                    <span className="text-sm text-muted-foreground">
                      {t(found ? 'canvas.segment.found' : 'canvas.segment.notFound')}
                    </span>
                  ) : null}
                </div>
                {isResolved && data ? (
                  <pre className="fe-editor mt-3 overflow-x-auto whitespace-pre-wrap break-words px-4 py-3 font-mono text-xs leading-6 text-content-body">
                    {JSON.stringify(data, null, 2)}
                  </pre>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ResultBlock({ title, value }: { title: string; value: unknown }) {
  return (
    <div className="space-y-2">
      <div className="text-sm font-medium">{title}</div>
      <pre className="fe-editor overflow-x-auto whitespace-pre-wrap break-words px-4 py-3 font-mono text-xs leading-6 text-content-body">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

function parseScenarioRequestBody(text: string, t: TFunction<'rules'>): Record<string, unknown> {
  if (!text.trim()) return {};

  let body: unknown;
  try {
    body = parseJsonWithSafeIntegers(text);
  } catch (error) {
    throw new ScenarioInputError(
      t(
        error instanceof RangeError
          ? 'canvas.simulation.unsafeNumber'
          : 'canvas.simulation.invalidJson',
      ),
    );
  }
  if (!isRecord(body)) {
    throw new ScenarioInputError(t('canvas.simulation.invalidBody'));
  }
  return body;
}

function cleanScenarioHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([, value]) => value.trim().length > 0));
}

function humanizeSchemaType(type: string): string {
  const normalized = type.toLowerCase();
  if (normalized.includes('bool')) {
    return 'boolean';
  }
  if (normalized.includes('int') || normalized.includes('number')) {
    return 'number';
  }
  return 'string';
}
