/**
 * UI-only preferences stored in dedicated localStorage keys, completely
 * separate from the grant journal/head key (`zgg:v1`).
 */
export const UI_INTRO_COLLAPSED_KEY = 'zgg:ui-intro-collapsed';

export function readIntroCollapsed(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const raw = (storage ?? (typeof window !== 'undefined' ? window.localStorage : null))?.getItem(
      UI_INTRO_COLLAPSED_KEY
    );
    return raw === '1';
  } catch {
    return false;
  }
}

export function saveIntroCollapsed(
  collapsed: boolean,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    (storage ?? (typeof window !== 'undefined' ? window.localStorage : null))?.setItem(
      UI_INTRO_COLLAPSED_KEY,
      collapsed ? '1' : '0'
    );
  } catch {
    // storage unavailable: preference stays session-only
  }
}
