import { Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  createVisualNodeDraft,
  type BodyRootType,
  type VisualNode,
  type VisualNodeType,
} from './external-api-builder-utils';
import { useVisualFieldLabels } from './use-visual-field-labels';
import { addNodeTree, removeNodeTree, updateNodeTree } from './visual-node-tree';

interface ResponseSchemaVisualTreeProps {
  nodes: VisualNode[];
  rootType: BodyRootType;
  onChange: (nodes: VisualNode[]) => void;
  addFieldLabel: string;
  addItemLabel: string;
  stringValuePlaceholder: string;
  numberValuePlaceholder: string;
}

export function ResponseSchemaVisualTree({
  nodes,
  rootType,
  onChange,
  addFieldLabel,
  addItemLabel,
  stringValuePlaceholder,
  numberValuePlaceholder,
}: ResponseSchemaVisualTreeProps) {
  const update = (id: string, field: 'key' | 'type' | 'value', value: string) =>
    onChange(
      updateNodeTree(nodes, id, (node) => {
        if (field !== 'type') return { ...node, [field]: value };
        const type = value as VisualNodeType;
        return {
          ...node,
          type,
          children: type === 'object' || type === 'array' ? node.children : [],
        };
      }),
    );

  return (
    <SchemaTree
      rows={nodes}
      parentType={rootType}
      level={0}
      actions={{
        update,
        add: (id) => onChange(addNodeTree(nodes, createVisualNodeDraft(), id)),
        remove: (id) => onChange(removeNodeTree(nodes, id)),
        addFieldLabel,
        addItemLabel,
        stringValuePlaceholder,
        numberValuePlaceholder,
      }}
    />
  );
}

type TreeActions = Pick<
  ResponseSchemaVisualTreeProps,
  'addFieldLabel' | 'addItemLabel' | 'stringValuePlaceholder' | 'numberValuePlaceholder'
> & {
  update: (id: string, field: 'key' | 'type' | 'value', value: string) => void;
  add: (id: string) => void;
  remove: (id: string) => void;
};

function SchemaTree({
  rows,
  level,
  parentType,
  parentPath = '',
  actions,
}: {
  rows: VisualNode[];
  level: number;
  parentType: VisualNodeType;
  parentPath?: string;
  actions: TreeActions;
}) {
  return rows.map((row, index) => (
    <SchemaRow
      key={row.id}
      row={row}
      index={index}
      level={level}
      parentType={parentType}
      parentPath={parentPath}
      actions={actions}
    />
  ));
}

function SchemaRow({
  row,
  index,
  level,
  parentType,
  parentPath,
  actions,
}: {
  row: VisualNode;
  index: number;
  level: number;
  parentType: VisualNodeType;
  parentPath: string;
  actions: TreeActions;
}) {
  const { t } = useTranslation('external-apis');
  const labels = useVisualFieldLabels(row.key, index, parentType, parentPath);
  const isCollection = row.type === 'object' || row.type === 'array';

  return (
    <div
      key={row.id}
      className={`flex flex-col gap-1 ${
        level > 0 ? 'mt-2 ml-6 border-l-2 border-border/50 pl-4' : 'mt-2'
      }`}
    >
      <div className="flex flex-wrap items-center gap-2 rounded border border-border/60 bg-surface-subtle/80 p-2 transition-colors focus-within:border-ring/50">
        <SchemaRowKey
          index={index}
          parentType={parentType}
          value={row.key}
          label={labels.key}
          onChange={(value) => actions.update(row.id, 'key', value)}
        />

        <label htmlFor={labels.type.id} className="sr-only">
          {labels.type.name}
        </label>
        <select
          id={labels.type.id}
          value={row.type}
          onChange={(event) => actions.update(row.id, 'type', event.target.value)}
          className="w-full rounded border border-border bg-background px-2 py-1.5 pr-8 text-xs text-content-body focus:outline-none sm:w-24"
        >
          <option value="string">{t('types.string')}</option>
          <option value="number">{t('types.number')}</option>
          <option value="boolean">{t('types.boolean')}</option>
          <option value="object">{t('types.object')}</option>
          <option value="array">{t('types.array')}</option>
        </select>

        <SchemaRowValue row={row} actions={actions} label={labels.value} />
        <button
          type="button"
          aria-label={labels.remove}
          onClick={() => actions.remove(row.id)}
          className="text-danger-soft-foreground/70 hover:text-danger-soft-foreground p-1.5 transition-colors"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>

      {isCollection && row.children.length > 0 ? (
        <div className="w-full">
          <SchemaTree
            rows={row.children}
            level={level + 1}
            parentType={row.type}
            parentPath={labels.path}
            actions={actions}
          />
        </div>
      ) : null}
    </div>
  );
}

function SchemaRowKey({
  index,
  parentType,
  value,
  label,
  onChange,
}: {
  index: number;
  parentType: VisualNodeType;
  value: string;
  label: ReturnType<typeof useVisualFieldLabels>['key'];
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation('external-apis');
  return parentType === 'array' ? (
    <div className="text-content-subtle flex w-full items-center justify-center rounded border border-border-strong bg-surface-editor px-2 py-1.5 font-mono text-xs sm:w-1/3">
      [{index}]
    </div>
  ) : (
    <>
      <label htmlFor={label.id} className="sr-only">
        {label.name}
      </label>
      <input
        id={label.id}
        type="text"
        placeholder={t('schemaModal.visualKeyPlaceholder')}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded border border-border bg-background px-2 py-1.5 text-xs text-foreground placeholder:text-content-subtle focus:border-ring focus:outline-none sm:w-1/3"
      />
    </>
  );
}

function SchemaRowValue({
  row,
  actions,
  label,
}: {
  row: VisualNode;
  actions: TreeActions;
  label: ReturnType<typeof useVisualFieldLabels>['value'];
}) {
  return (
    <>
      {row.type !== 'object' && row.type !== 'array' && (
        <label htmlFor={label.id} className="sr-only">
          {label.name}
        </label>
      )}
      {row.type === 'object' || row.type === 'array' ? (
        <div className="flex flex-1 items-center justify-end px-2">
          <button
            type="button"
            onClick={() => actions.add(row.id)}
            className="text-accent-soft-foreground hover:text-primary-foreground flex items-center gap-1 text-xs transition-colors"
          >
            <Plus className="h-3 w-3" />
            {row.type === 'array' ? actions.addItemLabel : actions.addFieldLabel}
          </button>
        </div>
      ) : row.type === 'boolean' ? (
        <select
          id={label.id}
          value={row.value}
          onChange={(event) => actions.update(row.id, 'value', event.target.value)}
          className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1.5 pr-8 text-xs text-content-body focus:outline-none"
        >
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <input
            type="text"
            placeholder={
              row.type === 'number'
                ? actions.numberValuePlaceholder
                : actions.stringValuePlaceholder
            }
            id={label.id}
            value={row.value}
            onChange={(event) => actions.update(row.id, 'value', event.target.value)}
            className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1.5 font-mono text-xs text-success-soft-foreground placeholder:text-content-subtle focus:border-ring focus:outline-none"
          />
        </div>
      )}
    </>
  );
}
