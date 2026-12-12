import { Code2, Database, Globe, Waypoints, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { RuleConditionsValue } from './rule-conditions-canvas';

import { expressionApi } from '@/api/expression';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useExpressionValidation } from '@/hooks/use-expression-validation';

interface ExpressionModeProps {
  value: RuleConditionsValue;
  guided: boolean;
  hasVisualDraft: boolean;
  hasManualChanges: boolean;
  onReturn: () => void;
  onEdit: (next: RuleConditionsValue) => void;
}

export function RuleExpressionMode({
  value,
  guided,
  hasVisualDraft,
  hasManualChanges,
  onReturn,
  onEdit,
}: ExpressionModeProps) {
  const { t } = useTranslation('rules');
  const [confirm, setConfirm] = useState(false);
  const label = hasVisualDraft ? t('canvas.advanced.back') : t('canvas.advanced.startVisual');
  const setExpression = (expression: string) => onEdit({ ...value, expression });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t('expression.conditionTitle')}</h2>
        {guided ? (
          <AdvancedDialog expression={value.expression} onSave={setExpression} />
        ) : (
          <Button
            type="button"
            variant="outline"
            onClick={() => (hasManualChanges ? setConfirm(true) : onReturn())}
          >
            {label}
          </Button>
        )}
      </div>
      {guided ? (
        <div className="mt-4 min-w-0">
          <div className="mb-3 flex items-center gap-2 text-sm font-medium">
            <Waypoints className="size-4 text-muted-foreground" />
            {t('canvas.preview.title')}
          </div>
          <pre className="fe-editor overflow-x-auto whitespace-pre-wrap break-words px-4 py-3 font-mono text-xs leading-6 text-content-body">
            {value.expression || t('canvas.preview.empty')}
          </pre>
        </div>
      ) : (
        <div className="mt-4 min-w-0">
          <RuleExpressionField value={value.expression} onChange={setExpression} inline />
          <p className="mt-1 text-xs leading-5 text-muted-foreground" id="manual-rule-help">
            {t('canvas.advanced.bindingsHelp')}
          </p>
        </div>
      )}
      <SourceBadges value={value} onEdit={guided ? undefined : onEdit} />
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('canvas.advanced.discardTitle')}
        description={t(
          hasVisualDraft ? 'canvas.advanced.discardHelp' : 'canvas.advanced.startHelp',
        )}
        confirmLabel={label}
        variant="destructive"
        onConfirm={onReturn}
      />
    </>
  );
}

function RuleExpressionField({
  value,
  onChange,
  inline = false,
}: {
  value: string;
  onChange: (value: string) => void;
  inline?: boolean;
}) {
  const { t } = useTranslation('rules');
  const id = useId();
  const { validationError, validate } = useExpressionValidation(
    value,
    expressionApi.validate,
    t('errors.invalidExpression', { ns: 'common' }),
  );
  const description = [inline ? 'manual-rule-help' : '', validationError ? `${id}-error` : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div>
      {inline && (
        <label className="mb-2 flex items-center gap-2 text-sm font-medium" htmlFor={id}>
          <Code2 className="size-4 text-muted-foreground" />
          {t('canvas.advanced.title')}
        </label>
      )}
      <textarea
        id={id}
        aria-label={t('fields.expression')}
        aria-invalid={!!validationError}
        aria-describedby={description || undefined}
        spellCheck={false}
        value={value}
        onBlur={() => void validate(value)}
        onChange={(event) => onChange(event.target.value)}
        rows={inline ? 7 : 10}
        className="fe-editor min-h-36 w-full px-4 py-3 font-mono text-sm leading-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive"
      />
      {validationError && (
        <p
          id={`${id}-error`}
          role="status"
          className="mt-1 whitespace-pre-wrap break-words text-sm text-destructive"
        >
          {validationError}
        </p>
      )}
    </div>
  );
}

function SourceBadges({
  value,
  onEdit,
}: {
  value: RuleConditionsValue;
  onEdit?: ExpressionModeProps['onEdit'];
}) {
  const { t } = useTranslation('rules');
  const {
    sourceBindings: { segments },
    externalApiBindings: apis,
  } = value;
  if (!segments.length && !apis.length) return null;
  const badge = (
    key: string,
    name: string,
    icon: ReactNode,
    without: () => RuleConditionsValue,
  ) => (
    <Badge
      key={key}
      variant="outline"
      className="flex h-auto max-w-full gap-2 rounded-lg py-1 pl-2 pr-1 text-xs"
    >
      {icon}
      <span className="min-w-0 break-all whitespace-normal">{name}</span>
      {onEdit && (
        <Button
          type="button"
          size="icon"
          className="size-7 shrink-0"
          variant="ghost"
          aria-label={t('canvas.advanced.disconnect', { name })}
          onClick={() => onEdit(without())}
        >
          <X className="size-3.5" />
        </Button>
      )}
    </Badge>
  );
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {segments.map((binding) =>
        badge(
          `segment:${binding.segmentKey}`,
          `${binding.segmentKey} → ${binding.lookupPath}`,
          <Database className="size-3.5" />,
          () => ({ ...value, sourceBindings: { segments: segments.filter((s) => s !== binding) } }),
        ),
      )}
      {apis.map((binding) =>
        badge(
          `api:${binding.externalApiKey}`,
          binding.externalApiKey,
          <Globe className="size-3.5" />,
          () => ({ ...value, externalApiBindings: apis.filter((api) => api !== binding) }),
        ),
      )}
    </div>
  );
}

function AdvancedDialog({
  expression,
  onSave,
}: {
  expression: string;
  onSave: (expression: string) => void;
}) {
  const { t } = useTranslation('rules');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedDraft, setAdvancedDraft] = useState(expression);
  const openAdvancedEditor = () => {
    setAdvancedDraft(expression);
    setAdvancedOpen(true);
  };

  const saveAdvancedEditor = () => {
    onSave(advancedDraft);
    setAdvancedOpen(false);
  };
  return (
    <>
      <Button type="button" variant="outline" onClick={openAdvancedEditor}>
        <Code2 className="mr-2 h-4 w-4" />
        {t('canvas.advanced.open')}
      </Button>
      <Dialog open={advancedOpen} onOpenChange={setAdvancedOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t('canvas.advanced.edit')}</DialogTitle>
            <DialogDescription>{t('canvas.advanced.editHelp')}</DialogDescription>
          </DialogHeader>
          <RuleExpressionField value={advancedDraft} onChange={setAdvancedDraft} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAdvancedOpen(false)}>
              {t('canvas.advanced.cancel')}
            </Button>
            <Button type="button" onClick={saveAdvancedEditor}>
              {t('canvas.advanced.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
