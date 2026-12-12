import { useIsMutating, useQuery } from '@tanstack/react-query';
import { Building2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { UnsavedChangesDialog } from '@/components/shared/unsaved-changes-dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { hasUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { workspaceQueries } from '@/queries/workspace-queries';
import { useWorkspaceStore } from '@/stores/workspace-store';

export function WorkspaceSelector({ onSwitch }: { onSwitch?: () => void }) {
  const { t } = useTranslation('workspaces');
  const { workspaceKey, setWorkspace } = useWorkspaceStore();
  const { data } = useQuery(workspaceQueries.access());
  const [pending, setPending] = useState<string>();
  const saving = useIsMutating() > 0;
  const workspaces = data?.data.filter((workspace) => !workspace.archivedAt) ?? [];

  if (workspaces.length === 0) return null;

  function switchWorkspace(key: string) {
    setPending(undefined);
    if (saving || key === workspaceKey || !workspaces.some((workspace) => workspace.key === key))
      return;
    setWorkspace(key);
    onSwitch?.();
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="text-muted-foreground hidden text-sm lg:inline">{t('selector.label')}</span>
      <Select
        disabled={saving}
        value={workspaceKey}
        onValueChange={(key) => (hasUnsavedChanges() ? setPending(key) : switchWorkspace(key))}
      >
        <SelectTrigger
          aria-label={t('selector.switch')}
          className="h-9 w-auto min-w-0 max-w-full gap-2 border-transparent bg-transparent px-2 font-medium shadow-none hover:bg-accent sm:max-w-80 [&>span]:truncate"
        >
          <Building2 className="text-muted-foreground hidden size-4 shrink-0 sm:block" />
          <SelectValue placeholder={t('selector.placeholder')} />
        </SelectTrigger>
        <SelectContent className="max-w-[90vw]">
          {workspaces.map((ws) => (
            <SelectItem key={ws.key} value={ws.key} className="wrap-anywhere">
              {ws.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <UnsavedChangesDialog
        open={pending !== undefined}
        onStay={() => setPending(undefined)}
        onLeave={() => pending && switchWorkspace(pending)}
      />
    </div>
  );
}
