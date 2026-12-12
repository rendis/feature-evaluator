import { Braces, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  createVisualNodeDraft,
  type BodyRootType,
  type VisualNode,
  type VisualNodeType,
} from './external-api-builder-utils';
import { useVisualFieldLabels } from './use-visual-field-labels';
import { addNodeTree, removeNodeTree, updateNodeTree } from './visual-node-tree';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface BodyVisualEditorProps {
  nodes: VisualNode[];
  rootType: BodyRootType;
  onChange: (nodes: VisualNode[]) => void;
  title?: string;
  emptyText?: string;
  keyPlaceholder?: string;
  stringValuePlaceholder?: string;
  numberValuePlaceholder?: string;
  addFieldLabel?: string;
  addItemLabel?: string;
  allowTemplateValues?: boolean;
  variant?: 'default' | 'dark';
  showHeader?: boolean;
}

export function BodyVisualEditor({
  nodes,
  rootType,
  onChange,
  title,
  emptyText,
  keyPlaceholder,
  stringValuePlaceholder,
  numberValuePlaceholder = '123',
  addFieldLabel,
  addItemLabel,
  allowTemplateValues = true,
  variant = 'default',
  showHeader = true,
}: BodyVisualEditorProps) {
  const { t } = useTranslation('external-apis');
  const resolvedTitle = title ?? t('sections.bodyStructure');
  const resolvedEmptyText = emptyText ?? t('bodyActions.empty');
  const resolvedKeyPlaceholder = keyPlaceholder ?? t('placeholders.keyName');
  const resolvedStringValuePlaceholder = stringValuePlaceholder ?? t('placeholders.paramValue');
  const resolvedAddFieldLabel = addFieldLabel ?? t('actions.addField');
  const resolvedAddItemLabel = addItemLabel ?? t('actions.addItem');

  const updateNode = (id: string, updater: (node: VisualNode) => VisualNode) => {
    onChange(updateNodeTree(nodes, id, updater));
  };

  const removeNode = (id: string) => {
    onChange(removeNodeTree(nodes, id));
  };

  const addNode = (parentId?: string) => {
    onChange(addNodeTree(nodes, createVisualNodeDraft(), parentId));
  };

  return (
    <div className="space-y-3">
      {showHeader ? (
        <BodyStructureHeader
          title={resolvedTitle}
          variant={variant}
          onAdd={() => addNode()}
          addLabel={rootType === 'array' ? resolvedAddItemLabel : resolvedAddFieldLabel}
        />
      ) : null}

      {nodes.length === 0 ? (
        <div
          className={cn(
            'rounded-md border border-dashed px-4 py-6 text-sm',
            variant === 'dark'
              ? 'border-border-strong bg-surface-editor text-content-subtle'
              : 'text-muted-foreground',
          )}
        >
          {resolvedEmptyText}
        </div>
      ) : (
        <div className="space-y-3">
          {nodes.map((node, index) => (
            <BodyNodeRow
              key={node.id}
              node={node}
              index={index}
              parentType={rootType}
              level={0}
              keyPlaceholder={resolvedKeyPlaceholder}
              stringValuePlaceholder={resolvedStringValuePlaceholder}
              numberValuePlaceholder={numberValuePlaceholder}
              addFieldLabel={resolvedAddFieldLabel}
              addItemLabel={resolvedAddItemLabel}
              allowTemplateValues={allowTemplateValues}
              variant={variant}
              onAddChild={() => addNode(node.id)}
              onRemove={() => removeNode(node.id)}
              onUpdate={(updater) => updateNode(node.id, updater)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface BodyNodeRowProps {
  node: VisualNode;
  index: number;
  parentType: BodyRootType | VisualNodeType;
  parentPath?: string;
  level: number;
  keyPlaceholder: string;
  stringValuePlaceholder: string;
  numberValuePlaceholder: string;
  addFieldLabel: string;
  addItemLabel: string;
  allowTemplateValues: boolean;
  variant: 'default' | 'dark';
  onAddChild: () => void;
  onRemove: () => void;
  onUpdate: (updater: (node: VisualNode) => VisualNode) => void;
}

function BodyNodeRow({
  node,
  index,
  parentType,
  parentPath = '',
  level,
  keyPlaceholder,
  stringValuePlaceholder,
  numberValuePlaceholder,
  addFieldLabel,
  addItemLabel,
  allowTemplateValues,
  variant,
  onAddChild,
  onRemove,
  onUpdate,
}: BodyNodeRowProps) {
  const isCollection = node.type === 'object' || node.type === 'array';
  const labels = useVisualFieldLabels(node.key, index, parentType, parentPath);

  return (
    <div
      className={cn(
        'space-y-2',
        level > 0 &&
          (variant === 'dark' ? 'ml-6 border-l-2 border-border/50 pl-4' : 'ml-5 border-l pl-4'),
      )}
    >
      <div
        className={cn(
          'flex flex-wrap items-start gap-2 rounded-md border p-3',
          variant === 'dark'
            ? 'border-border/60 bg-surface-subtle/80 focus-within:border-ring/50'
            : 'bg-muted/20',
        )}
      >
        <BodyNodeKey
          node={node}
          parentType={parentType}
          index={index}
          keyPlaceholder={keyPlaceholder}
          label={labels.key}
          variant={variant}
          onUpdate={onUpdate}
        />
        <BodyNodeType node={node} variant={variant} onUpdate={onUpdate} label={labels.type} />
        <BodyNodeValue
          node={node}
          labels={labels}
          variant={variant}
          onUpdate={onUpdate}
          addFieldLabel={addFieldLabel}
          addItemLabel={addItemLabel}
          stringValuePlaceholder={stringValuePlaceholder}
          numberValuePlaceholder={numberValuePlaceholder}
          allowTemplateValues={allowTemplateValues}
          onAddChild={onAddChild}
        />
        <RemoveBodyNode variant={variant} onRemove={onRemove} label={labels.remove} />
      </div>

      {isCollection && (
        <BodyNodeChildren
          node={node}
          parentPath={labels.path}
          level={level}
          keyPlaceholder={keyPlaceholder}
          stringValuePlaceholder={stringValuePlaceholder}
          numberValuePlaceholder={numberValuePlaceholder}
          addFieldLabel={addFieldLabel}
          addItemLabel={addItemLabel}
          allowTemplateValues={allowTemplateValues}
          variant={variant}
          onUpdate={onUpdate}
        />
      )}
    </div>
  );
}

function BodyStructureHeader({
  title,
  variant,
  onAdd,
  addLabel,
}: {
  title: string;
  variant: BodyNodeRowProps['variant'];
  onAdd: () => void;
  addLabel: string;
}) {
  return (
    <div className="flex items-center justify-between">
      <p
        className={cn(
          'text-sm font-medium',
          variant === 'dark' ? 'text-content-body' : 'text-foreground',
        )}
      >
        {title}
      </p>
      <Button
        type="button"
        variant={variant === 'dark' ? 'secondary' : 'outline'}
        size="sm"
        onClick={onAdd}
        className={
          variant === 'dark'
            ? 'border-accent-soft bg-accent-soft text-accent-soft-foreground hover:bg-accent-soft/80'
            : undefined
        }
      >
        <Plus className="mr-2 h-4 w-4" />
        {addLabel}
      </Button>
    </div>
  );
}

function BodyNodeKey({
  node,
  parentType,
  index,
  keyPlaceholder,
  variant,
  onUpdate,
  label,
}: Pick<
  BodyNodeRowProps,
  'node' | 'parentType' | 'index' | 'keyPlaceholder' | 'variant' | 'onUpdate'
> & { label: ReturnType<typeof useVisualFieldLabels>['key'] }) {
  return (
    <>
      {' '}
      {parentType === 'array' ? (
        <div
          className={cn(
            'flex h-10 min-w-20 items-center justify-center rounded-md border px-3 text-xs font-mono',
            variant === 'dark'
              ? 'border-border-strong bg-surface-editor text-content-subtle'
              : 'text-muted-foreground bg-background',
          )}
        >
          [{index}]
        </div>
      ) : (
        <>
          <label htmlFor={label.id} className="sr-only">
            {label.name}
          </label>
          <Input
            id={label.id}
            value={node.key}
            onChange={(event) => onUpdate((current) => ({ ...current, key: event.target.value }))}
            placeholder={keyPlaceholder}
            className={cn(
              'min-w-40 flex-1',
              variant === 'dark' &&
                'border-border bg-background text-foreground placeholder:text-content-subtle',
            )}
          />
        </>
      )}
    </>
  );
}

function BodyNodeType({
  node,
  variant,
  onUpdate,
  label,
}: Pick<BodyNodeRowProps, 'node' | 'variant' | 'onUpdate'> & {
  label: ReturnType<typeof useVisualFieldLabels>['type'];
}) {
  const { t } = useTranslation('external-apis');
  return (
    <>
      <label htmlFor={label.id} className="sr-only">
        {label.name}
      </label>
      <select
        id={label.id}
        value={node.type}
        onChange={(event) =>
          onUpdate((current) => ({
            ...current,
            type: event.target.value as VisualNodeType,
            children:
              event.target.value === 'object' || event.target.value === 'array'
                ? current.children
                : [],
          }))
        }
        className={cn(
          'h-10 rounded-md border px-3 pr-10 text-sm',
          variant === 'dark' ? 'border-border bg-background text-content-body' : 'bg-background',
        )}
      >
        <option value="string">{t('types.string')}</option>
        <option value="number">{t('types.number')}</option>
        <option value="boolean">{t('types.boolean')}</option>
        <option value="object">{t('types.object')}</option>
        <option value="array">{t('types.array')}</option>
      </select>
    </>
  );
}

function RemoveBodyNode({
  variant,
  onRemove,
  label,
}: Pick<BodyNodeRowProps, 'variant' | 'onRemove'> & { label: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        'h-10 w-10',
        variant === 'dark'
          ? 'text-danger-soft-foreground/70 hover:bg-transparent hover:text-danger-soft-foreground'
          : undefined,
      )}
      aria-label={label}
      onClick={onRemove}
    >
      <Trash2 className="h-4 w-4" />
    </Button>
  );
}

function BodyNodeValue({
  node,
  labels,
  variant,
  onUpdate,
  addFieldLabel,
  addItemLabel,
  stringValuePlaceholder,
  numberValuePlaceholder,
  allowTemplateValues,
  onAddChild,
}: Omit<BodyNodeRowProps, 'parentType' | 'index' | 'keyPlaceholder' | 'level' | 'onRemove'> & {
  labels: ReturnType<typeof useVisualFieldLabels>;
}) {
  return node.type === 'object' || node.type === 'array' ? (
    <Button
      type="button"
      variant={variant === 'dark' ? 'ghost' : 'outline'}
      size="sm"
      className={cn(
        'h-10',
        variant === 'dark' &&
          'justify-start px-2 text-xs text-accent-soft-foreground hover:bg-transparent hover:text-primary-foreground',
      )}
      onClick={onAddChild}
    >
      <Plus className="mr-2 h-4 w-4" />
      {node.type === 'array' ? addItemLabel : addFieldLabel}
    </Button>
  ) : (
    <>
      <label htmlFor={labels.value.id} className="sr-only">
        {labels.value.name}
      </label>
      {node.type === 'boolean' ? (
        <select
          id={labels.value.id}
          value={node.value}
          onChange={(event) => onUpdate((current) => ({ ...current, value: event.target.value }))}
          className={cn(
            'h-10 min-w-36 rounded-md border px-3 pr-10 text-sm',
            variant === 'dark' ? 'border-border bg-background text-content-body' : 'bg-background',
          )}
        >
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      ) : (
        <Input
          id={labels.value.id}
          value={node.value}
          onChange={(event) => onUpdate((current) => ({ ...current, value: event.target.value }))}
          placeholder={node.type === 'number' ? numberValuePlaceholder : stringValuePlaceholder}
          className={cn(
            'min-w-56 flex-[2]',
            variant === 'dark' &&
              'border-border bg-background font-mono text-success-soft-foreground placeholder:text-content-subtle',
          )}
        />
      )}
      {allowTemplateValues && (
        <ToggleTemplate
          variant={variant}
          onUpdate={onUpdate}
          label={labels.toggleTemplate}
          value={node.value}
        />
      )}
    </>
  );
}

function ToggleTemplate({
  variant,
  onUpdate,
  label,
  value,
}: Pick<BodyNodeRowProps, 'variant' | 'onUpdate'> & { label: string; value: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      aria-label={label}
      aria-pressed={isTemplateValue(value.trim())}
      className={cn(
        'h-10 w-10',
        variant === 'dark' &&
          'border-border bg-background text-content-muted hover:bg-surface-subtle hover:text-content-strong',
      )}
      onClick={() =>
        onUpdate((current) => {
          const rawValue = current.value.trim();
          const nextValue = isTemplateValue(rawValue)
            ? rawValue.slice(2, -2).trim()
            : `{{${rawValue}}}`;
          return { ...current, value: nextValue };
        })
      }
    >
      <Braces className="h-4 w-4" />
    </Button>
  );
}

function isTemplateValue(value: string) {
  return value.startsWith('{{') && value.endsWith('}}');
}

function BodyNodeChildren({
  node,
  parentPath,
  level,
  keyPlaceholder,
  stringValuePlaceholder,
  numberValuePlaceholder,
  addFieldLabel,
  addItemLabel,
  allowTemplateValues,
  variant,
  onUpdate,
}: Omit<BodyNodeRowProps, 'index' | 'parentType' | 'onAddChild' | 'onRemove'>) {
  return node.children.map((child, childIndex) => (
    <BodyNodeRow
      key={child.id}
      node={child}
      index={childIndex}
      parentType={node.type}
      parentPath={parentPath}
      level={level + 1}
      keyPlaceholder={keyPlaceholder}
      stringValuePlaceholder={stringValuePlaceholder}
      numberValuePlaceholder={numberValuePlaceholder}
      addFieldLabel={addFieldLabel}
      addItemLabel={addItemLabel}
      allowTemplateValues={allowTemplateValues}
      variant={variant}
      onAddChild={() =>
        onUpdate((current) => ({
          ...current,
          children: addNodeTree(current.children, createVisualNodeDraft(), child.id),
        }))
      }
      onRemove={() =>
        onUpdate((current) => ({
          ...current,
          children: removeNodeTree(current.children, child.id),
        }))
      }
      onUpdate={(updater) =>
        onUpdate((current) => ({
          ...current,
          children: updateNodeTree(current.children, child.id, updater),
        }))
      }
    />
  ));
}
