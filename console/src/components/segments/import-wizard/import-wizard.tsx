import { Download, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  createDuplicateReportCsv,
  flattenSchemaFields,
  getDuplicateGroups,
  getValueAtPath,
  resolveCsvDelimiter,
  serializeKeyCandidateValue,
  type CsvDelimiter,
  type DuplicateGroup,
  type KeyCandidateAnalysis,
} from '../segment-data-utils';

import { initialImportState, type ImportState } from './import-types';
import { prepareSegmentImport, tooLarge, type ParseResult } from './parse-source';

import type { ImportSegmentDataRequest } from '@/api/segments';

import { PermissionButton } from '@/components/shared/permission-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useGlobalLoadingModal } from '@/hooks/use-global-loading';
import { getVisibleErrorMessage } from '@/lib/display-error';
import { useImportSegmentData } from '@/mutations/segment-mutations';

interface ImportWizardProps {
  segmentKey: string;
  expectedUpdatedAt: string;
  onClose: () => void;
  onImported?: () => void;
}

const CSV_DELIMITER_OPTIONS = [
  { labelKey: 'import.delimiters.auto', value: 'auto' },
  { labelKey: 'import.delimiters.comma', value: ',' },
  { labelKey: 'import.delimiters.semicolon', value: ';' },
  { labelKey: 'import.delimiters.tab', value: '\t' },
  { labelKey: 'import.delimiters.pipe', value: '|' },
] as const;

// Avoid starting a worker for small pasted samples.
const WORKER_THRESHOLD = 64 * 1024;

interface StepProps {
  state: ImportState;
  update: (patch: Partial<ImportState>) => void;
}

export function ImportWizard({
  segmentKey,
  expectedUpdatedAt,
  onClose,
  onImported,
}: ImportWizardProps) {
  const { t } = useTranslation('segments');
  const [state, setState] = useState(initialImportState);
  const update = (patch: Partial<typeof state>) =>
    setState((current) => ({ ...current, ...patch }));

  if (state.step === 'results' && state.result) {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-semibold">{t('import.resultsTitle')}</h2>
        <div className="rounded-md border bg-muted/20 p-4">
          <p>{t('import.inserted', { count: state.result.inserted })}</p>
          {state.result.datasetVersion ? (
            <details className="mt-2 text-sm text-muted-foreground">
              <summary className="cursor-pointer">{t('import.datasetVersion')}</summary>
              <code className="block break-all py-1">{state.result.datasetVersion}</code>
            </details>
          ) : null}
        </div>
        <div className="flex justify-end">
          <Button onClick={onClose}>{t('actions.close', { ns: 'common' })}</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {state.step === 'upload' ? <UploadStep state={state} update={update} /> : null}
      {state.step === 'key' ? (
        <KeyStep state={state} update={update} segmentKey={segmentKey} />
      ) : null}
      {state.step === 'schema' && state.schema ? (
        <SchemaStep state={state} update={update} />
      ) : null}
      {state.step === 'confirm' ? (
        <ConfirmStep
          state={state}
          update={update}
          segmentKey={segmentKey}
          expectedUpdatedAt={expectedUpdatedAt}
          onImported={onImported}
        />
      ) : null}
    </div>
  );
}

function useSourceParser({ state, update }: StepProps) {
  const { t } = useTranslation('segments');
  const [isParsing, setIsParsing] = useState(false);
  const workerRef = useRef<Worker | null>(null);
  const { sourceType, rawData, csvDelimiter } = state;

  const stop = () => {
    workerRef.current?.terminate();
    workerRef.current = null;
  };
  useEffect(() => stop, []);

  const cancel = () => {
    stop();
    setIsParsing(false);
  };

  const finish = (result: ParseResult) => {
    cancel();
    if ('error' in result) {
      const parseError =
        result.error === 'invalidCsv'
          ? formatCsvParseError(csvDelimiter, rawData, t)
          : t(`import.errors.${result.error}`);
      update({ parseError });
    } else {
      update({ step: 'key', ...result.analysis, parseError: null });
    }
  };

  const parseSource = () => {
    if (isParsing || workerRef.current) return;
    const source = { sourceType, rawData, csvDelimiter };
    try {
      if (rawData.length < WORKER_THRESHOLD) {
        finish(prepareSegmentImport(source));
        return;
      }

      const worker = new Worker(
        new URL('../../../workers/segment-import.worker.ts', import.meta.url),
        {
          type: 'module',
        },
      );
      workerRef.current = worker;
      setIsParsing(true);
      update({ parseError: null });
      const fail = () => {
        if (workerRef.current === worker) finish({ error: 'processing' });
      };
      worker.onerror = (event) => {
        event.preventDefault();
        fail();
      };
      worker.onmessageerror = fail;
      worker.onmessage = ({ data }: MessageEvent<string>) => {
        if (workerRef.current !== worker) return;
        try {
          finish(JSON.parse(data) as ParseResult);
        } catch {
          fail();
        }
      };
      worker.postMessage(source);
    } catch {
      finish({ error: 'processing' });
    }
  };

  return { isParsing, parseSource, cancel };
}

function ImportSourceOptions({ state, update, busy }: StepProps & { busy: boolean }) {
  const { t } = useTranslation('segments');
  const handleSourceTypeChange = (value: 'csv' | 'json') => {
    update({
      ...initialImportState(),
      sourceType: value,
      csvDelimiter: value === 'csv' ? state.csvDelimiter : 'auto',
    });
  };

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="segment-source">{t('import.sourceType')}</Label>
        <Select disabled={busy} value={state.sourceType} onValueChange={handleSourceTypeChange}>
          <SelectTrigger id="segment-source" className="max-w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="csv">CSV</SelectItem>
            <SelectItem value="json">JSON</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {state.sourceType === 'csv' ? (
        <div className="space-y-2">
          <Label htmlFor="segment-delimiter">{t('import.delimiter')}</Label>
          <Select
            disabled={busy}
            value={state.csvDelimiter}
            onValueChange={(value: CsvDelimiter) =>
              update({ csvDelimiter: value, parseError: null })
            }
          >
            <SelectTrigger id="segment-delimiter" className="max-w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CSV_DELIMITER_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {t(option.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
    </>
  );
}

function UploadStep({ state, update }: StepProps) {
  const { t } = useTranslation('segments');
  const { isParsing, parseSource, cancel } = useSourceParser({ state, update });
  const [reading, setReading] = useState(false);
  const busy = isParsing || reading;
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">{t('import.uploadTitle')}</h2>
      <ImportSourceOptions state={state} update={update} busy={busy} />

      <FilePicker
        disabled={busy}
        onReading={setReading}
        onError={() =>
          update({ rawData: '', fileName: '', parseError: t('import.errors.fileRead') })
        }
        sourceType={state.sourceType}
        fileName={state.fileName}
        onLoaded={(rawData, fileName) => update({ rawData, fileName, parseError: null })}
      />

      <div className="space-y-2">
        <Label htmlFor="segment-paste">{t('import.paste')}</Label>
        <textarea
          id="segment-paste"
          disabled={busy}
          value={state.rawData}
          onChange={(event) =>
            update({ rawData: event.target.value, fileName: '', parseError: null })
          }
          rows={10}
          className="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"
          placeholder={getSourcePlaceholder(state.sourceType, state.csvDelimiter)}
        />
      </div>

      {state.parseError ? (
        <p role="alert" className="text-destructive text-sm">
          {state.parseError}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {busy && (
          <p role="status">
            {t('import.processingTitle')}. {t('import.processingDescription')}
          </p>
        )}
        {isParsing ? (
          <Button variant="outline" onClick={cancel}>
            {t('actions.cancel', { ns: 'common' })}
          </Button>
        ) : (
          <Button onClick={parseSource} disabled={busy || !state.rawData.trim()}>
            {t('import.next')}
          </Button>
        )}
      </div>
    </div>
  );
}

function KeyStep({ state, update, segmentKey }: StepProps & { segmentKey: string }) {
  const { t } = useTranslation('segments');
  const duplicateKeyCandidates = useMemo(
    () => state.keyCandidates.filter((candidate) => !candidate.unique),
    [state.keyCandidates],
  );
  const selectedCandidate = state.keyCandidates.find(
    (candidate) => candidate.path === state.recordKeyPath,
  );
  const selectedDuplicateGroups = useMemo(
    () =>
      state.duplicateReportPath ? getDuplicateGroups(state.records, state.duplicateReportPath) : [],
    [state.records, state.duplicateReportPath],
  );
  const selectedDuplicateValues = useMemo(
    () => new Set(selectedDuplicateGroups.map((group) => group.value)),
    [selectedDuplicateGroups],
  );

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">{t('import.keyTitle')}</h2>
      <KeySelector state={state} update={update} />
      {selectedCandidate ? <KeyCandidateCard candidate={selectedCandidate} /> : null}

      {duplicateKeyCandidates.length > 0 ? (
        <DuplicateReport
          segmentKey={segmentKey}
          state={state}
          update={update}
          candidates={duplicateKeyCandidates}
          groups={selectedDuplicateGroups}
        />
      ) : null}

      <PreviewTable
        records={state.records}
        duplicateHighlightPath={state.duplicateReportPath}
        duplicateHighlightValues={selectedDuplicateValues}
      />

      <div className="flex flex-wrap justify-between gap-2">
        <Button
          variant="outline"
          onClick={() =>
            update({
              ...initialImportState(),
              sourceType: state.sourceType,
              rawData: state.rawData,
              fileName: state.fileName,
              csvDelimiter: state.csvDelimiter,
            })
          }
        >
          {t('import.back')}
        </Button>
        <Button
          onClick={() => update({ step: 'schema' })}
          disabled={!state.recordKeyPath || !selectedCandidate?.unique}
        >
          {t('import.next')}
        </Button>
      </div>
    </div>
  );
}

function KeySelector({ state, update }: StepProps) {
  const { t } = useTranslation('segments');
  const uniqueKeyCandidates = useMemo(
    () => state.keyCandidates.filter((candidate) => candidate.unique),
    [state.keyCandidates],
  );

  return (
    <div className="space-y-2">
      <Label htmlFor="segment-record-key">{t('import.keyField')}</Label>
      <Select
        value={state.recordKeyPath}
        onValueChange={(value) => update({ recordKeyPath: value })}
      >
        <SelectTrigger id="segment-record-key" disabled={!uniqueKeyCandidates.length}>
          <SelectValue placeholder={t('import.selectKey')} />
        </SelectTrigger>
        <SelectContent>
          {uniqueKeyCandidates.map((candidate) => (
            <SelectItem key={candidate.path} value={candidate.path}>
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate">{candidate.path}</span>
                {candidate.identifierLike ? (
                  <Badge variant="success" className="shrink-0">
                    {t('import.recommended')}
                  </Badge>
                ) : null}
              </div>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {uniqueKeyCandidates.length === 0 ? (
        <p role="alert" className="text-destructive text-sm">
          {t(
            state.keyCandidates.length
              ? 'import.errors.noUniqueKeyCandidates'
              : 'import.errors.noKeyCandidates',
          )}
        </p>
      ) : null}
      {uniqueKeyCandidates.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          {t('import.keySuggestions', {
            count: uniqueKeyCandidates.length,
            analyzed: state.keyCandidates.length,
          })}
        </p>
      ) : null}
    </div>
  );
}

function DuplicateReport({
  state,
  update,
  segmentKey,
  candidates,
  groups,
}: StepProps & {
  segmentKey: string;
  candidates: KeyCandidateAnalysis[];
  groups: DuplicateGroup[];
}) {
  const { t } = useTranslation('segments');
  const selected = candidates.find((candidate) => candidate.path === state.duplicateReportPath);

  const handleDownloadDuplicateReport = () => {
    if (!state.duplicateReportPath) return;

    const csv = createDuplicateReportCsv(state.records, state.duplicateReportPath);
    if (!csv) {
      toast.error(t('import.errors.noDuplicateValuesForReport'));
      return;
    }

    downloadCsv(
      csv,
      buildDuplicateReportFileName(segmentKey, state.fileName, state.duplicateReportPath),
    );
  };

  return (
    <div className="space-y-4 rounded-md border bg-muted/20 p-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-sm font-medium">{t('import.excludedTitle')}</p>
          <Label htmlFor="segment-duplicate">{t('import.duplicateField')}</Label>
          <Select
            value={state.duplicateReportPath}
            onValueChange={(value) => update({ duplicateReportPath: value })}
          >
            <SelectTrigger id="segment-duplicate">
              <SelectValue placeholder={t('import.selectDuplicateField')} />
            </SelectTrigger>
            <SelectContent>
              {candidates.map((candidate) => (
                <SelectItem key={candidate.path} value={candidate.path}>
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate">{candidate.path}</span>
                    <span className="text-muted-foreground text-xs">
                      {t('import.duplicateSummary', { count: candidate.duplicateCount })}
                    </span>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-auto min-h-10 whitespace-normal"
          onClick={handleDownloadDuplicateReport}
          disabled={!selected || groups.length === 0}
        >
          <Download className="mr-2 h-4 w-4" />
          {t('import.downloadDuplicateReport')}
        </Button>
      </div>

      {selected ? <KeyCandidateCard candidate={selected} /> : null}

      {groups.length > 0 ? <DuplicateValues groups={groups} /> : null}
    </div>
  );
}

function DuplicateValues({ groups }: { groups: DuplicateGroup[] }) {
  const { t } = useTranslation('segments');

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{t('import.duplicateValuesTitle')}</p>
      <div className="flex flex-wrap gap-2">
        {groups.slice(0, 8).map((group) => (
          <div key={group.value} className="rounded-md border bg-background px-3 py-2 text-xs">
            <p className="max-w-full break-all font-mono">{group.value}</p>
            <p className="text-muted-foreground">
              {t('import.rowsSummary', {
                count: group.count,
                rows: formatRowNumbers(group.rowNumbers),
              })}
            </p>
          </div>
        ))}
      </div>
      {groups.length > 8 ? (
        <p className="text-muted-foreground text-xs">
          {t('import.moreDuplicateValues', {
            count: groups.length - 8,
          })}
        </p>
      ) : null}
      <p className="text-muted-foreground text-xs">{t('import.duplicatePreviewHint')}</p>
    </div>
  );
}

function SchemaStep({ state, update }: StepProps) {
  const { t } = useTranslation('segments');
  const schemaFields = useMemo(
    () => (state.schema ? flattenSchemaFields(state.schema) : []),
    [state.schema],
  );

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">{t('import.schemaTitle')}</h2>
      <div className="max-w-full overflow-x-auto rounded-md border">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/50">
              <th className="px-4 py-3 text-left font-medium">{t('schema.path')}</th>
              <th className="px-4 py-3 text-left font-medium">{t('schema.type')}</th>
            </tr>
          </thead>
          <tbody>
            {schemaFields.map((field) => (
              <tr key={field.path} className="border-b last:border-0">
                <td className="px-4 py-3 font-mono text-xs break-all">{field.path}</td>
                <td className="px-4 py-3">{field.type}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <pre className="max-h-72 overflow-auto rounded-md border bg-muted/20 p-4 text-xs">
        {JSON.stringify(state.schema, null, 2)}
      </pre>

      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="outline" onClick={() => update({ step: 'key' })}>
          {t('import.back')}
        </Button>
        <Button onClick={() => update({ step: 'confirm' })}>{t('import.next')}</Button>
      </div>
    </div>
  );
}

function ConfirmStep({
  state,
  update,
  segmentKey,
  expectedUpdatedAt,
  onImported,
}: StepProps & Omit<ImportWizardProps, 'onClose'>) {
  const { t } = useTranslation('segments');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const importData = useImportSegmentData(segmentKey);
  const selectedCandidate = state.keyCandidates.find(
    (candidate) => candidate.path === state.recordKeyPath,
  );
  useGlobalLoadingModal(importData.isPending, {
    title: t('import.importingTitle'),
    description: t('import.importingDescription'),
  });

  const handleImport = () => {
    if (!state.schema || !selectedCandidate?.unique || importData.isPending) return;
    const payload: ImportSegmentDataRequest = {
      expectedUpdatedAt,
      mode: 'replace',
      sourceType: state.sourceType,
      recordKeyPath: selectedCandidate.path,
      schema: state.schema,
      records: state.records,
    };
    if (tooLarge(payload)) {
      setSubmitError(t('import.errors.tooLarge'));
      return;
    }
    setSubmitError(null);
    importData.mutate(payload, {
      onSuccess: (result) => {
        onImported?.();
        update({ step: 'results', result });
      },
      onError: (error) => setSubmitError(getVisibleErrorMessage(error, t('import.error'))),
    });
  };

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">{t('import.confirmTitle')}</h2>
      <div className="break-words rounded-md border bg-muted/20 p-4 text-sm">
        <p>{t('import.summaryRecords', { count: state.records.length })}</p>
        <p>{t('import.summaryKey', { key: state.recordKeyPath })}</p>
        <p>{t('import.summarySource', { source: state.sourceType.toUpperCase() })}</p>
      </div>

      <p className="break-words text-sm font-medium">
        {t('import.replaceWarning', { segment: segmentKey })}
      </p>
      {submitError ? (
        <p role="alert" className="break-words text-sm text-destructive">
          {submitError}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-between gap-2">
        <Button
          variant="outline"
          disabled={importData.isPending}
          onClick={() => {
            setSubmitError(null);
            update({ step: 'schema' });
          }}
        >
          {t('import.back')}
        </Button>
        <PermissionButton
          permission="segments.write"
          onClick={handleImport}
          disabled={importData.isPending}
        >
          {importData.isPending ? t('import.importing') : t('import.startImport')}
        </PermissionButton>
      </div>
    </div>
  );
}

function FilePicker({
  disabled,
  fileName,
  sourceType,
  onLoaded,
  onError,
  onReading,
}: {
  disabled: boolean;
  onError: () => void;
  onReading: (active: boolean) => void;
  fileName: string;
  sourceType: 'csv' | 'json';
  onLoaded: (value: string, fileName: string) => void;
}) {
  const { t } = useTranslation('segments');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const readerRef = useRef<FileReader | null>(null);
  useEffect(
    () => () => {
      const reader = readerRef.current;
      if (!reader) return;
      reader.onloadend = null;
      reader.abort();
    },
    [],
  );

  return (
    <div className="space-y-3 rounded-lg border border-dashed bg-muted/20 p-4">
      <input
        ref={inputRef}
        hidden
        aria-label={t('import.chooseFile')}
        type="file"
        disabled={disabled}
        accept={sourceType === 'csv' ? '.csv,.tsv,.txt' : '.json'}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          event.target.value = '';
          onReading(true);
          const reader = new FileReader();
          readerRef.current = reader;
          reader.onerror = onError;
          reader.onloadend = () => {
            readerRef.current = null;
            onReading(false);
          };
          reader.onload = (loadEvent) => {
            const text = loadEvent.target?.result;
            if (typeof text === 'string') onLoaded(text, file.name);
          };
          reader.readAsText(file);
        }}
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <p className="text-sm font-medium">{t('import.fileTitle')}</p>
          <p className="text-muted-foreground text-xs">
            {sourceType === 'csv' ? t('import.fileHelpCsv') : t('import.fileHelpJson')}
          </p>
          <p className="break-all text-xs font-mono text-muted-foreground">
            {fileName ? t('import.selectedFile', { name: fileName }) : t('import.noFileSelected')}
          </p>
        </div>
        <Button
          disabled={disabled}
          type="button"
          variant="outline"
          onClick={() => inputRef.current?.click()}
        >
          <Upload className="mr-2 h-4 w-4" />
          {fileName ? t('import.replaceFile') : t('import.chooseFile')}
        </Button>
      </div>
    </div>
  );
}

function getSourcePlaceholder(sourceType: 'csv' | 'json', delimiter: CsvDelimiter): string {
  if (sourceType === 'json') {
    return '[{"key":"u_1","name":"Ada","score":10}]';
  }

  const resolvedDelimiter = delimiter === 'auto' ? ',' : delimiter;
  const visibleDelimiter = resolvedDelimiter === '\t' ? '\t' : resolvedDelimiter;
  return `key${visibleDelimiter}name${visibleDelimiter}score\nu_1${visibleDelimiter}Ada${visibleDelimiter}10`;
}

function formatCsvParseError(
  selectedDelimiter: CsvDelimiter,
  rawData: string,
  t: ReturnType<typeof useTranslation<'segments'>>['t'],
): string {
  const fallback = t('import.errors.invalidCsv');
  const detectedDelimiter = resolveCsvDelimiter(rawData, 'auto');

  if (selectedDelimiter === 'auto') {
    return fallback;
  }

  if (detectedDelimiter !== selectedDelimiter) {
    return t('import.errors.invalidDelimiter', {
      current: formatDelimiterLabel(selectedDelimiter),
      suggested: formatDelimiterLabel(detectedDelimiter),
      defaultValue: fallback,
    });
  }

  return fallback;
}

function formatDelimiterLabel(delimiter: Exclude<CsvDelimiter, 'auto'>): string {
  if (delimiter === '\t') {
    return 'tab';
  }

  return delimiter;
}

function PreviewTable({
  records,
  duplicateHighlightPath,
  duplicateHighlightValues,
}: {
  records: Record<string, unknown>[];
  duplicateHighlightPath?: string;
  duplicateHighlightValues?: ReadonlySet<string>;
}) {
  const preview = records.slice(0, 5);
  const columns = Object.keys(preview[0] ?? {});

  return (
    <div className="max-w-full overflow-x-auto rounded-md border">
      <table className="w-max min-w-full text-xs">
        <thead>
          <tr className="border-b bg-muted/50">
            {columns.map((column) => (
              <th key={column} className="px-3 py-2 text-left font-medium whitespace-nowrap">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {preview.map((record, index) => (
            <tr
              key={index}
              className={
                isHighlightedDuplicate(record, duplicateHighlightPath, duplicateHighlightValues)
                  ? 'border-b bg-warning/10 last:border-0'
                  : 'border-b last:border-0'
              }
            >
              {columns.map((column) => (
                <td key={column} className="max-w-[180px] break-words px-3 py-2 align-top">
                  {typeof record[column] === 'object'
                    ? JSON.stringify(record[column])
                    : String(record[column] ?? '')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KeyCandidateCard({ candidate }: { candidate: KeyCandidateAnalysis }) {
  const { t } = useTranslation('segments');

  return (
    <div className="space-y-3 rounded-md border bg-muted/20 p-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-mono text-sm">{candidate.path}</p>
        {candidate.unique ? (
          <Badge variant="success">{t('import.unique')}</Badge>
        ) : (
          <Badge variant="warning">{t('import.notUnique')}</Badge>
        )}
        {candidate.unique && candidate.identifierLike ? (
          <Badge variant="secondary">{t('import.recommended')}</Badge>
        ) : null}
      </div>
      <div className="grid gap-3 text-xs text-muted-foreground sm:grid-cols-3">
        <p>
          {t('import.distinctSummary', {
            count: candidate.distinctCount,
            total: candidate.totalCount,
          })}
        </p>
        <p>{t('import.duplicateSummary', { count: candidate.duplicateCount })}</p>
        <p>{t('import.sampleValue', { value: candidate.sampleValue || '-' })}</p>
      </div>
    </div>
  );
}

function isHighlightedDuplicate(
  record: Record<string, unknown>,
  path?: string,
  duplicateValues?: ReadonlySet<string>,
): boolean {
  if (!path || !duplicateValues || duplicateValues.size === 0) {
    return false;
  }

  const value = serializeKeyCandidateValue(getValueAtPath(record, path));
  return value != null && duplicateValues.has(value);
}

function formatRowNumbers(rowNumbers: number[]): string {
  const preview = rowNumbers.slice(0, 8).join(', ');
  return rowNumbers.length > 8 ? `${preview}, ...` : preview;
}

function downloadCsv(csv: string, fileName: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}

function buildDuplicateReportFileName(segmentKey: string, fileName: string, path: string): string {
  const baseName = sanitizeFilePart(fileName.replace(/\.[^.]+$/, '') || segmentKey || 'segment');
  const fieldName = sanitizeFilePart(path || 'field');

  return `${baseName}_${fieldName}_duplicates.csv`;
}

function sanitizeFilePart(value: string): string {
  return (
    value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase() || 'segment'
  );
}
