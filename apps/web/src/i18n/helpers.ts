/**
 * Tiny typed i18n helpers (no external i18n library).
 *
 * A dictionary entry is either a plain template string with `{placeholders}`
 * or a function that receives the interpolation arguments and returns the
 * final string. Function entries are used where a language needs its own
 * plural or word-order logic (Russian and Kazakh).
 */

export type I18nArgs = Readonly<Record<string, string | number>>;

export type Phrase = string | ((args: I18nArgs) => string);

export function interpolate(template: string, args: I18nArgs): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    const value = args[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Russian plural forms (one / few / many):
 * 1 голос, 2 голоса, 5 голосов, 21 голос, 22 голоса, 25 голосов.
 */
export function pluralRu(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/**
 * Kazakh: after numerals the singular counting form is used regardless of the
 * number (1 дауыс, 2 дауыс, 5 дауыс). Phrases without an adjacent numeral are
 * phrased directly in the dictionary, so this helper only covers counted nouns.
 */
export function pluralKk(_count: number, singularForm: string): string {
  return singularForm;
}
