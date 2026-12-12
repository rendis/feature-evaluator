import i18n from 'i18next';
import HttpBackend from 'i18next-http-backend';
import { initReactI18next } from 'react-i18next';

import { normalizeAppLocale, readLocale } from '@/lib/locale';

i18n.on('languageChanged', (locale) => {
  document.documentElement.lang = normalizeAppLocale(locale);
});

await i18n
  .use(HttpBackend)
  .use(initReactI18next)
  .init({
    lng: readLocale(),
    fallbackLng: 'es',
    ns: ['common'],
    defaultNS: 'common',
    backend: {
      loadPath: `${import.meta.env.BASE_URL}assets/locales/{{lng}}/{{ns}}.json`,
    },
    interpolation: {
      escapeValue: false,
    },
    react: {
      useSuspense: true,
    },
  });

export default i18n;
