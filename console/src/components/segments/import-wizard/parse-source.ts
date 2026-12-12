import {
  analyzeKeyCandidates,
  getPreferredKeyCandidate,
  inferSegmentSchema,
  parseCsvRecords,
  parseJsonRecords,
  resolveCsvDelimiter,
} from '../segment-data-utils';

import type { ImportState } from './import-types';
import type { ImportSegmentDataRequest } from '@/api/segments';

export type ImportSource = Pick<ImportState, 'sourceType' | 'rawData' | 'csvDelimiter'>;
type Analysis = Pick<
  ImportState,
  'records' | 'schema' | 'keyCandidates' | 'recordKeyPath' | 'duplicateReportPath'
>;
export type ParseResult =
  | { analysis: Analysis }
  | {
      error:
        'invalidCsv' | 'invalidJson' | 'unsafeNumber' | 'tooLarge' | 'noRecords' | 'processing';
    };

// The server limits the UTF-8 JSON request, not the original file.
export function tooLarge(payload: ImportSegmentDataRequest) {
  return new TextEncoder().encode(JSON.stringify(payload)).byteLength > 1 << 20;
}

export function prepareSegmentImport({
  sourceType,
  rawData,
  csvDelimiter,
}: ImportSource): ParseResult {
  let records: ImportState['records'];
  try {
    records =
      sourceType === 'csv'
        ? parseCsvRecords(rawData, resolveCsvDelimiter(rawData, csvDelimiter))
        : parseJsonRecords(rawData);
  } catch (error) {
    if (sourceType === 'csv') return { error: 'invalidCsv' };
    return { error: error instanceof RangeError ? 'unsafeNumber' : 'invalidJson' };
  }
  if (!records.length) return { error: 'noRecords' };
  if (tooLarge({ mode: 'replace', schema: {}, records, sourceType, recordKeyPath: '' })) {
    return { error: 'tooLarge' };
  }
  const schema = inferSegmentSchema(records);
  const keyCandidates = analyzeKeyCandidates(records);
  return {
    analysis: {
      records,
      schema,
      keyCandidates,
      recordKeyPath: getPreferredKeyCandidate(keyCandidates)?.path ?? '',
      duplicateReportPath: keyCandidates.find((candidate) => !candidate.unique)?.path ?? '',
    },
  };
}
