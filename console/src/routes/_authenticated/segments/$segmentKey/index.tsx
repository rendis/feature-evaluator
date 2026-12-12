import { keepPreviousData, useQuery, useSuspenseQueries } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, Database, FileJson, Pencil, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import type { ListSegmentRecordsParams } from '@/api/segments';
import type { Segment } from '@/api/types';

import { ImportWizard } from '@/components/segments/import-wizard/import-wizard';
import { SegmentForm } from '@/components/segments/segment-form';
import { SegmentRecordTable } from '@/components/segments/segment-record-table';
import { SegmentSchemaPanel } from '@/components/segments/segment-schema-panel';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { EmptyState } from '@/components/shared/empty-state';
import { ApiErrorState } from '@/components/shared/error-state';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { PermissionButton } from '@/components/shared/permission-button';
import { Button } from '@/components/ui/button';
import { useDebounce } from '@/hooks/use-debounce';
import { usePermissions } from '@/hooks/use-permissions';
import { getVisibleErrorMessage } from '@/lib/display-error';
import { useDeleteSegment } from '@/mutations/segment-mutations';
import { segmentQueries } from '@/queries/segment-queries';

export const Route = createFileRoute('/_authenticated/segments/$segmentKey/')({
  component: SegmentDetailPage,
  pendingComponent: () => <LoadingSkeleton rows={8} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function SegmentImportView({
  onClose,
  onImported,
  segment,
}: {
  onClose: () => void;
  onImported: () => void;
  segment: Segment;
}) {
  const { t } = useTranslation('segments');

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('actions.back', { ns: 'common' })}
          onClick={onClose}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <h1 className="text-2xl font-bold">{t('import.title')}</h1>
      </div>
      <div className="mx-auto max-w-4xl">
        <ImportWizard
          segmentKey={segment.key}
          expectedUpdatedAt={segment.updatedAt}
          onClose={onClose}
          onImported={onImported}
        />
      </div>
    </div>
  );
}

function SegmentDetailPage() {
  const { segmentKey } = Route.useParams();
  return <SegmentDetail key={segmentKey} segmentKey={segmentKey} />;
}

function SegmentDetail({ segmentKey }: { segmentKey: string }) {
  const { can } = usePermissions();
  const canWrite = can('segments.write');
  const { t } = useTranslation('segments');
  // Keep the revision visible when the editor opened, even after a background refresh.
  const [activeEditor, setEditor] = useState<{
    action: 'edit' | 'delete' | 'import';
    segment: Segment;
  } | null>(null);
  const editor = canWrite ? activeEditor : null;
  const close = () => setEditor(null);
  const [activeTab, setActiveTab] = useState<'schema' | 'data'>('schema');
  const [recordParams, setRecordParams] = useState<ListSegmentRecordsParams>({
    page: 1,
    pageSize: 20,
  });

  const [{ data: segment }, { data: schemaData }] = useSuspenseQueries({
    queries: [segmentQueries.detail(segmentKey), segmentQueries.schema(segmentKey)],
  });
  const showData = segment.recordCount > 0 && activeTab === 'data';

  if (editor?.action === 'import') {
    return (
      <SegmentImportView
        segment={editor.segment}
        onClose={close}
        onImported={() => setRecordParams({ page: 1, pageSize: 20 })}
      />
    );
  }

  return (
    <div className="min-w-0 space-y-8">
      <SegmentDetailHeader
        segment={segment}
        onEdit={() => setEditor({ action: 'edit', segment })}
        onDelete={() => setEditor({ action: 'delete', segment })}
        onImport={() => setEditor({ action: 'import', segment })}
      />

      <div className="flex gap-2 border-b">
        <TabButton
          active={activeTab === 'schema'}
          icon={<FileJson className="h-4 w-4" />}
          label={t('schema.title')}
          onClick={() => setActiveTab('schema')}
        />
        <TabButton
          active={activeTab === 'data'}
          icon={<Database className="h-4 w-4" />}
          label={t('data.title')}
          onClick={() => setActiveTab('data')}
        />
      </div>

      {segment.recordCount === 0 ? (
        <EmptyState
          title={t('data.empty')}
          description={canWrite ? t('data.importHint') : undefined}
        />
      ) : null}

      {segment.recordCount > 0 && activeTab === 'schema' ? (
        <SegmentSchemaPanel schemaData={schemaData} />
      ) : null}

      {showData && (
        <SegmentRecords
          segmentKey={segmentKey}
          previewFields={schemaData.previewFields}
          params={recordParams}
          onChange={setRecordParams}
        />
      )}

      {editor?.action === 'delete' && (
        <SegmentDeleteDialog segment={editor.segment} onOpenChange={close} />
      )}
      {editor?.action === 'edit' && (
        <SegmentForm segment={editor.segment} open onOpenChange={close} />
      )}
    </div>
  );
}

function SegmentRecords({
  segmentKey,
  previewFields,
  params,
  onChange,
}: {
  segmentKey: string;
  previewFields: string[];
  params: ListSegmentRecordsParams;
  onChange: (params: ListSegmentRecordsParams) => void;
}) {
  const query = useDebounce(params.q, 250);
  const searching = query !== params.q;
  const records = useQuery({
    ...segmentQueries.records(segmentKey, { ...params, q: query }),
    enabled: !searching,
    placeholderData: keepPreviousData,
  });

  if (records.error) {
    return <ApiErrorState error={records.error} onRetry={() => void records.refetch()} />;
  }

  return (
    <SegmentRecordTable
      data={records.data}
      isLoading={records.isLoading}
      isFetching={records.isFetching || searching}
      previewFields={previewFields}
      query={params.q ?? ''}
      onQueryChange={(q) => onChange({ ...params, q, page: 1 })}
      onPageChange={(page) => onChange({ ...params, page })}
    />
  );
}

function SegmentDeleteDialog({
  segment,
  onOpenChange,
}: {
  segment: Segment;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('segments');
  const navigate = useNavigate();
  const deleteSegment = useDeleteSegment();

  const handleDelete = () => {
    if (deleteSegment.isPending) return;
    deleteSegment.mutate(segment, {
      onSuccess: () => {
        toast.success(t('delete.success'));
        void navigate({ to: '/segments' });
      },
      onError: (error) => toast.error(getVisibleErrorMessage(error, t('delete.error'))),
    });
  };

  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      title={t('delete.title')}
      description={t('delete.description', { key: segment.key })}
      variant="destructive"
      onConfirm={handleDelete}
      loading={deleteSegment.isPending}
    />
  );
}

function SegmentDetailHeader({
  segment,
  onEdit,
  onDelete,
  onImport,
}: {
  segment: Segment;
  onEdit: () => void;
  onDelete: () => void;
  onImport: () => void;
}) {
  const { t } = useTranslation('segments');
  const navigate = useNavigate();

  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('actions.back', { ns: 'common' })}
          onClick={() => navigate({ to: '/segments' })}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0 break-words">
          <h1 className="text-2xl font-bold">{segment.name}</h1>
          <p className="text-muted-foreground font-mono text-sm">{segment.key}</p>
          <p className="text-muted-foreground text-sm">
            {t('data.recordCountLabel', { count: segment.recordCount })}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <PermissionButton
          permission="segments.write"
          variant="outline"
          size="sm"
          onClick={onImport}
        >
          <Upload className="mr-1 h-3 w-3" />
          {t('import.title')}
        </PermissionButton>
        <PermissionButton permission="segments.write" variant="outline" size="sm" onClick={onEdit}>
          <Pencil className="mr-1 h-3 w-3" />
          {t('editSegment')}
        </PermissionButton>
        <PermissionButton
          permission="segments.write"
          variant="outline"
          size="sm"
          className="text-destructive"
          aria-label={t('delete.title')}
          onClick={onDelete}
        >
          <Trash2 className="h-3 w-3" />
        </PermissionButton>
      </div>
    </div>
  );
}

function TabButton({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-medium ${
        active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground'
      }`}
    >
      {icon}
      {label}
    </button>
  );
}
