import { ResponseExpressionEditor } from './response-expression-editor';

import { externalApisApi } from '@/api/external-apis';
import { render, screen, waitFor } from '@/test/test-utils';

afterEach(() => vi.restoreAllMocks());

it('keeps the editor in sync with changed props and drops a late validation error', async () => {
  let completeOldValidation: ((response: { valid: boolean; error: string }) => void) | undefined;
  const oldValidation = new Promise<{ valid: boolean; error: string }>((resolve) => {
    completeOldValidation = resolve;
  });
  vi.spyOn(externalApisApi, 'expressionProfile').mockRejectedValue(
    new Error('Use fallback profile'),
  );
  const validate = vi
    .spyOn(externalApisApi, 'validateExpression')
    .mockReturnValueOnce(oldValidation)
    .mockResolvedValue({ valid: true });
  const onChange = vi.fn();

  const { rerender } = render(
    <ResponseExpressionEditor value="response.body ==" onChange={onChange} />,
  );
  await waitFor(() =>
    expect(validate).toHaveBeenCalledWith('response.body ==', expect.any(AbortSignal)),
  );

  rerender(<ResponseExpressionEditor value="response.status == 200" onChange={onChange} />);
  expect(screen.getByRole('textbox', { name: 'fields.expression' })).toHaveTextContent(
    'response.status == 200',
  );
  await waitFor(() =>
    expect(validate).toHaveBeenCalledWith('response.status == 200', expect.any(AbortSignal)),
  );
  expect(validate.mock.calls[0][1]?.aborted).toBe(true);
  if (!completeOldValidation) throw new Error('Expected a pending validation');
  completeOldValidation({ valid: false, error: 'previous expression error' });
  await oldValidation;

  expect(screen.queryByText('previous expression error')).not.toBeInTheDocument();
  expect(onChange).not.toHaveBeenCalled();
});
