/**
 * Tiny typed i18n core: language state, storage persistence, and lookup.
 * No i18n library. The UI language is stored under its own localStorage key
 * (`zgg:ui-lang`), entirely separate from the grant journal/head keys
 * (`zgg:v1`), and never touches the journal payload or exported bundles.
 */
import { en } from './en.ts';
import type { Dictionary, Key } from './en.ts';
import { ru } from './ru.ts';
import { kk } from './kk.ts';
import { interpolate } from './helpers.ts';
import type { I18nArgs } from './helpers.ts';

export type Lang = 'en' | 'ru' | 'kk';

export const SUPPORTED_LANGS: readonly Lang[] = ['en', 'ru', 'kk'];

/** Short autonyms (kept for backwards compatibility). */
export const LANG_LABELS: Record<Lang, string> = { en: 'EN', ru: 'RU', kk: 'ҚАЗ' };

/** Full autonyms displayed in the language dropdown. */
export const LANG_AUTONYMS: Record<Lang, string> = {
  en: 'English',
  ru: 'Русский',
  kk: 'Қазақша',
};

/** Own storage key; never nested inside the grant journal/head keys. */
export const UI_LANG_STORAGE_KEY = 'zgg:ui-lang';

export const DICTIONARIES: Record<Lang, Dictionary> = { en, ru, kk };

export function isLang(value: unknown): value is Lang {
  return value === 'en' || value === 'ru' || value === 'kk';
}

/** Look up a key in a dictionary: interpolates `{placeholders}` for strings and
 *  invokes function phrases with the args (used for language-specific plurals). */
export function translate(dict: Dictionary, key: Key, args?: I18nArgs): string {
  const phrase = dict[key];
  if (phrase === undefined) return String(key);
  if (typeof phrase === 'function') return phrase(args ?? {});
  return args ? interpolate(phrase, args) : phrase;
}

/** Read the persisted UI language; defaults to English, tolerates storage errors. */
export function readStoredLang(storage?: Pick<Storage, 'getItem'> | null): Lang {
  try {
    const raw = (storage ?? (typeof window !== 'undefined' ? window.localStorage : null))?.getItem(
      UI_LANG_STORAGE_KEY
    );
    return isLang(raw) ? raw : 'en';
  } catch {
    return 'en';
  }
}

/** Persist the UI language under its own key; no-op when storage is unavailable. */
export function saveStoredLang(lang: Lang, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    (storage ?? (typeof window !== 'undefined' ? window.localStorage : null))?.setItem(
      UI_LANG_STORAGE_KEY,
      lang
    );
  } catch {
    // storage unavailable: language stays session-only
  }
}

/** Keep `<html lang>` in sync with the active language. */
export function applyHtmlLang(
  lang: Lang,
  doc?: Pick<Document, 'documentElement'> | null
): void {
  const documentLike = doc ?? (typeof document !== 'undefined' ? document : null);
  if (documentLike && documentLike.documentElement) {
    documentLike.documentElement.lang = lang;
  }
}

export type { Dictionary, Key };
export type { I18nArgs, Phrase } from './helpers.ts';
