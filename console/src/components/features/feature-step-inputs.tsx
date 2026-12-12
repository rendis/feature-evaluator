import { X } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import type { FeatureDraft, FeatureHeaderDraft } from './feature-builder-utils';
import type { InputHeader, InputValueType } from '@/api/types';
import type { Dispatch, SetStateAction } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { slugifyResourceKey } from '@/lib/resource-key';

interface StepInputsProps {
  draft: FeatureDraft;
  onChange: Dispatch<SetStateAction<FeatureDraft>>;
}

export function StepInputs({ draft, onChange }: StepInputsProps) {
  const { t } = useTranslation('features');
  const id = useId();

  const addHeader = () => {
    onChange((c) => ({
      ...c,
      headers: [
        ...c.headers,
        {
          headerName: '',
          expressionKey: '',
          label: '',
          type: 'string' as InputValueType,
          required: false,
          description: '',
        },
      ],
    }));
  };

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-1 py-1">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium">{t('form.headersTitle')}</p>
            <p className="text-muted-foreground text-xs">{t('form.headersHelp')}</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={addHeader}>
            {t('form.addHeader')}
          </Button>
        </div>

        <div className="space-y-3">
          {draft.headers.length === 0 ? (
            <div className="text-muted-foreground rounded-xl border border-dashed px-4 py-5 text-sm">
              {t('form.noHeaders')}
            </div>
          ) : null}

          {draft.headers.map((header, index) => (
            <HeaderEditor key={index} index={index} header={header} onChange={onChange} />
          ))}
        </div>
      </div>

      <div className="space-y-2 border-t pt-5">
        <Label htmlFor={`${id}-request-body`}>{t('form.requestBodyLabel')}</Label>
        <textarea
          id={`${id}-request-body`}
          aria-describedby={`${id}-request-body-help`}
          value={draft.requestBodyExampleText}
          onChange={(e) => onChange((c) => ({ ...c, requestBodyExampleText: e.target.value }))}
          rows={10}
          className="flex w-full rounded-xl border border-input bg-background px-4 py-3 font-mono text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          placeholder={`{\n  "student_id": "std_123",\n  "course": {\n    "code": "math_01"\n  }\n}`}
        />
        <p id={`${id}-request-body-help`} className="text-muted-foreground text-xs">
          {t('form.requestBodyHelp')}
        </p>
      </div>
    </div>
  );
}

function HeaderEditor({
  header,
  index,
  onChange,
}: Pick<StepInputsProps, 'onChange'> & { header: FeatureHeaderDraft; index: number }) {
  const { t } = useTranslation('features');
  const id = useId();
  const updateHeader = (patch: Partial<InputHeader>) => {
    onChange((c) => ({
      ...c,
      headers: c.headers.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
  };

  const removeHeader = () => {
    onChange((c) => ({
      ...c,
      headers: c.headers.filter((_, i) => i !== index),
    }));
  };

  return (
    <div className="border-border/70 bg-muted/20 rounded-xl border p-4">
      <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_auto_auto]">
        <div className="space-y-1">
          <Label htmlFor={`${id}-header-${index}`}>{t('form.headerName')}</Label>
          <Input
            id={`${id}-header-${index}`}
            value={header.headerName}
            onChange={(event) => updateHeader(renameHeader(header, event.target.value))}
            placeholder="X-Student-ID"
          />
          <p className="text-muted-foreground min-h-4 text-xs font-mono wrap-anywhere">
            {header.expressionKey
              ? t('form.expressionKey', { key: header.expressionKey })
              : '\u00A0'}
          </p>
        </div>
        <HeaderTypeField
          id={`${id}-type-${index}`}
          value={header.type}
          onChange={(value) => updateHeader({ type: value })}
        />
        <div className="flex min-h-10 items-center gap-2 md:mt-6">
          <Switch
            checked={header.required}
            onCheckedChange={(checked) => updateHeader({ required: checked })}
            id={`${id}-required-${index}`}
          />
          <Label htmlFor={`${id}-required-${index}`} className="text-sm">
            {t('form.headerRequired')}
          </Label>
        </div>
        <div className="flex min-h-10 items-center justify-end md:mt-6">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={removeHeader}
            aria-label={t('form.removeHeader', { name: header.headerName || index + 1 })}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>
      <div className="mt-3 space-y-1">
        <Label htmlFor={`${id}-description-${index}`}>{t('fields.description')}</Label>
        <Input
          id={`${id}-description-${index}`}
          value={header.description ?? ''}
          onChange={(e) => updateHeader({ description: e.target.value })}
          placeholder={t('form.headerDescriptionPlaceholder')}
        />
      </div>
    </div>
  );
}

function renameHeader(header: FeatureHeaderDraft, headerName: string): Partial<InputHeader> {
  return {
    headerName,
    expressionKey: header.preserveExpressionKey
      ? header.expressionKey
      : slugifyResourceKey(headerName),
  };
}

function HeaderTypeField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: InputValueType;
  onChange: (value: InputValueType) => void;
}) {
  const { t } = useTranslation('features');
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{t('form.headerType')}</Label>
      <Select value={value} onValueChange={(v) => onChange(v as InputValueType)}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="string">{t('valueTypes.string')}</SelectItem>
          <SelectItem value="number">{t('valueTypes.number')}</SelectItem>
          <SelectItem value="boolean">{t('valueTypes.boolean')}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}
