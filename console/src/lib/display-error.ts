import i18n from 'i18next';

import { ApiClientError } from '@/api/client';

export function getVisibleErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    const key = /^error\.([a-zA-Z0-9]+)$/.exec(error.messageKey)?.[1];
    if (key && i18n.isInitialized && i18n.exists(`common:errors.${key}`)) {
      return i18n.t(`common:errors.${key}`);
    }
    return error.message || fallback;
  }

  return fallback;
}
