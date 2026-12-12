import type { ExternalApiBinding, SourceBindings } from '@/api/types';

export const RULE_CONDITIONS_BUILDER_METADATA_KEY = 'conditionsBuilder';
const BUILDER_VERSION = 2;

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------

export type BuilderConnector = 'and' | 'or';
export type BuilderOperator =
  | '=='
  | '!='
  | '>'
  | '>='
  | '<'
  | '<='
  | 'contains'
  | 'startsWith'
  | 'endsWith'
  | 'matches'
  | 'in'
  | 'not in';

export type BuilderFieldCategory = 'headers' | 'requestBody' | 'derived';
export type BuilderFieldType = 'string' | 'number' | 'boolean' | 'unknown';

export type BuilderConditionKind = 'static' | 'externalApi' | 'segment';

export interface BuilderInputRef {
  refKind: 'input';
  category: BuilderFieldCategory;
  path: string;
  label: string;
  type: BuilderFieldType;
}

// ---------------------------------------------------------------------------
// 1. Static condition — input_param operator literal
// ---------------------------------------------------------------------------

export interface BuilderStaticCondition {
  id: string;
  kind: 'condition';
  conditionKind: 'static';
  left: BuilderInputRef | null;
  operator: BuilderOperator;
  rightLiteral: string;
}

// ---------------------------------------------------------------------------
// 2. External API condition — externalApi("key") → boolean
// ---------------------------------------------------------------------------

export interface BuilderExternalApiParamMapping {
  paramName: string;
  paramType: string;
  required: boolean;
  mode: 'input' | 'literal';
  inputRef: BuilderInputRef | null;
  literalValue: string;
}

export interface BuilderExternalApiCondition {
  id: string;
  kind: 'condition';
  conditionKind: 'externalApi';
  externalApiKey: string;
  externalApiName: string;
  failMode?: ExternalApiBinding['failMode'];
  cacheEnabled: boolean;
  cacheTTL: number;
  paramMappings: BuilderExternalApiParamMapping[];
  negate: boolean;
}

// ---------------------------------------------------------------------------
// 3. Segment condition — segmentKey.field operator value
// ---------------------------------------------------------------------------

export interface BuilderSegmentFieldOp {
  id: string;
  fieldPath: string;
  fieldLabel: string;
  fieldType: BuilderFieldType;
  operator: BuilderOperator;
  rightMode: 'literal' | 'input';
  rightLiteral: string;
  rightInputRef: BuilderInputRef | null;
}

export interface BuilderSegmentCondition {
  id: string;
  kind: 'condition';
  conditionKind: 'segment';
  segmentKey: string;
  segmentName: string;
  lookupInputRef: BuilderInputRef | null;
  fieldOps: BuilderSegmentFieldOp[];
  fieldOpsConnector: BuilderConnector;
}

// ---------------------------------------------------------------------------
// Union types
// ---------------------------------------------------------------------------

export type BuilderCondition =
  BuilderStaticCondition | BuilderExternalApiCondition | BuilderSegmentCondition;

export interface BuilderGroup {
  id: string;
  kind: 'group';
  connector: BuilderConnector;
  items: BuilderNode[];
}

export type BuilderNode = BuilderCondition | BuilderGroup;

export interface BuilderMetadata {
  version: number;
  root: BuilderGroup;
}

// ---------------------------------------------------------------------------
// Serialization result
// ---------------------------------------------------------------------------

export interface SerializedConditionTree {
  expression: string;
  sourceBindings: SourceBindings;
  externalApiBindings: ExternalApiBinding[];
}

// ---------------------------------------------------------------------------
// Factory helpers
// ---------------------------------------------------------------------------

export function createBuilderId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2, 10);
}

export function emptyStaticCondition(): BuilderStaticCondition {
  return {
    id: createBuilderId(),
    kind: 'condition',
    conditionKind: 'static',
    left: null,
    operator: '==',
    rightLiteral: '',
  };
}

export function emptyExternalApiCondition(): BuilderExternalApiCondition {
  return {
    id: createBuilderId(),
    kind: 'condition',
    conditionKind: 'externalApi',
    externalApiKey: '',
    externalApiName: '',
    failMode: 'closed',
    cacheEnabled: false,
    cacheTTL: 300,
    paramMappings: [],
    negate: false,
  };
}

export function emptySegmentCondition(): BuilderSegmentCondition {
  return {
    id: createBuilderId(),
    kind: 'condition',
    conditionKind: 'segment',
    segmentKey: '',
    segmentName: '',
    lookupInputRef: null,
    fieldOps: [],
    fieldOpsConnector: 'and',
  };
}

export function emptySegmentFieldOp(): BuilderSegmentFieldOp {
  return {
    id: createBuilderId(),
    fieldPath: '',
    fieldLabel: '',
    fieldType: 'string',
    operator: '==',
    rightMode: 'literal',
    rightLiteral: '',
    rightInputRef: null,
  };
}

export function emptyGroup(connector: BuilderConnector = 'and'): BuilderGroup {
  return {
    id: createBuilderId(),
    kind: 'group',
    connector,
    items: [],
  };
}

export function isBuilderGroup(node: BuilderNode): node is BuilderGroup {
  return node.kind === 'group';
}

// ---------------------------------------------------------------------------
// Operators
// ---------------------------------------------------------------------------

export function getOperatorOptions(type: BuilderFieldType): BuilderOperator[] {
  if (type === 'boolean') {
    return ['==', '!='];
  }
  if (type === 'number') {
    return ['==', '!=', '>', '>=', '<', '<=', 'in', 'not in'];
  }
  return ['==', '!=', 'contains', 'startsWith', 'endsWith', 'matches', 'in', 'not in'];
}

export function normalizeStaticCondition(c: BuilderStaticCondition): BuilderStaticCondition {
  const allowed = getOperatorOptions(c.left?.type ?? 'string');
  const operator = allowed.includes(c.operator) ? c.operator : allowed[0];
  if (c.left?.type === 'boolean' && c.rightLiteral !== 'true' && c.rightLiteral !== 'false') {
    return { ...c, operator, rightLiteral: 'true' };
  }
  return { ...c, operator };
}

// ---------------------------------------------------------------------------
// Serialization — conditions → expression + bindings
// ---------------------------------------------------------------------------

export function serializeConditionTree(root: BuilderGroup): SerializedConditionTree {
  const segmentBindings = new Map<string, { segmentKey: string; lookupPath: string }>();
  const externalApiBindings: ExternalApiBinding[] = [];
  const seenApiKeys = new Set<string>();

  const expression = serializeGroup(root, segmentBindings, externalApiBindings, seenApiKeys);

  return {
    expression,
    sourceBindings: { segments: [...segmentBindings.values()] },
    externalApiBindings,
  };
}

function serializeGroup(
  group: BuilderGroup,
  segmentBindings: Map<string, { segmentKey: string; lookupPath: string }>,
  externalApiBindings: ExternalApiBinding[],
  seenApiKeys: Set<string>,
): string {
  const parts = group.items
    .map((item) => serializeNode(item, segmentBindings, externalApiBindings, seenApiKeys))
    .filter((v) => v.trim().length > 0);

  if (parts.length === 0) return '';
  const connector = group.connector === 'and' ? ' && ' : ' || ';
  return parts.join(connector);
}

function serializeNode(
  node: BuilderNode,
  segmentBindings: Map<string, { segmentKey: string; lookupPath: string }>,
  externalApiBindings: ExternalApiBinding[],
  seenApiKeys: Set<string>,
): string {
  if (isBuilderGroup(node)) {
    const inner = serializeGroup(node, segmentBindings, externalApiBindings, seenApiKeys);
    return inner ? `(${inner})` : '';
  }

  switch (node.conditionKind) {
    case 'static':
      return serializeStaticCondition(node);
    case 'externalApi':
      return serializeExternalApiCondition(node, externalApiBindings, seenApiKeys);
    case 'segment':
      return serializeSegmentCondition(node, segmentBindings);
    default:
      return '';
  }
}

function serializeStaticCondition(c: BuilderStaticCondition): string {
  if (!c.left || !c.left.path.trim()) return '';
  const left = c.left.path;
  const right = formatLiteral(c.rightLiteral, c.left.type, c.operator);
  if (!right) return '';
  return `${left} ${c.operator} ${right}`;
}

function serializeExternalApiCondition(
  c: BuilderExternalApiCondition,
  bindings: ExternalApiBinding[],
  seenApiKeys: Set<string>,
): string {
  if (!c.externalApiKey) return '';

  if (!seenApiKeys.has(c.externalApiKey)) {
    seenApiKeys.add(c.externalApiKey);
    bindings.push({
      externalApiKey: c.externalApiKey,
      paramMappings: c.paramMappings
        .filter((m) =>
          m.mode === 'literal' ? m.literalValue.trim().length > 0 : m.inputRef != null,
        )
        .map((m) => ({
          paramName: m.paramName,
          mode: m.mode,
          inputPath: m.mode === 'input' ? (m.inputRef?.path ?? '') : '',
          literalValue: m.mode === 'literal' ? m.literalValue : '',
        })),
      failMode: c.failMode ?? 'open',
      cacheEnabled: c.cacheEnabled,
      cacheTTL: c.cacheEnabled ? c.cacheTTL : 0,
    });
  }

  const call = `externalApi("${c.externalApiKey}")`;
  return c.negate ? `!${call}` : call;
}

function serializeSegmentCondition(
  c: BuilderSegmentCondition,
  segmentBindings: Map<string, { segmentKey: string; lookupPath: string }>,
): string {
  if (!c.segmentKey || !c.lookupInputRef) return '';

  const bindingKey = `${c.segmentKey}:${c.lookupInputRef.path}`;
  if (!segmentBindings.has(bindingKey)) {
    segmentBindings.set(bindingKey, {
      segmentKey: c.segmentKey,
      lookupPath: c.lookupInputRef.path,
    });
  }

  if (c.fieldOps.length === 0) return '';

  const parts = c.fieldOps
    .filter((op) => isFieldOpComplete(op))
    .map((op) => {
      const left = `${c.segmentKey}.${op.fieldPath}`;
      const right =
        op.rightMode === 'input' && op.rightInputRef
          ? op.rightInputRef.path
          : formatLiteral(op.rightLiteral, op.fieldType, op.operator);
      return `${left} ${op.operator} ${right}`;
    })
    .filter((v) => v.length > 0);

  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  const connector = c.fieldOpsConnector === 'and' ? ' && ' : ' || ';
  return `(${parts.join(connector)})`;
}

// ---------------------------------------------------------------------------
// Completeness checks
// ---------------------------------------------------------------------------

export function isGroupComplete(group: BuilderGroup): boolean {
  if (group.items.length === 0) return false;
  return group.items.every((item) => {
    if (isBuilderGroup(item)) return isGroupComplete(item);
    return isConditionComplete(item);
  });
}

export function isConditionComplete(condition: BuilderCondition): boolean {
  switch (condition.conditionKind) {
    case 'static':
      return isStaticComplete(condition);
    case 'externalApi':
      return isExternalApiComplete(condition);
    case 'segment':
      return isSegmentComplete(condition);
    default:
      return false;
  }
}

function isStaticComplete(c: BuilderStaticCondition): boolean {
  if (!c.left || !c.left.path.trim()) return false;
  if (c.left.type === 'boolean') {
    return c.rightLiteral === 'true' || c.rightLiteral === 'false';
  }
  if (c.left.type === 'string' && (c.operator === '==' || c.operator === '!=')) return true;
  return hasValidLiteral(c.rightLiteral, c.left.type, c.operator);
}

function isExternalApiComplete(c: BuilderExternalApiCondition): boolean {
  if (!c.externalApiKey) return false;
  return c.paramMappings
    .filter((m) => m.required)
    .every((m) => (m.mode === 'input' ? m.inputRef != null : m.literalValue.trim().length > 0));
}

function isSegmentComplete(c: BuilderSegmentCondition): boolean {
  if (!c.segmentKey || !c.lookupInputRef) return false;
  if (c.fieldOps.length === 0) return false;
  return c.fieldOps.every(isFieldOpComplete);
}

function isFieldOpComplete(op: BuilderSegmentFieldOp): boolean {
  if (!op.fieldPath.trim()) return false;
  if (op.rightMode === 'input') return op.rightInputRef != null;
  if (op.fieldType === 'boolean') {
    return op.rightLiteral === 'true' || op.rightLiteral === 'false';
  }
  return hasValidLiteral(op.rightLiteral, op.fieldType, op.operator);
}

// ---------------------------------------------------------------------------
// Metadata persistence
// ---------------------------------------------------------------------------

export function buildBuilderMetadata(root: BuilderGroup): BuilderMetadata {
  return { version: BUILDER_VERSION, root };
}

export function extractBuilderRoot(
  metadata: Record<string, unknown> | undefined,
): BuilderGroup | null {
  if (!metadata) return null;
  const raw = metadata[RULE_CONDITIONS_BUILDER_METADATA_KEY];
  if (!isRecord(raw)) return null;
  if (raw.version !== BUILDER_VERSION) return null;
  return parseGroup(raw.root);
}

export function withoutBuilderMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!metadata) return {};
  const { [RULE_CONDITIONS_BUILDER_METADATA_KEY]: _, ...rest } = metadata;
  return rest;
}

export function withBuilderMetadata(
  metadata: Record<string, unknown> | undefined,
  root: BuilderGroup,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    [RULE_CONDITIONS_BUILDER_METADATA_KEY]: buildBuilderMetadata(root),
  };
}

// ---------------------------------------------------------------------------
// Literal formatting
// ---------------------------------------------------------------------------

function hasValidLiteral(value: string, type: BuilderFieldType, operator: BuilderOperator) {
  return value.trim().length > 0 && formatLiteral(value, type, operator) !== '';
}

function formatLiteral(value: string, type: BuilderFieldType, operator: BuilderOperator): string {
  if (operator === 'in' || operator === 'not in') {
    const items = value.split(',').map((entry) => entry.trim());
    if (items.some((item) => !item)) return '';
    const entries = items.map((item) => formatScalar(item, type));
    return entries.every(Boolean) ? `[${entries.join(', ')}]` : '';
  }
  return formatScalar(value, type);
}

function formatScalar(value: string, type: BuilderFieldType): string {
  if (type === 'boolean') return value === 'true' || value === 'false' ? value : '';
  if (type === 'number') {
    // Preserve the original digits, even for integers outside JS safe precision.
    const text = value.trim();
    return /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text) &&
      Number.isFinite(Number(text))
      ? text
      : '';
  }
  return JSON.stringify(value);
}

// ---------------------------------------------------------------------------
// Parsing from metadata (restore from saved state)
// ---------------------------------------------------------------------------

function parseGroup(value: unknown): BuilderGroup | null {
  if (!isRecord(value) || value.kind !== 'group' || typeof value.id !== 'string') return null;
  const v = value as Record<string, unknown>;
  const connector = v.connector;
  if ((connector !== 'and' && connector !== 'or') || !Array.isArray(v.items)) return null;
  // Falling back to the original expression is safer than dropping an unrecognized branch.
  const items: BuilderNode[] = [];
  for (const raw of v.items) {
    const node = parseNode(raw);
    if (!node) return null;
    items.push(node);
  }
  return { id: v.id as string, kind: 'group', connector, items };
}

function parseNode(value: unknown): BuilderNode | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'group') return parseGroup(value);
  if (value.kind !== 'condition') return null;

  const v = value as Record<string, unknown>;
  if (typeof v.id !== 'string') return null;

  const conditionKind = v.conditionKind as string;

  switch (conditionKind) {
    case 'static':
      return parseStaticCondition(v);
    case 'externalApi':
      return parseExternalApiCondition(v);
    case 'segment':
      return parseSegmentCondition(v);
    default:
      return null;
  }
}

function parseStaticCondition(v: Record<string, unknown>): BuilderStaticCondition | null {
  const operator = parseOperator(v.operator);
  if (!operator) return null;
  return {
    id: v.id as string,
    kind: 'condition',
    conditionKind: 'static',
    left: parseInputRef(v.left),
    operator,
    rightLiteral: typeof v.rightLiteral === 'string' ? v.rightLiteral : '',
  };
}

function parseExternalApiCondition(v: Record<string, unknown>): BuilderExternalApiCondition {
  const rawMappings = Array.isArray(v.paramMappings) ? v.paramMappings : [];
  return {
    id: v.id as string,
    kind: 'condition',
    conditionKind: 'externalApi',
    externalApiKey: typeof v.externalApiKey === 'string' ? v.externalApiKey : '',
    externalApiName: typeof v.externalApiName === 'string' ? v.externalApiName : '',
    failMode: v.failMode === 'closed' ? 'closed' : 'open',
    cacheEnabled: v.cacheEnabled === true,
    cacheTTL: typeof v.cacheTTL === 'number' && Number.isFinite(v.cacheTTL) ? v.cacheTTL : 300,
    paramMappings: rawMappings
      .map(parseParamMapping)
      .filter(Boolean) as BuilderExternalApiParamMapping[],
    negate: v.negate === true,
  };
}

function parseSegmentCondition(v: Record<string, unknown>): BuilderSegmentCondition | null {
  if (!Array.isArray(v.fieldOps)) return null;
  const fieldOps: BuilderSegmentFieldOp[] = [];
  for (const [index, raw] of v.fieldOps.entries()) {
    const op = parseFieldOp(raw, `${v.id}-op-${index}`);
    if (!op) return null;
    fieldOps.push(op);
  }
  return {
    id: v.id as string,
    kind: 'condition',
    conditionKind: 'segment',
    segmentKey: typeof v.segmentKey === 'string' ? v.segmentKey : '',
    segmentName: typeof v.segmentName === 'string' ? v.segmentName : '',
    lookupInputRef: parseInputRef(v.lookupInputRef),
    fieldOps,
    fieldOpsConnector: v.fieldOpsConnector === 'or' ? 'or' : 'and',
  };
}

function parseParamMapping(value: unknown): BuilderExternalApiParamMapping | null {
  if (!isRecord(value) || typeof value.paramName !== 'string') return null;
  return {
    paramName: value.paramName,
    paramType: typeof value.paramType === 'string' ? value.paramType : 'any',
    required: value.required === true,
    mode: value.mode === 'literal' ? 'literal' : 'input',
    inputRef: parseInputRef(value.inputRef),
    literalValue: typeof value.literalValue === 'string' ? value.literalValue : '',
  };
}

function parseFieldOp(value: unknown, fallbackId: string): BuilderSegmentFieldOp | null {
  if (!isRecord(value)) return null;
  const operator = parseOperator(value.operator);
  if (!operator) return null;
  return {
    // Persisted server-generated v2 operations originally had no ID.
    id: typeof value.id === 'string' ? value.id : fallbackId,
    fieldPath: typeof value.fieldPath === 'string' ? value.fieldPath : '',
    fieldLabel: typeof value.fieldLabel === 'string' ? value.fieldLabel : '',
    fieldType: parseFieldType(value.fieldType),
    operator,
    rightMode: value.rightMode === 'input' ? 'input' : 'literal',
    rightLiteral: typeof value.rightLiteral === 'string' ? value.rightLiteral : '',
    rightInputRef: parseInputRef(value.rightInputRef),
  };
}

function parseInputRef(value: unknown): BuilderInputRef | null {
  if (!isRecord(value) || typeof value.path !== 'string' || typeof value.label !== 'string') {
    return null;
  }
  return {
    refKind: 'input',
    category: parseFieldCategory(value.category),
    path: value.path,
    label: value.label,
    type: parseFieldType(value.type),
  };
}

function parseFieldCategory(value: unknown): BuilderFieldCategory {
  if (value === 'headers' || value === 'requestBody' || value === 'derived') return value;
  return 'headers';
}

function parseFieldType(value: unknown): BuilderFieldType {
  if (value === 'string' || value === 'number' || value === 'boolean') return value;
  return 'unknown';
}

function parseOperator(value: unknown): BuilderOperator | null {
  const allowed: BuilderOperator[] = [
    '==',
    '!=',
    '>',
    '>=',
    '<',
    '<=',
    'contains',
    'startsWith',
    'endsWith',
    'matches',
    'in',
    'not in',
  ];
  return allowed.includes(value as BuilderOperator) ? (value as BuilderOperator) : null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function findSharedCondition(
  group: BuilderGroup,
  target: BuilderCondition,
): BuilderCondition | undefined {
  for (const item of group.items) {
    if (isBuilderGroup(item)) {
      const match = findSharedCondition(item, target);
      if (match) return match;
    } else if (
      item.conditionKind === 'externalApi' &&
      target.conditionKind === 'externalApi' &&
      item.externalApiKey === target.externalApiKey
    ) {
      return item;
    } else if (
      item.conditionKind === 'segment' &&
      target.conditionKind === 'segment' &&
      item.segmentKey === target.segmentKey
    ) {
      return item;
    }
  }
}

// A source has a single binding across AND/OR branches. Keep the individual
// comparisons (or API negations) separate when a shared binding changes.
function shareBinding(item: BuilderCondition, source: BuilderCondition): BuilderCondition {
  if (
    item.conditionKind === 'externalApi' &&
    source.conditionKind === 'externalApi' &&
    source.externalApiKey &&
    source.externalApiKey === item.externalApiKey
  ) {
    return { ...source, id: item.id, negate: item.negate };
  }
  if (
    item.conditionKind === 'segment' &&
    source.conditionKind === 'segment' &&
    source.segmentKey &&
    source.segmentKey === item.segmentKey
  ) {
    return { ...item, lookupInputRef: source.lookupInputRef };
  }
  return item;
}

export function updateCondition(
  group: BuilderGroup,
  previous: BuilderCondition,
  next: BuilderCondition,
): BuilderGroup {
  if (next.conditionKind === 'static') {
    return updateNode(group, previous.id, () => next);
  }
  const changedKey =
    next.conditionKind === 'externalApi'
      ? previous.conditionKind !== 'externalApi' || previous.externalApiKey !== next.externalApiKey
      : previous.conditionKind !== 'segment' || previous.segmentKey !== next.segmentKey;
  if (changedKey) {
    const shared = findSharedCondition(group, next);
    return updateNode(group, previous.id, () => (shared ? shareBinding(next, shared) : next));
  }
  return {
    ...group,
    items: group.items.map((item) => {
      if (isBuilderGroup(item)) return updateCondition(item, previous, next);
      return item.id === next.id ? next : shareBinding(item, next);
    }),
  };
}

export function updateNode(
  group: BuilderGroup,
  nodeId: string,
  updater: (node: BuilderCondition | BuilderGroup) => BuilderCondition | BuilderGroup,
): BuilderGroup {
  if (group.id === nodeId) {
    const updated = updater(group);
    return updated.kind === 'group' ? updated : group;
  }

  return {
    ...group,
    items: group.items.map((item) => {
      if (item.id === nodeId) {
        return updater(item);
      }
      if (isBuilderGroup(item)) {
        return updateNode(item, nodeId, updater);
      }
      return item;
    }),
  };
}
