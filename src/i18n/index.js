import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import en from './locales/en.json';
import es from './locales/es.json';

// Each design area keeps its own strings in locales/areas/<area>.en.json and
// <area>.es.json, merged over the main files (an area may also override a main
// key). That way areas can be worked on side by side without editing one file.
const areaFiles = import.meta.glob('./locales/areas/*.json', { eager: true, import: 'default' });
function mergeInto(target, source) {
    for (const [key, value] of Object.entries(source)) {
        if (value && typeof value === 'object' && !Array.isArray(value) && target[key] && typeof target[key] === 'object') mergeInto(target[key], value);
        else target[key] = value;
    }
}
for (const [path, strings] of Object.entries(areaFiles).sort(([a], [b]) => a.localeCompare(b))) {
    if (path.endsWith('.en.json')) mergeInto(en, strings);
    else if (path.endsWith('.es.json')) mergeInto(es, strings);
}

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: en },
      es: { translation: es },
    },
    fallbackLng: 'en',
    interpolation: {
      escapeValue: false,
    },
    detection: {
      order: ['localStorage'],
      lookupLocalStorage: 'bies_language',
      caches: ['localStorage'],
    },
  });

export default i18n;
