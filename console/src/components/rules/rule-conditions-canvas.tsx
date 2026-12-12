import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Database, GitBranch, Globe, Layers, Plus, Trash2 } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  emptyGroup,
  emptyExternalApiCondition,
  emptySegmentCondition,
  emptySegmentFieldOp,
  emptyStaticCondition,
  extractBuilderRoot,
  getOperatorOptions,
  isBuilderGroup,
  isGroupComplete,
  normalizeStaticCondition,
  serializeConditionTree,
  updateCondition,
  updateNode,
  withBuilderMetadata,
  withoutBuilderMetadata,
} from './conditions-builder-types';
import { externalApiInputs, hydrateExternalApiConditions } from './rule-conditions-hydration';
import { RuleExpressionMode } from './rule-expression-mode';
import { RuleSimulation } from './rule-simulation';

import type {
  BuilderCondition,
  BuilderConditionKind,
  BuilderConnector,
  BuilderExternalApiCondition,
  BuilderExternalApiParamMapping,
  BuilderFieldCategory,
  BuilderFieldType,
  BuilderGroup,
  BuilderInputRef,
  BuilderOperator,
  BuilderSegmentCondition,
  BuilderSegmentFieldOp,
  BuilderStaticCondition,
} from './conditions-builder-types';
import type {
  ExternalApi,
  ExternalApiBinding,
  Feature,
  FeatureExpressionSchema,
  SourceBindings,
} from '@/api/types';
import type { TFunction } from 'i18next';

import { flattenSchemaFields } from '@/components/segments/segment-data-utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { expressionQueries } from '@/queries/expression-queries';
import { externalApiQueries } from '@/queries/external-api-queries';
import { segmentQueries } from '@/queries/segment-queries';

interface RuleConditionsCanvasProps {
  feature: Feature;
  initialExpression: string;
  initialMetadata: Record<string, unknown>;
  initialSourceBindings: SourceBindings;
  initialExternalApiBindings?: ExternalApiBinding[];
  onChange: (value: RuleConditionsValue) => void;
}

export interface RuleConditionsValue {
  expression: string;
  metadata: Record<string, unknown>;
  sourceBindings: SourceBindings;
  externalApiBindings: ExternalApiBinding[];
}

interface CatalogFieldOption {
  category: BuilderFieldCategory;
  description?: string;
  detail: string;
  example?: unknown;
  label: string;
  path: string;
  type: BuilderFieldType;
}

interface SearchOption {
  description?: string;
  detail?: string;
  inputRef?: BuilderInputRef;
  fieldType?: BuilderFieldType;
  group?: string;
  keywords?: string;
  label: string;
  value: string;
}

interface SegmentOption {
  key: string;
  label: string;
  recordKeyPath?: string;
}

const PickerCatalog = createContext({
  inputs: false,
  externalApis: false,
  segments: false,
});

export function RuleConditionsCanvas(props: RuleConditionsCanvasProps) {
  const catalog = useRuleCatalog(props.feature);
  const {
    value,
    mode,
    saveAdvanced,
    hasManualChanges,
    canReturnToGuided,
    returnToGuided,
    builderRoot,
    setEditedRoot,
  } = useConditionEditor(props, catalog);
  return (
    <div className="space-y-5">
      <div className="min-w-0 border-b pb-5 last:border-0">
        <RuleExpressionMode
          value={value}
          guided={mode === 'guided'}
          hasVisualDraft={canReturnToGuided}
          hasManualChanges={hasManualChanges}
          onReturn={returnToGuided}
          onEdit={saveAdvanced}
        />
        {mode === 'guided' ? (
          <PickerCatalog value={catalog.ready}>
            <GuidedEditor catalog={catalog} builderRoot={builderRoot} onChange={setEditedRoot} />
          </PickerCatalog>
        ) : null}
      </div>
      <RuleSimulation
        feature={props.feature}
        value={value}
        disabled={!value.expression.trim() || (mode === 'guided' && !isGroupComplete(builderRoot))}
      />
    </div>
  );
}

function GuidedEditor({
  catalog,
  builderRoot,
  onChange,
}: {
  catalog: ReturnType<typeof useRuleCatalog>;
  builderRoot: BuilderGroup;
  onChange: (root: BuilderGroup) => void;
}) {
  const { t } = useTranslation('rules');
  const { inputFields, inputQuery, segments, externalApis } = catalog;
  return (
    <div className="mt-5 space-y-3">
      {inputQuery.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span role="alert">{t('canvas.picker.loadError')}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={inputQuery.isFetching}
            onClick={() => void inputQuery.refetch()}
          >
            {t('actions.retry', { ns: 'common' })}
          </Button>
        </div>
      ) : !inputQuery.data && inputQuery.isFetching ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t('canvas.picker.loading')}
        </p>
      ) : null}
      <ConditionGroupEditor
        depth={0}
        group={builderRoot}
        inputFields={inputFields}
        segments={segments}
        externalApis={externalApis}
        onAddCondition={(groupId, kind) =>
          onChange(addNodeToGroup(builderRoot, groupId, createCondition(kind)))
        }
        onAddGroup={(groupId) => onChange(addNodeToGroup(builderRoot, groupId, emptyGroup()))}
        onConditionChange={(previous, next) =>
          onChange(updateCondition(builderRoot, previous, next))
        }
        onConnectorChange={(groupId, connector) =>
          onChange(
            updateNode(builderRoot, groupId, (node) =>
              node.kind === 'group' ? { ...node, connector } : node,
            ),
          )
        }
        onRemove={(nodeId) => onChange(removeNode(builderRoot, nodeId))}
      />
    </div>
  );
}

function useRuleCatalog(feature: Feature) {
  const { t } = useTranslation('rules');
  const inputQuery = useQuery(expressionQueries.featureSchema(feature.key));
  const segmentQuery = useQuery(segmentQueries.catalog());
  const externalApiQuery = useQuery(externalApiQueries.list());
  const { data: featureSchemaData } = inputQuery;
  const { data: segmentListData } = segmentQuery;
  const { data: externalApiListData } = externalApiQuery;

  const inputFields = useMemo(
    () => (featureSchemaData ? toCatalogFieldOptions(featureSchemaData, t) : []),
    [featureSchemaData, t],
  );
  const segmentOptions = useMemo<SegmentOption[]>(
    () =>
      (segmentListData ?? []).map((segment) => ({
        key: segment.key,
        label: segment.name || segment.key,
        recordKeyPath: segment.recordKeyPath,
      })),
    [segmentListData],
  );
  const externalApis = useMemo<ExternalApi[]>(
    () => externalApiListData ?? [],
    [externalApiListData],
  );

  const ready = {
    inputs: catalogLoaded(inputQuery),
    segments: catalogLoaded(segmentQuery),
    externalApis: catalogLoaded(externalApiQuery),
  };
  return { inputQuery, inputFields, segments: segmentOptions, externalApis, ready };
}

function catalogLoaded(query: { data?: unknown; isError?: boolean; isFetching?: boolean }) {
  return query.data !== undefined && !query.isError && !query.isFetching;
}

function useConditionEditor(
  {
    initialExpression,
    initialMetadata,
    initialSourceBindings,
    initialExternalApiBindings = [],
    onChange,
  }: RuleConditionsCanvasProps,
  { inputFields, externalApis }: ReturnType<typeof useRuleCatalog>,
) {
  // Keep the server representation intact until the user edits a condition.
  // Rebuilding editor fields from the catalog must not mark a saved rule as changed.
  const [{ original, metadataSeed, seedRoot, hasGuidedSeed }] = useState(() => {
    const root = extractBuilderRoot(initialMetadata);
    const original: RuleConditionsValue = {
      expression: initialExpression,
      metadata: initialMetadata,
      sourceBindings: initialSourceBindings,
      externalApiBindings: initialExternalApiBindings,
    };
    return {
      original,
      metadataSeed: withoutBuilderMetadata(initialMetadata),
      seedRoot: root ?? emptyGroup(),
      hasGuidedSeed: root != null || !initialExpression.trim(),
    };
  });
  const [editedRoot, setEditedRoot] = useState<BuilderGroup>();
  const [mode, setMode] = useState<'guided' | 'advanced'>(hasGuidedSeed ? 'guided' : 'advanced');
  const [advanced, setAdvanced] = useState(original);
  const builderRoot = useMemo(
    () =>
      editedRoot ??
      hydrateExternalApiConditions(seedRoot, {
        externalApiBindings: original.externalApiBindings,
        externalApis,
        inputFields,
      }),
    [editedRoot, seedRoot, original.externalApiBindings, externalApis, inputFields],
  );
  const guided = useMemo<RuleConditionsValue>(() => {
    if (!editedRoot) return original;
    const serialized = serializeConditionTree(builderRoot);
    // Do not save only the valid subset of an unfinished AND/OR group.
    return {
      ...serialized,
      expression: isGroupComplete(builderRoot) ? serialized.expression : '',
      metadata: withBuilderMetadata(metadataSeed, builderRoot),
    };
  }, [builderRoot, editedRoot, metadataSeed, original]);
  const value = mode === 'advanced' ? advanced : guided;
  useEffect(() => {
    onChange(value);
  }, [value, onChange]);

  const canReturnToGuided = !!editedRoot || hasGuidedSeed;
  const matchesGuided = (next: RuleConditionsValue) =>
    next.expression === guided.expression &&
    next.sourceBindings === guided.sourceBindings &&
    next.externalApiBindings === guided.externalApiBindings;
  const hasManualChanges = !canReturnToGuided || !matchesGuided(advanced);
  const saveAdvanced = (next: RuleConditionsValue) => {
    setAdvanced(matchesGuided(next) ? guided : { ...next, metadata: metadataSeed });
    setMode('advanced');
  };

  return {
    value,
    mode,
    canReturnToGuided,
    hasManualChanges,
    returnToGuided: () => {
      if (!canReturnToGuided) setEditedRoot(emptyGroup());
      setMode('guided');
    },
    saveAdvanced,
    builderRoot,
    setEditedRoot,
  };
}

// ---------------------------------------------------------------------------
// Condition Group Editor
// ---------------------------------------------------------------------------

interface ConditionGroupEditorProps {
  depth: number;
  group: BuilderGroup;
  inputFields: CatalogFieldOption[];
  segments: SegmentOption[];
  externalApis: ExternalApi[];
  onAddCondition: (groupId: string, kind: BuilderConditionKind) => void;
  onAddGroup: (groupId: string) => void;
  onConditionChange: (previous: BuilderCondition, next: BuilderCondition) => void;
  onConnectorChange: (groupId: string, connector: BuilderConnector) => void;
  onRemove: (nodeId: string) => void;
}

function GroupHeader({
  group,
  isRoot,
  onConnectorChange,
  onRemove,
}: Pick<ConditionGroupEditorProps, 'group' | 'onConnectorChange' | 'onRemove'> & {
  isRoot: boolean;
}) {
  const { t } = useTranslation('rules');
  const connector = (
    <ConnectorPill
      connector={group.connector}
      onChange={(connector) => onConnectorChange(group.id, connector)}
    />
  );
  return !isRoot ? (
    <div className="flex items-center gap-3 mb-2">
      {connector}
      <div className="h-px bg-border/40 flex-1" />
      <Button
        type="button"
        variant="ghost"
        className="h-7 px-2 text-xs text-destructive hover:bg-destructive/10"
        onClick={() => onRemove(group.id)}
      >
        <Trash2 className="mr-1.5 h-3 w-3" />
        {t('canvas.groups.remove')}
      </Button>
    </div>
  ) : (
    <div className="mb-4 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <GitBranch className="h-4 w-4 text-primary" />
        {t('canvas.groups.title')}
      </div>
      {connector}
    </div>
  );
}

function ConditionGroupEditor({ depth, group, ...controls }: ConditionGroupEditorProps) {
  const {
    inputFields,
    segments,
    externalApis,
    onConditionChange,
    onConnectorChange,
    onRemove,
    onAddCondition,
    onAddGroup,
  } = controls;
  const { t } = useTranslation('rules');
  const isRoot = depth === 0;

  return (
    <div className={cn('relative min-w-0 space-y-2', depth > 0 && 'mt-2')}>
      <GroupHeader
        group={group}
        isRoot={isRoot}
        onConnectorChange={onConnectorChange}
        onRemove={onRemove}
      />
      <div
        className={cn(
          'min-w-0 space-y-2',
          depth > 0 && 'border-l-2 border-border-strong pl-1.5 sm:ml-1 sm:pl-3',
        )}
      >
        {group.items.map((item) =>
          isBuilderGroup(item) ? (
            <ConditionGroupEditor key={item.id} depth={depth + 1} group={item} {...controls} />
          ) : (
            <ConditionCardDispatcher
              key={item.id}
              condition={item}
              inputFields={inputFields}
              segments={segments}
              externalApis={externalApis}
              onChange={(next) => onConditionChange(item, next)}
              onRemove={() => onRemove(item.id)}
            />
          ),
        )}
      </div>

      {group.items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border/60 bg-muted/10 px-4 py-4 text-center">
          <span className="text-sm text-muted-foreground tracking-tight">
            {t('canvas.groups.empty')}
          </span>
        </div>
      ) : null}

      <div className={cn('flex flex-wrap items-center gap-1.5', !isRoot && 'pt-2')}>
        <ConditionTypePicker onSelect={(kind) => onAddCondition(group.id, kind)} />
        <Button
          type="button"
          variant="ghost"
          className="h-8 rounded-lg text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
          onClick={() => onAddGroup(group.id)}
        >
          <Plus className="mr-1.5 h-3.5 w-3.5" />
          {t('expression.addGroup')}
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Condition Type Picker (Add condition button with kind selection)
// ---------------------------------------------------------------------------

function ConditionTypePicker({ onSelect }: { onSelect: (kind: BuilderConditionKind) => void }) {
  const { t } = useTranslation('rules');
  const [open, setOpen] = useState(false);

  const options: {
    kind: BuilderConditionKind;
    label: string;
    description: string;
    icon: typeof Plus;
  }[] = [
    {
      kind: 'static',
      label: t('canvas.kinds.static.label'),
      description: t('canvas.kinds.static.description'),
      icon: Layers,
    },
    {
      kind: 'externalApi',
      label: t('canvas.kinds.externalApi.label'),
      description: t('canvas.kinds.externalApi.description'),
      icon: Globe,
    },
    {
      kind: 'segment',
      label: t('canvas.kinds.segment.label'),
      description: t('canvas.kinds.segment.description'),
      icon: Database,
    },
  ];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          className="h-8 rounded-lg text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
        >
          <Plus className="mr-1.5 h-3.5 w-3.5" />
          {t('expression.addCondition')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[280px] max-w-[calc(100vw-2rem)] p-1">
        <div className="space-y-0.5">
          {options.map((opt) => (
            <button
              key={opt.kind}
              type="button"
              className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-muted/50"
              onClick={() => {
                onSelect(opt.kind);
                setOpen(false);
              }}
            >
              <opt.icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <div className="text-sm font-medium">{opt.label}</div>
                <div className="text-xs text-muted-foreground">{opt.description}</div>
              </div>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Condition Card Dispatcher
// ---------------------------------------------------------------------------

function ConditionCardDispatcher({
  condition,
  inputFields,
  segments,
  externalApis,
  onChange,
  onRemove,
}: {
  condition: BuilderCondition;
  inputFields: CatalogFieldOption[];
  segments: SegmentOption[];
  externalApis: ExternalApi[];
  onChange: (value: BuilderCondition) => void;
  onRemove: () => void;
}) {
  switch (condition.conditionKind) {
    case 'static':
      return (
        <StaticConditionCard
          condition={condition}
          inputFields={inputFields}
          onChange={onChange}
          onRemove={onRemove}
        />
      );
    case 'externalApi':
      return (
        <ExternalApiConditionCard
          condition={condition}
          inputFields={inputFields}
          externalApis={externalApis}
          onChange={onChange}
          onRemove={onRemove}
        />
      );
    case 'segment':
      return (
        <SegmentConditionCard
          condition={condition}
          inputFields={inputFields}
          segments={segments}
          onChange={onChange}
          onRemove={onRemove}
        />
      );
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Static Condition Card
// ---------------------------------------------------------------------------

function StaticConditionCard({
  condition,
  inputFields,
  onChange,
  onRemove,
}: {
  condition: BuilderStaticCondition;
  inputFields: CatalogFieldOption[];
  onChange: (value: BuilderCondition) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('rules');
  const comparisonOptions = useMemo(
    () => buildInputFieldSearchOptions(inputFields, t),
    [inputFields, t],
  );
  const leftType = condition.left?.type ?? 'string';
  const operatorOptions = getOperatorOptions(leftType);
  const isListOp = condition.operator === 'in' || condition.operator === 'not in';

  return (
    <ConditionCardWrapper kind="static" onRemove={onRemove}>
      <SearchPicker
        className="min-w-0 w-full sm:w-60 sm:max-w-full"
        emptyLabel={t('canvas.picker.noFields')}
        options={comparisonOptions}
        placeholder={t('canvas.picker.requestField')}
        value={condition.left ? `input:${condition.left.path}` : undefined}
        retainedPath={condition.left?.path}
        catalog="inputs"
        onSelect={(option) => {
          if (!option.inputRef) return;
          onChange(normalizeStaticCondition({ ...condition, left: option.inputRef }));
        }}
      />
      <Select
        value={condition.operator}
        onValueChange={(value) =>
          onChange(normalizeStaticCondition({ ...condition, operator: value as BuilderOperator }))
        }
      >
        <SelectTrigger
          aria-label={t('expression.operator')}
          className="w-24 max-w-full rounded-lg bg-background h-9 border-border/60 shadow-sm font-mono text-xs"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {operatorOptions.map((op) => (
            <SelectItem key={op} value={op}>
              {op}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <LiteralValueEditor
        isListOperator={isListOp}
        type={leftType}
        value={condition.rightLiteral}
        onChange={(rightLiteral) =>
          onChange(normalizeStaticCondition({ ...condition, rightLiteral }))
        }
      />
    </ConditionCardWrapper>
  );
}

// ---------------------------------------------------------------------------
// External API Condition Card
// ---------------------------------------------------------------------------

function ExternalApiConditionCard({
  condition,
  inputFields,
  externalApis,
  onChange,
  onRemove,
}: {
  condition: BuilderExternalApiCondition;
  inputFields: CatalogFieldOption[];
  externalApis: ExternalApi[];
  onChange: (value: BuilderCondition) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('rules');
  const comparisonOptions = useMemo(
    () => buildInputFieldSearchOptions(inputFields, t),
    [inputFields, t],
  );
  const handleApiSelect = (option: SearchOption) => {
    const api = externalApis.find((a) => a.key === option.value);
    if (!api) return;
    const mappings: BuilderExternalApiParamMapping[] = externalApiInputs(api).map((p) => ({
      paramName: p.name,
      paramType: p.type,
      required: p.required,
      mode: 'input',
      inputRef: null,
      literalValue: '',
    }));
    onChange({
      ...condition,
      externalApiKey: api.key,
      externalApiName: api.name,
      paramMappings: mappings,
    });
  };

  return (
    <ConditionCardWrapper kind="externalApi" onRemove={onRemove}>
      <div className="flex min-w-0 w-full flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <ExternalApiPicker
            externalApis={externalApis}
            value={condition.externalApiKey}
            onSelect={handleApiSelect}
          />
          <div className="flex items-center gap-2 ml-auto">
            <span className="text-xs text-muted-foreground">{t('canvas.api.negate')}</span>
            <Switch
              aria-label={t('canvas.api.negate')}
              checked={condition.negate}
              onCheckedChange={(negate) => onChange({ ...condition, negate })}
            />
          </div>
        </div>

        <ExternalApiFailureMode condition={condition} onChange={onChange} />
        <ExternalApiCache condition={condition} onChange={onChange} />
        {condition.paramMappings.length > 0 ? (
          <ExternalApiParameters
            condition={condition}
            comparisonOptions={comparisonOptions}
            onChange={onChange}
          />
        ) : null}
      </div>
    </ConditionCardWrapper>
  );
}

function ExternalApiPicker({
  externalApis,
  value,
  onSelect,
}: {
  externalApis: ExternalApi[];
  value: string;
  onSelect: (option: SearchOption) => void;
}) {
  const { t } = useTranslation('rules');
  const apiOptions: SearchOption[] = useMemo(
    () =>
      externalApis
        .filter((api) => api.active)
        .map((api) => ({
          value: api.key,
          label: api.name || api.key,
          detail: api.key,
          keywords: `${api.name} ${api.key}`,
        })),
    [externalApis],
  );

  return (
    <SearchPicker
      className="min-w-0 w-full sm:w-60 sm:max-w-full"
      emptyLabel={t('canvas.picker.noApis')}
      options={apiOptions}
      placeholder={t('canvas.picker.selectApi')}
      value={value || undefined}
      retainedPath={value}
      catalog="externalApis"
      onSelect={onSelect}
    />
  );
}

interface ExternalApiSettingsProps {
  condition: BuilderExternalApiCondition;
  onChange: (value: BuilderExternalApiCondition) => void;
}

function ExternalApiFailureMode({ condition, onChange }: ExternalApiSettingsProps) {
  const { t } = useTranslation('rules');
  const id = `external-api-failure-${condition.id}`;
  const mode = condition.failMode ?? 'open';
  const result = (mode === 'open') !== condition.negate;
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <Label htmlFor={id}>{t('canvas.api.failureLabel')}</Label>
      <Select
        value={mode}
        onValueChange={(value) =>
          onChange({ ...condition, failMode: value === 'closed' ? 'closed' : 'open' })
        }
      >
        <SelectTrigger id={id} className="w-full sm:w-auto" aria-describedby={`${id}-result`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="closed">{t('canvas.api.failureFalse')}</SelectItem>
          <SelectItem value="open">{t('canvas.api.failureTrue')}</SelectItem>
        </SelectContent>
      </Select>
      <span id={`${id}-result`} className="text-xs text-muted-foreground" role="status">
        {t(result ? 'canvas.api.failureMatch' : 'canvas.api.failureMiss')}
      </span>
    </div>
  );
}

function ExternalApiCache({ condition, onChange }: ExternalApiSettingsProps) {
  const { t } = useTranslation('rules');
  return (
    <div className="rounded-xl border border-border/60 bg-muted/5 p-3">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <Switch
            checked={condition.cacheEnabled}
            aria-label={t('canvas.api.cache')}
            onCheckedChange={(checked) =>
              onChange({
                ...condition,
                cacheEnabled: checked,
                cacheTTL: checked ? condition.cacheTTL || 300 : 0,
              })
            }
          />
          <div>
            <p className="text-sm font-medium">{t('canvas.api.cache')}</p>
            <p className="text-muted-foreground text-xs">{t('canvas.api.cacheHelp')}</p>
          </div>
        </div>
        <div className="flex w-full items-center gap-2 md:max-w-64">
          <Label htmlFor={`external-api-cache-ttl-${condition.id}`} className="shrink-0 text-sm">
            {t('canvas.api.ttl')}
          </Label>
          <Input
            id={`external-api-cache-ttl-${condition.id}`}
            value={String(condition.cacheTTL)}
            disabled={!condition.cacheEnabled}
            onChange={(event) =>
              onChange({
                ...condition,
                cacheTTL: normalizePositiveInt(event.target.value, condition.cacheTTL || 300),
              })
            }
            placeholder="300"
          />
        </div>
      </div>
    </div>
  );
}

function ExternalApiParameters({
  condition,
  onChange,
  comparisonOptions,
}: ExternalApiSettingsProps & { comparisonOptions: SearchOption[] }) {
  const { t } = useTranslation('rules');
  const updateMapping = (index: number, partial: Partial<BuilderExternalApiParamMapping>) => {
    const next = [...condition.paramMappings];
    next[index] = { ...next[index], ...partial };
    onChange({ ...condition, paramMappings: next });
  };
  return (
    <div className="rounded-xl border border-border/60 bg-muted/5 p-3 space-y-2">
      <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
        {t('canvas.api.params')}
      </div>
      {condition.paramMappings.map((mapping, idx) => (
        <div key={mapping.paramName} className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 w-full sm:w-auto sm:min-w-[min(100%,120px)] text-sm font-medium">
            {mapping.paramName}
            <span className="ml-1 text-xs text-muted-foreground">
              ({mapping.paramType}
              {mapping.required ? `, ${t('canvas.required')}` : ''})
            </span>
          </span>
          <Select
            value={mapping.mode}
            onValueChange={(mode: string) =>
              updateMapping(idx, { mode: mode as 'input' | 'literal' })
            }
          >
            <SelectTrigger
              aria-label={t('canvas.api.paramSource', { name: mapping.paramName })}
              className="w-[100px] h-8 text-xs rounded-lg border-border/60"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="input">{t('canvas.picker.input')}</SelectItem>
              <SelectItem value="literal">{t('canvas.picker.literal')}</SelectItem>
            </SelectContent>
          </Select>
          {mapping.mode === 'input' ? (
            <SearchPicker
              className="min-w-0 w-full sm:w-auto sm:min-w-[min(100%,200px)] flex-1"
              emptyLabel={t('canvas.picker.noFields')}
              options={comparisonOptions}
              placeholder={t('canvas.picker.requestField')}
              value={mapping.inputRef ? `input:${mapping.inputRef.path}` : undefined}
              retainedPath={mapping.inputRef?.path}
              catalog="inputs"
              onSelect={(option) => {
                if (!option.inputRef) return;
                updateMapping(idx, { inputRef: option.inputRef });
              }}
            />
          ) : (
            <Input
              aria-label={t('canvas.api.paramValue', { name: mapping.paramName })}
              value={mapping.literalValue}
              onChange={(e) => updateMapping(idx, { literalValue: e.target.value })}
              placeholder={t('canvas.picker.literal')}
              className="h-8 min-w-0 w-full sm:w-auto sm:min-w-[min(100%,200px)] max-w-sm flex-1 rounded-lg text-sm border-border/60"
            />
          )}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Segment Condition Card
// ---------------------------------------------------------------------------

function SegmentConditionCard({
  condition,
  inputFields,
  segments,
  onChange,
  onRemove,
}: {
  condition: BuilderSegmentCondition;
  inputFields: CatalogFieldOption[];
  segments: SegmentOption[];
  onChange: (value: BuilderCondition) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('rules');
  const comparisonOptions = useMemo(
    () => buildInputFieldSearchOptions(inputFields, t),
    [inputFields, t],
  );
  const segmentPickerOptions = useMemo(() => buildSegmentSearchOptions(segments, t), [segments, t]);

  const handleSegmentSelect = (option: SearchOption) => {
    const seg = segments.find((s) => s.key === option.value);
    if (!seg) return;
    onChange({
      ...condition,
      segmentKey: seg.key,
      segmentName: seg.label,
      lookupInputRef: segmentLookup(inputFields, seg.recordKeyPath),
      fieldOps: [],
    });
  };

  return (
    <ConditionCardWrapper kind="segment" onRemove={onRemove}>
      <div className="flex min-w-0 w-full flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SearchPicker
            className="min-w-0 w-full sm:w-auto sm:min-w-[min(100%,200px)]"
            emptyLabel={t('canvas.picker.noSegments')}
            options={segmentPickerOptions}
            placeholder={t('canvas.picker.selectSegment')}
            value={condition.segmentKey || undefined}
            retainedPath={condition.segmentKey}
            catalog="segments"
            onSelect={handleSegmentSelect}
          />
          {condition.segmentKey ? (
            <>
              <span className="text-muted-foreground text-xs">{t('canvas.segment.via')}</span>
              <SearchPicker
                className="min-w-0 w-full sm:w-auto sm:min-w-[min(100%,200px)]"
                emptyLabel={t('canvas.picker.noFields')}
                options={comparisonOptions}
                placeholder={t('canvas.picker.lookupField')}
                value={
                  condition.lookupInputRef ? `input:${condition.lookupInputRef.path}` : undefined
                }
                retainedPath={condition.lookupInputRef?.path}
                catalog="inputs"
                onSelect={(option) => {
                  if (!option.inputRef) return;
                  onChange({ ...condition, lookupInputRef: option.inputRef });
                }}
              />
            </>
          ) : null}
        </div>

        {condition.segmentKey && condition.lookupInputRef ? (
          <SegmentOperations
            condition={condition}
            comparisonOptions={comparisonOptions}
            onChange={onChange}
          />
        ) : null}
      </div>
    </ConditionCardWrapper>
  );
}

function segmentLookup(
  inputFields: CatalogFieldOption[],
  recordKeyPath?: string,
): BuilderInputRef | null {
  if (!recordKeyPath) return null;
  const candidates = inputFields.filter((field) => field.path.endsWith(`.${recordKeyPath}`));
  const match =
    inputFields.find((field) => field.path === recordKeyPath) ??
    (candidates.length === 1 ? candidates[0] : undefined);
  if (!match) return null;
  const { category, path, label, type } = match;
  return { refKind: 'input', category, path, label, type };
}

function SegmentOperations({
  condition,
  comparisonOptions,
  onChange,
}: {
  condition: BuilderSegmentCondition;
  comparisonOptions: SearchOption[];
  onChange: (value: BuilderSegmentCondition) => void;
}) {
  const { t } = useTranslation('rules');
  const schemaQuery = useQuery({
    ...segmentQueries.schema(condition.segmentKey),
    enabled: condition.segmentKey.trim().length > 0,
  });
  const { data: segmentSchemaData } = schemaQuery;
  const segmentFieldOptions = useMemo(
    () => buildSegmentFieldSearchOptions(segmentSchemaData?.schema, condition.segmentKey, t),
    [segmentSchemaData?.schema, condition.segmentKey, t],
  );

  const addFieldOp = () => {
    onChange({ ...condition, fieldOps: [...condition.fieldOps, emptySegmentFieldOp()] });
  };

  const updateFieldOp = (index: number, next: BuilderSegmentFieldOp) => {
    const ops = [...condition.fieldOps];
    ops[index] = next;
    onChange({ ...condition, fieldOps: ops });
  };

  const removeFieldOp = (index: number) => {
    onChange({ ...condition, fieldOps: condition.fieldOps.filter((_, i) => i !== index) });
  };

  return (
    <div className="rounded-xl border border-border/60 bg-muted/5 p-3 space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            {t('canvas.segment.operations')}
          </span>
          <ConnectorPill
            connector={condition.fieldOpsConnector}
            onChange={(fieldOpsConnector) => onChange({ ...condition, fieldOpsConnector })}
          />
        </div>
      </div>

      {condition.fieldOps.map((op, idx) => (
        <SegmentFieldOpRow
          key={op.id}
          op={op}
          comparisonOptions={comparisonOptions}
          segmentFieldOptions={segmentFieldOptions}
          catalogReady={catalogLoaded(schemaQuery)}
          onChange={(next) => updateFieldOp(idx, next)}
          onRemove={() => removeFieldOp(idx)}
        />
      ))}

      <Button
        type="button"
        variant="ghost"
        className="h-7 rounded-lg text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
        onClick={addFieldOp}
      >
        <Plus className="mr-1.5 h-3 w-3" />
        {t('canvas.segment.addOperation')}
      </Button>
    </div>
  );
}

function SegmentFieldOpRow({
  op,
  comparisonOptions,
  segmentFieldOptions,
  catalogReady,
  onChange,
  onRemove,
}: {
  op: BuilderSegmentFieldOp;
  comparisonOptions: SearchOption[];
  segmentFieldOptions: SearchOption[];
  catalogReady: boolean;
  onChange: (next: BuilderSegmentFieldOp) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('rules');
  const operatorOptions = getOperatorOptions(op.fieldType);

  return (
    <div className="group/op flex flex-wrap items-center gap-2">
      <SearchPicker
        className="min-w-0 w-full sm:w-auto sm:min-w-[min(100%,160px)]"
        emptyLabel={t('canvas.picker.noFields')}
        options={segmentFieldOptions}
        placeholder={t('canvas.picker.selectField')}
        value={op.fieldPath ? `field:${op.fieldPath}` : undefined}
        retainedPath={op.fieldPath}
        catalogReady={catalogReady}
        onSelect={(option) => {
          onChange({
            ...op,
            fieldPath: option.detail ?? option.value,
            fieldLabel: option.label,
            fieldType: option.fieldType ?? 'string',
            operator: getOperatorOptions(option.fieldType ?? 'string')[0],
          });
        }}
      />
      <Select
        value={op.operator}
        onValueChange={(value) => onChange({ ...op, operator: value as BuilderOperator })}
      >
        <SelectTrigger
          aria-label={t('expression.operator')}
          className="w-[100px] rounded-lg bg-background h-8 border-border/60 shadow-sm font-mono text-xs"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {operatorOptions.map((oper) => (
            <SelectItem key={oper} value={oper}>
              {oper}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <SegmentComparison op={op} comparisonOptions={comparisonOptions} onChange={onChange} />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-9 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        onClick={onRemove}
        aria-label={t('canvas.segment.removeOperation')}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

function SegmentComparison({
  op,
  comparisonOptions,
  onChange,
}: {
  op: BuilderSegmentFieldOp;
  comparisonOptions: SearchOption[];
  onChange: (op: BuilderSegmentFieldOp) => void;
}) {
  const { t } = useTranslation('rules');
  const isListOp = op.operator === 'in' || op.operator === 'not in';
  return (
    <div className="flex items-center gap-1.5">
      <div className="inline-flex shrink-0 rounded-lg border border-border/60 bg-muted/10 p-0.5">
        <button
          type="button"
          className={cn(
            'rounded-md px-2 py-0.5 text-[10px] font-semibold tracking-wide transition-colors',
            op.rightMode === 'literal'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground',
          )}
          onClick={() => onChange({ ...op, rightMode: 'literal' })}
        >
          {t('canvas.picker.literal')}
        </button>
        <button
          type="button"
          className={cn(
            'rounded-md px-2 py-0.5 text-[10px] font-semibold tracking-wide transition-colors',
            op.rightMode === 'input'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground',
          )}
          onClick={() => onChange({ ...op, rightMode: 'input' })}
        >
          {t('canvas.picker.input')}
        </button>
      </div>

      {op.rightMode === 'literal' ? (
        <LiteralValueEditor
          isListOperator={isListOp}
          type={op.fieldType}
          value={op.rightLiteral}
          onChange={(rightLiteral) => onChange({ ...op, rightLiteral })}
        />
      ) : (
        <SearchPicker
          className="min-w-0 w-full sm:w-auto sm:min-w-[min(100%,180px)]"
          emptyLabel={t('canvas.picker.noFields')}
          options={comparisonOptions}
          placeholder={t('canvas.picker.requestField')}
          value={op.rightInputRef ? `input:${op.rightInputRef.path}` : undefined}
          retainedPath={op.rightInputRef?.path}
          catalog="inputs"
          onSelect={(option) => {
            if (!option.inputRef) return;
            onChange({ ...op, rightInputRef: option.inputRef });
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Condition Card Wrapper (styled by kind)
// ---------------------------------------------------------------------------

const KIND_STYLES: Record<BuilderConditionKind, { border: string; badge: string }> = {
  static: {
    border: 'border-border/60',
    badge: 'bg-muted text-muted-foreground',
  },
  externalApi: {
    border: 'border-blue-500/30',
    badge: 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300',
  },
  segment: {
    border: 'border-emerald-500/30',
    badge: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  },
};

function ConditionCardWrapper({
  children,
  kind,
  onRemove,
}: {
  children: ReactNode;
  kind: BuilderConditionKind;
  onRemove: () => void;
}) {
  const { t } = useTranslation('rules');
  const styles = KIND_STYLES[kind];
  return (
    <div
      className={cn(
        'group relative flex min-w-0 w-full flex-col items-start gap-3 rounded-xl border bg-surface-subtle/40 p-3 lg:flex-row lg:pr-12',
        styles.border,
      )}
    >
      <Badge
        className={cn(
          'mt-0.5 shrink-0 rounded-md px-2 py-0.5 text-[10px] lg:mt-2 uppercase font-bold tracking-wider border-0',
          styles.badge,
        )}
      >
        {t(`canvas.kinds.${kind}.label`)}
      </Badge>
      <div className="flex min-w-0 w-full flex-wrap items-start gap-2 lg:flex-1">{children}</div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="absolute right-1 top-1 size-9 text-muted-foreground hover:bg-destructive/10 hover:text-destructive lg:top-3"
        onClick={onRemove}
      >
        <Trash2 className="h-4 w-4" />
        <span className="sr-only">{t('expression.removeCondition')}</span>
      </Button>
    </div>
  );
}

function normalizePositiveInt(raw: string, fallback: number) {
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

// ---------------------------------------------------------------------------
// Shared UI: LiteralValueEditor
// ---------------------------------------------------------------------------

function LiteralValueEditor({
  isListOperator,
  onChange,
  type,
  value,
}: {
  isListOperator: boolean;
  onChange: (value: string) => void;
  type: BuilderFieldType;
  value: string;
}) {
  const { t } = useTranslation('rules');
  if (type === 'boolean') {
    return (
      <Select value={value === 'false' ? 'false' : 'true'} onValueChange={onChange}>
        <SelectTrigger
          aria-label={t('expression.value')}
          className="w-auto flex-1 min-w-24 sm:max-w-44 rounded-lg bg-background h-9 border-border/60 shadow-sm font-medium text-sm"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="true">true</SelectItem>
          <SelectItem value="false">false</SelectItem>
        </SelectContent>
      </Select>
    );
  }

  return (
    <Input
      value={value}
      onChange={(event) => onChange(event.target.value)}
      type={type === 'number' && !isListOperator ? 'number' : 'text'}
      aria-label={t('expression.value')}
      placeholder={isListOperator ? t('canvas.picker.valuesExample') : t('canvas.picker.literal')}
      className="h-9 min-w-0 w-full sm:w-auto sm:min-w-[min(100%,220px)] max-w-sm flex-1 rounded-lg bg-background border-border/60 shadow-sm transition-colors hover:border-border text-sm"
    />
  );
}

// ---------------------------------------------------------------------------
// Shared UI: ConnectorPill & SearchPicker
// ---------------------------------------------------------------------------

function ConnectorPill({
  connector,
  onChange,
}: {
  connector: BuilderConnector;
  onChange: (connector: BuilderConnector) => void;
}) {
  const { t } = useTranslation('rules');
  return (
    <div className="inline-flex rounded-lg border border-border/60 bg-background p-0.5 shadow-sm">
      {(['and', 'or'] as BuilderConnector[]).map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => onChange(option)}
          aria-pressed={connector === option}
          className={cn(
            'rounded-md px-2.5 py-1 text-[11px] font-semibold tracking-wide transition-colors',
            connector === option
              ? option === 'and'
                ? 'bg-accent-soft text-accent-soft-foreground'
                : 'bg-warning-soft text-warning-soft-foreground'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/50',
          )}
        >
          {t(`expression.${option}`)}
        </button>
      ))}
    </div>
  );
}

interface SearchPickerProps {
  className?: string;
  emptyLabel: string;
  onSelect: (option: SearchOption) => void;
  options: SearchOption[];
  placeholder: string;
  value?: string;
  retainedPath?: string;
  catalog?: 'inputs' | 'externalApis' | 'segments';
  catalogReady?: boolean;
}

function SearchPicker({
  className,
  emptyLabel,
  onSelect,
  options,
  placeholder,
  value,
  retainedPath,
  catalog,
  catalogReady,
}: SearchPickerProps) {
  const { t } = useTranslation('rules');
  const catalogs = useContext(PickerCatalog);
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value);
  const grouped = groupSearchOptions(options);
  const retained = !selected && retainedPath;
  const ready = catalog ? catalogs[catalog] : catalogReady;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={catalog === 'inputs' && !ready && !options.length}
          className={cn(
            'flex h-9 items-center justify-between gap-2 rounded-lg border border-border/60 bg-background pl-3 pr-2 text-left text-sm text-foreground shadow-sm transition-colors hover:border-border',
            className,
            retained && 'h-auto min-h-9 py-1',
          )}
        >
          <span className={cn('min-w-0 flex-1 font-medium', retained ? 'break-all' : 'truncate')}>
            {retained && ready
              ? t('canvas.picker.unavailable', { path: retained })
              : selected?.label || retained || placeholder}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[340px] max-w-[calc(100vw-2rem)] p-0">
        <Command label={t('canvas.picker.search')}>
          <CommandInput
            aria-label={t('canvas.picker.search')}
            placeholder={t('canvas.picker.search')}
          />
          <CommandList>
            <CommandEmpty>{emptyLabel}</CommandEmpty>
            {grouped.map(([group, groupOptions]) => (
              <CommandGroup key={group} heading={group === 'default' ? undefined : group}>
                {groupOptions.map((option) => (
                  <CommandItem
                    key={option.value}
                    value={`${option.label} ${option.detail ?? ''} ${option.keywords ?? ''}`}
                    onSelect={() => {
                      onSelect(option);
                      setOpen(false);
                    }}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{option.label}</div>
                      {option.detail ? (
                        <div className="truncate text-xs text-muted-foreground">
                          {option.detail}
                        </div>
                      ) : null}
                      {option.description ? (
                        <div className="truncate text-xs text-muted-foreground">
                          {option.description}
                        </div>
                      ) : null}
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Tree mutation helpers
// ---------------------------------------------------------------------------

function createCondition(kind: BuilderConditionKind): BuilderCondition {
  switch (kind) {
    case 'static':
      return emptyStaticCondition();
    case 'externalApi':
      return emptyExternalApiCondition();
    case 'segment':
      return emptySegmentCondition();
  }
}

function addNodeToGroup(
  group: BuilderGroup,
  groupId: string,
  node: BuilderCondition | BuilderGroup,
): BuilderGroup {
  if (group.id === groupId) {
    return {
      ...group,
      items: [...group.items, node],
    };
  }

  return {
    ...group,
    items: group.items.map((item): BuilderCondition | BuilderGroup =>
      isBuilderGroup(item) ? addNodeToGroup(item, groupId, node) : item,
    ),
  };
}

function removeNode(group: BuilderGroup, nodeId: string): BuilderGroup {
  const remainingItems = group.items
    .filter((item) => item.id !== nodeId)
    .map((item) => (isBuilderGroup(item) ? removeNode(item, nodeId) : item));

  return {
    ...group,
    items: remainingItems,
  };
}

// ---------------------------------------------------------------------------
// Data helpers
// ---------------------------------------------------------------------------

const DERIVED_LABEL_KEYS = {
  'derived.packGranted': 'canvas.derived.packGranted',
  'derived.authenticated': 'canvas.derived.authenticated',
  'derived.bearerTokenPresent': 'canvas.derived.bearer',
  'derived.apiKeyPresent': 'canvas.derived.apiKey',
  'derived.userId': 'canvas.derived.userId',
  'derived.subject': 'canvas.derived.subject',
  'derived.email': 'canvas.derived.email',
  'derived.name': 'canvas.derived.name',
} as const;

function toCatalogFieldOptions(
  schema: FeatureExpressionSchema,
  t: TFunction<'rules'>,
): CatalogFieldOption[] {
  return [...schema.headers, ...schema.requestBody, ...schema.derived].map((field) => ({
    category: field.group as BuilderFieldCategory,
    description: field.description,
    detail: field.path,
    example: field.example,
    label: DERIVED_LABEL_KEYS[field.path as keyof typeof DERIVED_LABEL_KEYS]
      ? t(DERIVED_LABEL_KEYS[field.path as keyof typeof DERIVED_LABEL_KEYS])
      : field.label,
    path: field.path,
    type: inferBuilderFieldType(field.type),
  }));
}

// The guided editor emits dot paths. Other keys require bracket access in advanced mode.
function isFieldName(key: string) {
  return /^[$_\p{L}][$_\p{L}\p{Nd}]*$/u.test(key);
}

function buildInputFieldSearchOptions(
  inputFields: CatalogFieldOption[],
  t: TFunction<'rules'>,
): SearchOption[] {
  return inputFields.map((field) => ({
    value: `input:${field.path}`,
    label: field.label,
    group: t(`canvas.groups.categories.${field.category}`),
    detail: field.path,
    keywords: `${field.path} ${field.label} ${field.detail}`,
    inputRef: {
      refKind: 'input' as const,
      category: field.category,
      path: field.path,
      label: field.label,
      type: field.type,
    },
  }));
}

function buildSegmentSearchOptions(
  segments: SegmentOption[],
  t: TFunction<'rules'>,
): SearchOption[] {
  return segments.map((segment) => ({
    value: segment.key,
    label: segment.label,
    detail: segment.key,
    description: segment.recordKeyPath
      ? t('canvas.segment.recordKey', { path: segment.recordKeyPath })
      : t('canvas.segment.noRecordKey'),
    keywords: `${segment.label} ${segment.key}`,
  }));
}

function buildSegmentFieldSearchOptions(
  schema: Record<string, unknown> | undefined,
  segmentKey: string,
  t: TFunction<'rules'>,
): SearchOption[] {
  if (!schema || !segmentKey) {
    return [];
  }

  return flattenSchemaFields(schema, isFieldName).map((field) => ({
    value: `field:${field.path}`,
    label: field.path,
    group: t('canvas.segment.fields'),
    detail: field.path,
    description: t(field.required ? 'canvas.required' : 'canvas.optional'),
    keywords: `${field.path} ${field.type} ${segmentKey}`,
    fieldType: inferBuilderFieldType(field.type),
  }));
}

function groupSearchOptions(options: SearchOption[]): [string, SearchOption[]][] {
  const groups = new Map<string, SearchOption[]>();
  for (const option of options) {
    const key = option.group ?? 'default';
    const groupOptions = groups.get(key) ?? [];
    groupOptions.push(option);
    groups.set(key, groupOptions);
  }
  return [...groups.entries()];
}

function inferBuilderFieldType(type: string | undefined): BuilderFieldType {
  if (!type) {
    return 'unknown';
  }
  const normalized = type.toLowerCase();
  if (normalized.includes('bool')) {
    return 'boolean';
  }
  if (normalized.includes('int') || normalized.includes('number')) {
    return 'number';
  }
  if (normalized.includes('string') || normalized.includes('text')) {
    return 'string';
  }
  return 'unknown';
}
