import { useNavigate } from '@tanstack/react-router';
import { ChevronDown, ChevronUp, Copy, GripVertical, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { RuleToggle } from './rule-toggle';
import { useRuleDeletion } from './use-rule-deletion';

import type { Rule } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { PermissionButton } from '@/components/shared/permission-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { usePermissions } from '@/hooks/use-permissions';
import { cn } from '@/lib/utils';
import { useReorderRules } from '@/mutations/rule-mutations';

interface RuleListProps {
  featureUpdatedAt: string;
  featureKey: string;
  rules: Rule[];
}

export function RuleList({ featureKey, featureUpdatedAt, rules }: RuleListProps) {
  const navigate = useNavigate();
  const deletion = useRuleDeletion(featureKey);
  const { canReorder, moveRule, dragId, dropIndex, setDragId, setDropIndex, endDrag, pending } =
    useRuleReorder({ featureKey, featureUpdatedAt, rules });
  return (
    <>
      <div className="space-y-2" aria-busy={pending || deletion.pending}>
        {rules.map((rule, i) => (
          <RuleRow
            key={rule.id}
            rule={rule}
            index={i}
            featureKey={featureKey}
            canReorder={canReorder && !deletion.pending}
            last={i === rules.length - 1}
            onMove={(offset) => moveRule(rule.id, i + offset)}
            onDragStart={() => setDragId(rule.id)}
            onDragOver={(event) => {
              if (dragId === null) return;
              event.preventDefault();
              setDropIndex(i);
            }}
            onDrop={(event) => {
              event.preventDefault();
              moveRule(dragId, i);
            }}
            onDragEnd={endDrag}
            isDropTarget={dropIndex === i && dragId !== rule.id}
            onEdit={() =>
              void navigate({
                to: '/features/$featureKey/rules/$ruleId/edit',
                params: { featureKey, ruleId: rule.id },
              })
            }
            onClone={() =>
              void navigate({
                to: '/features/$featureKey/rules/new',
                params: { featureKey },
                search: { cloneFrom: rule.id },
              })
            }
            onDelete={() => deletion.request(rule)}
            isDragging={dragId === rule.id}
          />
        ))}
      </div>
      {deletion.dialog}
    </>
  );
}

function useRuleReorder({ featureKey, featureUpdatedAt, rules }: RuleListProps) {
  const { t } = useTranslation('rules');
  const { can } = usePermissions();
  const reorderRules = useReorderRules(featureKey);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const canReorder = can('features.write') && rules.length > 1 && !reorderRules.isPending;

  function endDrag() {
    setDragId(null);
    setDropIndex(null);
  }

  function moveRule(id: string | null, target: number) {
    endDrag();
    const from = rules.findIndex((rule) => rule.id === id);
    if (!canReorder || from < 0 || from === target || target < 0 || target >= rules.length) return;
    const ids = rules.map((rule) => rule.id);
    const [moved] = ids.splice(from, 1);
    ids.splice(target, 0, moved);
    reorderRules.mutate(
      { ruleIds: ids, expectedUpdatedAt: featureUpdatedAt },
      {
        onError: (error) =>
          toast.error(
            t(
              error instanceof ApiClientError && error.status === 409
                ? 'reorderConflict'
                : 'reorderError',
            ),
          ),
      },
    );
  }
  return {
    canReorder,
    moveRule,
    dragId,
    dropIndex,
    setDragId,
    setDropIndex,
    endDrag,
    pending: reorderRules.isPending,
  };
}
interface RuleRowProps {
  rule: Rule;
  index: number;
  featureKey: string;
  canReorder: boolean;
  last: boolean;
  onMove: (offset: number) => void;
  onDragStart: () => void;
  onDragOver: (event: React.DragEvent) => void;
  onDrop: (event: React.DragEvent) => void;
  isDropTarget: boolean;
  onDragEnd: () => void;
  onEdit: () => void;
  onClone: () => void;
  onDelete: () => void;
  isDragging: boolean;
}

function RuleRow({
  rule,
  index,
  featureKey,
  canReorder,
  last,
  onMove,
  onDragStart,
  onDragOver,
  onDrop,
  isDropTarget,
  onDragEnd,
  onEdit,
  onClone,
  onDelete,
  isDragging,
}: RuleRowProps) {
  const { t } = useTranslation('rules');

  return (
    <div
      draggable={canReorder}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDrop={onDrop}
      className={cn(
        'fe-panel flex flex-col gap-3 p-3 transition-colors sm:flex-row sm:items-center sm:px-4',
        isDragging && 'opacity-50',
        isDropTarget && 'border-primary bg-accent-soft',
      )}
    >
      {canReorder && (
        <GripVertical className="text-muted-foreground hidden size-4 shrink-0 cursor-grab sm:block" />
      )}
      <RuleSummary rule={rule} />
      <div className="flex flex-wrap items-center gap-1 border-t pt-2 sm:border-0 sm:pt-0">
        {canReorder && (
          <>
            <Button
              variant="ghost"
              size="icon"
              className="size-9"
              disabled={index === 0}
              aria-label={t('moveUp', { name: rule.name })}
              onClick={() => onMove(-1)}
            >
              <ChevronUp />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-9"
              disabled={last}
              aria-label={t('moveDown', { name: rule.name })}
              onClick={() => onMove(1)}
            >
              <ChevronDown />
            </Button>
          </>
        )}
        <div className="mr-auto flex items-center px-2">
          <RuleToggle featureKey={featureKey} rule={rule} />
        </div>
        <RuleActions rule={rule} onEdit={onEdit} onClone={onClone} onDelete={onDelete} />
      </div>
    </div>
  );
}

function RuleSummary({ rule }: { rule: Rule }) {
  const { t } = useTranslation('rules');
  const formattedValue = formatRuleValue(rule.value);
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground font-mono text-xs">#{rule.priority}</span>
        <span className="font-medium wrap-anywhere">{rule.name}</span>
        <Badge variant={rule.enabled ? 'success' : 'secondary'}>
          {rule.enabled ? t('fields.enabled') : t('fields.disabled')}
        </Badge>
        {rule.rolloutPercentage != null && rule.rolloutPercentage < 100 && (
          <Badge variant="outline" className="font-mono text-xs">
            {rule.rolloutPercentage}%
          </Badge>
        )}
      </div>
      {rule.expression ? (
        <p
          className="text-muted-foreground mt-1.5 line-clamp-3 font-mono text-xs wrap-anywhere"
          title={rule.expression}
        >
          {rule.expression}
        </p>
      ) : null}
      <p className="mt-1 line-clamp-3 text-xs wrap-anywhere" title={formattedValue}>
        <span className="text-muted-foreground">{t('fields.value')}:</span>{' '}
        <span className="font-mono">{formattedValue}</span>
      </p>
    </div>
  );
}
function RuleActions({
  rule,
  onEdit,
  onClone,
  onDelete,
}: Pick<RuleRowProps, 'rule' | 'onEdit' | 'onClone' | 'onDelete'>) {
  const { t } = useTranslation('rules');
  return (
    <>
      <PermissionButton
        permission="features.write"
        variant="ghost"
        size="icon"
        className="size-10"
        aria-label={`${t('editRule')} · ${rule.name}`}
        onClick={onEdit}
      >
        <Pencil className="h-3 w-3" />
      </PermissionButton>
      <PermissionButton
        permission="features.write"
        variant="ghost"
        size="icon"
        className="size-10"
        onClick={onClone}
        aria-label={`${t('clone.action', { defaultValue: 'Clonar' })} · ${rule.name}`}
      >
        <Copy className="h-3 w-3" />
      </PermissionButton>
      <PermissionButton
        permission="features.write"
        variant="ghost"
        size="icon"
        className="text-destructive size-10"
        aria-label={`${t('delete.title')} · ${rule.name}`}
        onClick={onDelete}
      >
        <Trash2 className="h-3 w-3" />
      </PermissionButton>
    </>
  );
}
function formatRuleValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return '—';

  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  return String(value);
}
