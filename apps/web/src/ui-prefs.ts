import type { PayoutStatus } from './core.ts';
import type { StepId } from './ux-guidance.ts';

/**
 * UI-only preferences stored in dedicated localStorage keys, completely
 * separate from the grant journal/head key (`zgg:v1`).
 */
export const UI_INTRO_COLLAPSED_KEY = 'zgg:ui-intro-collapsed';

export type RoleTab = 'committee' | 'treasurer' | 'auditor';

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
