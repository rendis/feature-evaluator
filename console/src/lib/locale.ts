import { readPreference, writePreference } from './preferences';

const LOCALE_KEY = 'fe-locale';

export type AppLocale = 'es' | 'en';

export function normalizeAppLocale(locale?: string | null): AppLocale {
  if (!locale) {
    return 'es';
  }

  return locale.toLowerCase().startsWith('en') ? 'en' : 'es';
}

export function readLocale(): AppLocale {
  const value = readPreference(LOCALE_KEY);
  if (!value) return 'es';
  try {
    const locale: unknown = JSON.parse(value)?.state?.locale;
    return normalizeAppLocale(typeof locale === 'string' ? locale : null);
  } catch {
    return 'es';
  }
}

export function saveLocale(locale: AppLocale) {
  writePreference(LOCALE_KEY, JSON.stringify({ state: { locale }, version: 0 }));
}
