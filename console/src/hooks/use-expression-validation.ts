import { useCallback, useEffect, useRef, useState } from 'react';

import type { ExpressionValidateResponse } from '@/api/types';

type Validator = (expression: string, signal: AbortSignal) => Promise<ExpressionValidateResponse>;

// Blur and the debounce timer may fire for the same edit. Only one of them
// should send the request, and late replies belong to the old input.
export function useExpressionValidation(value: string, check: Validator, fallback: string) {
  const latest = useRef<{ value: string; controller: AbortController } | null>(null);
  const [error, setError] = useState<{ value: string; message: string } | null>(null);
  const validate = useCallback(
    async (expression: string) => {
      if (!expression.trim() || latest.current?.value === expression) return;
      latest.current?.controller.abort();
      const controller = new AbortController();
      latest.current = { value: expression, controller };
      try {
        const result = await check(expression, controller.signal);
        if (!controller.signal.aborted) {
          setError(result.valid ? null : { value: expression, message: result.error || fallback });
        }
      } catch {
        if (!controller.signal.aborted) {
          latest.current = null;
          setError(null);
        }
      }
    },
    [check, fallback],
  );
  useEffect(() => {
    const timer = window.setTimeout(() => void validate(value), 300);
    return () => {
      window.clearTimeout(timer);
      latest.current?.controller.abort();
      latest.current = null;
    };
  }, [validate, value]);
  return { validationError: error?.value === value ? error.message : null, validate };
}
