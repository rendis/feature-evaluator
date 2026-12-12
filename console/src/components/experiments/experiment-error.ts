import type { TFunction } from 'i18next';

import { ApiClientError } from '@/api/client';
import { getVisibleErrorMessage } from '@/lib/display-error';

export function experimentErrorMessage(
  error: unknown,
  t: TFunction<'experiments'>,
  fallback: string,
) {
  const message = getVisibleErrorMessage(error, t(fallback));
  if (!(error instanceof ApiClientError)) return message;
  return t(`apiErrors.${error.messageKey.replace(/^error\./, '')}`, { defaultValue: message });
}
