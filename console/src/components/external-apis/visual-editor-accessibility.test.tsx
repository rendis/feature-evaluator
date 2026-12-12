import userEvent from '@testing-library/user-event';
import { useState } from 'react';

import { BodyVisualEditor } from './body-visual-editor';
import { jsonToVisualNodes } from './external-api-builder-utils';
import { ResponseSchemaVisualTree } from './response-schema-visual-tree';

import { render, screen } from '@/test/test-utils';

const providerProps = { namespaces: ['external-apis'], useRealTranslations: true };

it.each([BodyVisualEditor, ResponseSchemaVisualTree])(
  'gives nested rows distinct names and input IDs in $name',
  (Editor) => {
    const nodes = jsonToVisualNodes({ orders: [{ active: true }], active: false });
    render(
      <Editor
        nodes={nodes}
        rootType="object"
        onChange={vi.fn()}
        addFieldLabel="Agregar campo"
        addItemLabel="Agregar elemento"
        stringValuePlaceholder="Valor"
        numberValuePlaceholder="123"
      />,
      { providerProps },
    );

    const nested = screen.getByRole('textbox', { name: 'Clave de orders[0].active' });
    const root = screen.getByRole('textbox', { name: 'Clave de active' });
    expect(nested.id).toBeTruthy();
    expect(root.id).toBeTruthy();
    expect(nested.id).not.toBe(root.id);
    expect(screen.getByRole('combobox', { name: 'Tipo de orders[0].active' })).toHaveValue(
      'boolean',
    );
    expect(screen.getByRole('combobox', { name: 'Valor de orders[0].active' })).toHaveValue('true');
    expect(screen.getByRole('button', { name: 'Eliminar campo orders[0].active' })).toBeEnabled();
  },
);

function TemplateEditor() {
  const [nodes, setNodes] = useState(() => jsonToVisualNodes({ customer: 'customer_id' }));
  return <BodyVisualEditor nodes={nodes} rootType="object" onChange={setNodes} />;
}

it('names the template toggle and exposes its pressed state to keyboard users', async () => {
  const user = userEvent.setup();
  render(<TemplateEditor />, { providerProps });

  const toggle = screen.getByRole('button', { name: 'Usar marcador en customer', pressed: false });
  toggle.focus();
  await user.keyboard('{Enter}');

  expect(
    screen.getByRole('button', { name: 'Usar marcador en customer', pressed: true }),
  ).toHaveFocus();
  expect(screen.getByRole('textbox', { name: 'Valor de customer' })).toHaveValue('{{customer_id}}');
});
