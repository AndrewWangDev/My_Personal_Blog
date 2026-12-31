export const LANG_LOCALES: Record<string, string> = {
  zh: 'zh-CN',
  en: 'en-US',
  'zh-tw': 'zh-TW',
  ja: 'ja-JP',
  de: 'de-DE',
};

export function getLocaleForLang(lang: string): string {
  return LANG_LOCALES[lang] || 'en-US';
}

export function formatMessage(
  template: string,
  params: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (
    Object.hasOwn(params, key) ? String(params[key]) : match
  ));
}
