import { csv2json, json2csv, parsePath, parseValue, setIn } from 'csv42';

import { inferSampleSchema } from '@/lib/infer-json-schema';
import { isUnsafeNumber, parseJsonWithSafeIntegers } from '@/lib/json-numbers';

export type JsonRecord = Record<string, unknown>;
export type CsvDelimiter = 'auto' | ',' | ';' | '\t' | '|';

export interface SchemaFieldDescriptor {
  path: string;
  type: string;
  required: boolean;
  nullable: boolean;
}

export interface KeyCandidateAnalysis {
  path: string;
  score: number;
  unique: boolean;
  duplicateCount: number;
  distinctCount: number;
  totalCount: number;
  identifierLike: boolean;
  sampleValue: string;
}

export interface ScalarPathValue {
  rowNumber: number;
  value: string;
}

export interface DuplicateGroup {
  value: string;
  count: number;
  rowNumbers: number[];
}

export interface DuplicateReportRow {
  duplicateField: string;
  duplicateValue: string;
  occurrenceCount: number;
  rowNumber: number;
  recordJson: string;
}

export function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function detectCsvDelimiter(text: string): Exclude<CsvDelimiter, 'auto'> {
  const headerLine = text
    .trimStart()
    .split(/\r?\n/, 1)[0]
    ?.replace(/"(?:[^"]|"")*"/g, '');

  if (!headerLine) {
    return ',';
  }

  const candidates: Exclude<CsvDelimiter, 'auto'>[] = [',', ';', '\t', '|'];
  let best: Exclude<CsvDelimiter, 'auto'> = ',';
  let bestScore = -1;

  for (const candidate of candidates) {
    const score = headerLine.split(candidate).length - 1;
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }

  return bestScore > 0 ? best : ',';
}

export function resolveCsvDelimiter(
  text: string,
  delimiter: CsvDelimiter,
): Exclude<CsvDelimiter, 'auto'> {
  return delimiter === 'auto' ? detectCsvDelimiter(text) : delimiter;
}

export function parseCsvRecords(
  text: string,
  delimiter: Exclude<CsvDelimiter, 'auto'> = ',',
): JsonRecord[] {
  return csv2json<JsonRecord>(text.replace(/^\uFEFF/, ''), {
    delimiter,
    // csv42 otherwise renames duplicate headers and silently ignores excess cells.
    fields(names) {
      const shapes = new Map<string, 'value' | 'array' | 'object'>();
      const fields = names.map((name, index) => {
        const path = parsePath(name);
        if (!path.length) throw new Error('Empty column');
        // A row is always an object. Numeric parts below it are array indices.
        path[0] = String(path[0]);
        for (const [i, part] of path.entries()) {
          if (!String(part).trim() || Object.hasOwn(Object.prototype, part)) {
            throw new Error('Invalid column path');
          }
          const prefix = JSON.stringify(path.slice(0, i + 1));
          const next = path[i + 1];
          const shape =
            next === undefined ? 'value' : typeof next === 'number' ? 'array' : 'object';
          const previous = shapes.get(prefix);
          if (previous && (shape === 'value' || shape !== previous)) {
            throw new Error('Duplicate or incompatible columns');
          }
          shapes.set(prefix, shape);
        }
        return {
          index,
          setValue: (record: JsonRecord, value: unknown) => setIn(record, path, value),
        };
      });
      return [
        ...fields,
        {
          index: names.length,
          setValue: () => {
            throw new Error('Extra column');
          },
        },
      ];
    },
    parseValue(value, quoted) {
      const parsed = parseValue(value, quoted);
      // The record key is chosen after parsing. Avoid losing digits before that choice.
      if (typeof parsed === 'number' && (/^-?0\d/.test(value) || isUnsafeNumber(parsed)))
        return value;
      return parsed;
    },
  }) as JsonRecord[];
}

export function parseJsonRecords(text: string): JsonRecord[] {
  const parsed = parseJsonWithSafeIntegers(text.replace(/^\uFEFF/, ''));
  if (!Array.isArray(parsed)) {
    throw new Error('JSON input must be an array of objects');
  }
  if (!parsed.every(isJsonRecord)) {
    throw new Error('JSON input must contain only objects');
  }
  return parsed;
}

export function inferSegmentSchema(records: JsonRecord[]): Record<string, unknown> {
  return inferSampleSchema(records, 'segment');
}

export function getValueAtPath(record: JsonRecord, path: string): unknown {
  return path ? readPath(record, path.split('.')) : undefined;
}

function readPath(record: JsonRecord, parts: string[]): unknown {
  let value: unknown = record;
  for (const part of parts) {
    if (!isJsonRecord(value) || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

// A usable record key must exist in every row, including the first one.
// The server splits paths on dots and cannot address literal dots in a JSON key.
export function collectFieldPaths(records: JsonRecord[]): string[] {
  const paths: string[] = [];
  const walk = (record: JsonRecord, prefix: string) => {
    for (const [key, value] of Object.entries(record)) {
      if (!key.trim() || key.includes('.')) continue;
      const path = prefix ? `${prefix}.${key}` : key;
      if (isJsonRecord(value)) walk(value, path);
      else if (serializeKeyCandidateValue(value) !== null) paths.push(path);
    }
  };
  if (records.length) walk(records[0], '');
  return paths.sort();
}

function analyzePath(records: JsonRecord[], path: string): KeyCandidateAnalysis | null {
  const parts = path.split('.');
  const distinct = new Set<string>();
  let sampleValue = '';
  let length = 0;
  for (const record of records) {
    const value = serializeKeyCandidateValue(readPath(record, parts));
    if (value === null) return null;
    if (distinct.size === 0) sampleValue = value;
    distinct.add(value);
    length += value.length;
  }
  const duplicateCount = records.length - distinct.size;
  const identifierWeight = getIdentifierHintWeight(path);
  return {
    path,
    score: scoreKeyCandidate(path, length / records.length, duplicateCount, identifierWeight),
    unique: duplicateCount === 0,
    duplicateCount,
    distinctCount: distinct.size,
    totalCount: records.length,
    identifierLike: identifierWeight > 0,
    sampleValue,
  };
}

export function analyzeKeyCandidates(records: JsonRecord[]): KeyCandidateAnalysis[] {
  const analyses: KeyCandidateAnalysis[] = [];
  for (const path of collectFieldPaths(records)) {
    const candidate = analyzePath(records, path);
    if (candidate) analyses.push(candidate);
  }

  return analyses.sort((left, right) => {
    if (left.unique !== right.unique) {
      return left.unique ? -1 : 1;
    }
    if (left.score !== right.score) {
      return right.score - left.score;
    }
    return left.path.localeCompare(right.path);
  });
}

export function collectKeyCandidates(records: JsonRecord[]): string[] {
  return analyzeKeyCandidates(records)
    .filter((candidate) => candidate.unique)
    .map((candidate) => candidate.path);
}

export function getPreferredKeyCandidate(
  candidates: KeyCandidateAnalysis[],
): KeyCandidateAnalysis | null {
  return candidates.find((candidate) => candidate.unique) ?? null;
}

export function collectScalarPathValues(
  records: JsonRecord[],
  path: string,
): ScalarPathValue[] | null {
  if (!path) return null;
  const parts = path.split('.');
  const values: ScalarPathValue[] = [];

  for (const [index, record] of records.entries()) {
    const candidate = serializeKeyCandidateValue(readPath(record, parts));
    if (candidate == null) {
      return null;
    }
    values.push({ rowNumber: index + 1, value: candidate });
  }

  return values;
}

export function getDuplicateGroups(records: JsonRecord[], path: string): DuplicateGroup[] {
  return analyzeDuplicateField(records, path)?.groups ?? [];
}

export function buildDuplicateReportRows(
  records: JsonRecord[],
  path: string,
): DuplicateReportRow[] {
  const analysis = analyzeDuplicateField(records, path);
  if (!analysis) {
    return [];
  }

  return analysis.values
    .filter((entry) => analysis.groupMap.has(entry.value))
    .map((entry) => ({
      duplicateField: path,
      duplicateValue: entry.value,
      occurrenceCount: analysis.groupMap.get(entry.value)?.count ?? 0,
      rowNumber: entry.rowNumber,
      recordJson: JSON.stringify(records[entry.rowNumber - 1] ?? {}),
    }));
}

export function createDuplicateReportCsv(records: JsonRecord[], path: string): string {
  const rows = buildDuplicateReportRows(records, path);
  if (rows.length === 0) {
    return '';
  }

  return json2csv(rows);
}

export function flattenSchemaFields(
  schema: Record<string, unknown>,
  includeKey?: (key: string) => boolean,
): SchemaFieldDescriptor[] {
  const fields: SchemaFieldDescriptor[] = [];
  const root = getSchemaRoot(schema);

  const walk = (node: Record<string, unknown>, path: string, required: boolean) => {
    const typeInfo = getSchemaType(node.type);
    const properties = isJsonRecord(node.properties) ? node.properties : null;

    if (properties) {
      const requiredFields = Array.isArray(node.required)
        ? new Set(node.required.filter((v): v is string => typeof v === 'string'))
        : new Set<string>();
      for (const [key, child] of Object.entries(properties)) {
        if (!isJsonRecord(child) || (includeKey && !includeKey(key))) continue;
        const nextPath = path ? `${path}.${key}` : key;
        walk(child, nextPath, requiredFields.has(key));
      }
      return;
    }

    if (path) {
      fields.push({
        path,
        type: typeInfo.type,
        required,
        nullable: typeInfo.nullable,
      });
    }
  };

  walk(root, '', true);
  return fields;
}

function getSchemaRoot(schema: Record<string, unknown>): Record<string, unknown> {
  if (schema.type === 'array' && isJsonRecord(schema.items)) {
    return schema.items;
  }
  return schema;
}

function getSchemaType(typeValue: unknown): { type: string; nullable: boolean } {
  if (Array.isArray(typeValue)) {
    const types = typeValue.filter((value): value is string => typeof value === 'string');
    return {
      type: types.filter((value) => value !== 'null').join(' | ') || 'unknown',
      nullable: types.includes('null'),
    };
  }
  if (typeof typeValue === 'string') {
    return { type: typeValue, nullable: typeValue === 'null' };
  }
  return { type: 'unknown', nullable: false };
}

export function formatPreviewValue(value: unknown): string {
  if (value == null) return '-';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return JSON.stringify(value);
}

export function serializeKeyCandidateValue(value: unknown): string | null {
  if (typeof value === 'string') {
    // ExtractRecordKey rejects blank strings but preserves the original value.
    return value.trim().length > 0 ? value : null;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return null;
}

function analyzeDuplicateField(
  records: JsonRecord[],
  path: string,
): {
  values: ScalarPathValue[];
  groups: DuplicateGroup[];
  groupMap: Map<string, DuplicateGroup>;
} | null {
  const values = collectScalarPathValues(records, path);
  if (!values) {
    return null;
  }

  const rowMap = new Map<string, number[]>();
  for (const entry of values) {
    const rows = rowMap.get(entry.value) ?? [];
    rows.push(entry.rowNumber);
    rowMap.set(entry.value, rows);
  }

  const groups = [...rowMap.entries()]
    .filter(([, rowNumbers]) => rowNumbers.length > 1)
    .map(([value, rowNumbers]) => ({
      value,
      count: rowNumbers.length,
      rowNumbers,
    }))
    .sort((left, right) => {
      if (left.count !== right.count) {
        return right.count - left.count;
      }
      return left.value.localeCompare(right.value);
    });

  return {
    values,
    groups,
    groupMap: new Map(groups.map((group) => [group.value, group])),
  };
}

function getIdentifierHintWeight(path: string): number {
  const parts = path.toLowerCase().split('.');
  const last = parts.at(-1) ?? '';

  if (
    ['id', 'key', 'uuid', 'uid', 'rbd', 'rut'].includes(last) ||
    last.endsWith('_id') ||
    last.endsWith('_key')
  ) {
    return 180;
  }

  if (
    ['code', 'codigo', 'cod', 'slug', 'folio', 'identifier', 'identificador'].includes(last) ||
    last.endsWith('_code') ||
    last.endsWith('_codigo')
  ) {
    return 110;
  }

  return 0;
}

function scoreKeyCandidate(
  path: string,
  averageLength: number,
  duplicateCount: number,
  identifierWeight: number,
): number {
  const depth = path.split('.').length - 1;

  let score = duplicateCount === 0 ? 1000 : Math.max(0, 400 - duplicateCount * 25);
  score += identifierWeight;
  score += Math.max(0, 30 - depth * 8);

  if (averageLength <= 24) {
    score += 20;
  } else if (averageLength <= 48) {
    score += 10;
  } else if (averageLength > 96) {
    score -= 20;
  }

  return score;
}
