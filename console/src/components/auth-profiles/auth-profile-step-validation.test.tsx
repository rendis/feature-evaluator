import { createDraft } from './auth-profile-builder-utils';
import { StepValidation } from './auth-profile-step-validation';

import type { SuccessRuleType } from './auth-profile-builder-utils';

import { render, screen } from '@/test/test-utils';

const conditions: [SuccessRuleType, string[]][] = [
  ['status', ['Código HTTP']],
  ['json_field', ['Ruta JSON', 'Valor esperado']],
  ['response_header', ['Encabezado', 'Valor esperado']],
  ['text_contains', ['Texto esperado']],
];

it.each(conditions)('names the success rule controls for %s', (type, fields) => {
  const draft = createDraft();
  draft.custom.successRule.type = type;
  render(<StepValidation draft={draft} onChange={vi.fn()} />, {
    providerProps: { namespaces: ['settings'], useRealTranslations: true },
  });

  expect(screen.getByRole('combobox', { name: 'Regla de éxito' })).toBeInTheDocument();
  for (const name of fields) {
    expect(screen.getByRole('textbox', { name })).toBeInTheDocument();
  }
});
