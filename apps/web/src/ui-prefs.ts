import type { MantineColorScheme, MantineColorSchemeManager } from '@mantine/core';
import type { PayoutStatus } from './core.ts';
import type { StepId } from './ux-guidance.ts';

/**
 * UI-only preferences stored in dedicated localStorage keys, completely
 * separate from the grant journal/head key (`zgg:v1`).
 */
export const UI_INTRO_COLLAPSED_KEY = 'zgg:ui-intro-collapsed';
export const UI_COLOR_SCHEME_KEY = 'zgg:ui-color-scheme';
export const UI_ENTRY_ROLE_KEY = 'zgg:ui-entry-role';

export type RoleTab = 'committee' | 'treasurer' | 'auditor';
export type EntryRole = 'demo' | 'coordinator' | 'member' | 'treasurer' | 'auditor';

export function isEntryRole(value: unknown): value is EntryRole {
  return (
    value === 'demo' ||
    value === 'coordinator' ||
    value === 'member' ||
    value === 'treasurer' ||
    value === 'auditor'
  );
}

export function readStoredEntryRole(
  storage?: Pick<Storage, 'getItem'> | null
): EntryRole | null {
  try {
    const raw = (
      storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
    )?.getItem(UI_ENTRY_ROLE_KEY);
    return isEntryRole(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function saveStoredEntryRole(
  role: EntryRole | null,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!store) return;
    if (role === null) {
      store.removeItem(UI_ENTRY_ROLE_KEY);
    } else {
      store.setItem(UI_ENTRY_ROLE_KEY, role);
    }
  } catch {
    // storage unavailable: preference stays session-only
  }
}

export function entryRoleToTab(role: EntryRole): RoleTab {
  switch (role) {
    case 'treasurer':
      return 'treasurer';
    case 'auditor':
      return 'auditor';
    case 'demo':
    case 'coordinator':
    case 'member':
      return 'committee';
  }
}

export function isColorScheme(value: unknown): value is MantineColorScheme {
  return value === 'light' || value === 'dark' || value === 'auto';
}

export function readStoredColorScheme(
  storage?: Pick<Storage, 'getItem'> | null
): MantineColorScheme {
  try {
    const raw = (
      storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
    )?.getItem(UI_COLOR_SCHEME_KEY);
    return isColorScheme(raw) ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

export function saveStoredColorScheme(
  value: MantineColorScheme,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    (
      storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
    )?.setItem(UI_COLOR_SCHEME_KEY, value);
  } catch {
    // storage unavailable: preference stays session-only
  }
}

/**
 * Mantine color scheme manager backed by `UI_COLOR_SCHEME_KEY` (`zgg:ui-color-scheme`).
 * Defaults to `'auto'` (OS prefers-color-scheme) and safely tolerates Node SSR test
 * environments where `window` or `localStorage` may be minimal or absent.
 */
export function createSafeColorSchemeManager(): MantineColorSchemeManager {
  let handleStorageEvent: ((event: StorageEvent) => void) | undefined;

  return {
    get: (defaultValue) => {
      if (typeof window === 'undefined') return defaultValue;
      try {
        const stored = window.localStorage?.getItem(UI_COLOR_SCHEME_KEY);
        return isColorScheme(stored) ? stored : defaultValue;
      } catch {
        return defaultValue;
      }
    },
    set: (value) => {
      saveStoredColorScheme(value);
    },
    subscribe: (onUpdate) => {
      if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
        return;
      }
      handleStorageEvent = (event: StorageEvent) => {
        if (event.key === UI_COLOR_SCHEME_KEY && isColorScheme(event.newValue)) {
          onUpdate(event.newValue);
        }
      };
      window.addEventListener('storage', handleStorageEvent);
    },
    unsubscribe: () => {
      if (
        handleStorageEvent &&
        typeof window !== 'undefined' &&
        typeof window.removeEventListener === 'function'
      ) {
        window.removeEventListener('storage', handleStorageEvent);
      }
    },
    clear: () => {
      try {
        if (typeof window !== 'undefined') {
          window.localStorage?.removeItem(UI_COLOR_SCHEME_KEY);
        }
      } catch {
        // ignore
      }
    },
  };
}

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

/**
 * Determine which role should act next from the current verified PayoutStatus.
 * Used to highlight the active role tab and initialize the panel on load.
 */
export function getRecommendedRole(params: {
  status?: PayoutStatus;
  hasBlockedOpenRequest?: boolean;
}): RoleTab {
  switch (params.status) {
    case 'rules-pending':
    case 'voting':
      return 'committee';
    case 'approved':
    case 'request-open':
    case 'sent-claimed':
      return 'treasurer';
    case 'closed':
      return 'auditor';
    case 'blocked':
      return params.hasBlockedOpenRequest ? 'treasurer' : 'committee';
    default:
      return 'committee';
  }
}

/** Map a progress stepper step click to the role panel that handles it. */
export function getRoleForStep(stepId: StepId, status?: PayoutStatus): RoleTab {
  switch (stepId) {
    case 'rules':
    case 'votes':
      return 'committee';
    case 'request':
    case 'sent':
      return 'treasurer';
    case 'closed':
      return status === 'closed' ? 'auditor' : 'treasurer';
  }
}
