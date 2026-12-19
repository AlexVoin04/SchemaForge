import ru from './ru.json';
import en from './en.json';

export type Locale = 'ru' | 'en';
export type TranslationKey = keyof typeof ru;

const dictionaries: Record<Locale, Record<string, string>> = {
  ru,
  en,
};

export function translate(
  locale: Locale,
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  const dict = dictionaries[locale] ?? ru;
  let template = dict[key] ?? ru[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      template = template.replaceAll(`{${k}}`, String(v));
    }
  }
  return template;
}
