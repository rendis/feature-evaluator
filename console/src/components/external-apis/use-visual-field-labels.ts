import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import type { VisualNodeType } from './external-api-builder-utils';

interface FieldLabel {
  id: string;
  name: string;
}

export function useVisualFieldLabels(
  key: string,
  index: number,
  parentType: VisualNodeType,
  parentPath: string,
) {
  const id = useId();
  const { t } = useTranslation('external-apis');
  const path =
    parentType === 'array' || key.trim() === ''
      ? `${parentPath}[${index}]`
      : [parentPath, key].filter(Boolean).join('.');
  const field = (suffix: string, name: string): FieldLabel => ({
    id: `${id}-${suffix}`,
    name: t('a11y.fieldInRow', { name, path }),
  });

  return {
    path,
    key: field('key', t('fields.key')),
    type: field('type', t('fields.paramType')),
    value: field('value', t('placeholders.paramValue')),
    remove: t('a11y.removeField', { path }),
    toggleTemplate: t('a11y.toggleTemplate', { path }),
  };
}
