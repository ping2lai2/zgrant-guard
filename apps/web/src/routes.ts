import { ID_RE } from './core.ts';
import { readShareLinkHash } from './share-link.ts';

/**
 * Dedicated localStorage key mapping grantId -> coordinatorToken.
 * Strictly separate from journal storage (`zgg:v1`) and committee key storage (`zgg:committee-key:v1`).
 */
export const COORD_TOKENS_STORAGE_KEY = 'zgg:coord-tokens:v1';

const TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;

export type AppRoute =
  | { kind: 'landing' }
  | { kind: 'create' }
  | { kind: 'demo' }
  | { kind: 'grant'; grantId: string }
  | { kind: 'invite'; grantId: string; memberId: string; inviteToken: string }
  | { kind: 'coord'; grantId: string; coordToken: string };

/**
 * Parse a location hash into an AppRoute.
 *
 * Compatibility rule:
 * - When `hasBrowserLocation` is false (e.g. legacy SSR unit tests with no `window.location`),
 *   defaults to `{ kind: 'demo' }` so existing offline/demo tests run identically.
 * - `#zgg=...` share links also route to `{ kind: 'demo' }` (the offline bundle view).
 * - `#/demo` routes to `{ kind: 'demo' }`.
 * - `#/` or `''` or `'#'` in a browser routes to `{ kind: 'landing' }`.
 */
export function parseHashRoute(
  locationHash: string | null | undefined,
  hasBrowserLocation: boolean
): AppRoute {
  if (!hasBrowserLocation) {
    return { kind: 'demo' };
  }
  const raw = typeof locationHash === 'string' ? locationHash : '';
  if (readShareLinkHash(raw) !== null) {
    return { kind: 'demo' };
  }
  const stripped = raw.startsWith('#') ? raw.slice(1) : raw;
  const trimmed = stripped.trim();

  if (trimmed === '' || trimmed === '/') {
    return { kind: 'landing' };
  }

  const clean = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const pathOnly = clean.split('?')[0] ?? clean;
  const segments = pathOnly
    .split('/')
    .filter((s) => s.length > 0)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });

  if (segments.length === 0) {
    return { kind: 'landing' };
  }
  if (segments[0] === 'demo' && segments.length === 1) {
    return { kind: 'demo' };
  }
  if (segments[0] === 'create' && segments.length === 1) {
    return { kind: 'create' };
  }
  if (segments[0] === 'g' && segments.length >= 2) {
    const grantId = segments[1]!;
    if (!ID_RE.test(grantId)) {
      return { kind: 'landing' };
    }
    if (segments.length === 2) {
      return { kind: 'grant', grantId };
    }
    if (segments.length === 5 && segments[2] === 'invite') {
      const memberId = segments[3]!;
      const inviteToken = segments[4]!;
      if (ID_RE.test(memberId) && TOKEN_RE.test(inviteToken)) {
        return { kind: 'invite', grantId, memberId, inviteToken };
      }
      return { kind: 'landing' };
    }
    if (segments.length === 4 && segments[2] === 'coord') {
      const coordToken = segments[3]!;
      if (TOKEN_RE.test(coordToken)) {
        return { kind: 'coord', grantId, coordToken };
      }
      return { kind: 'landing' };
    }
  }

  return { kind: 'landing' };
}

/**
 * Parse a user-entered grant link or bare grant ID on the Landing page ("Open a grant").
 * Accepts:
 * - Bare grant ID: `zcg-2026-01`
 * - Hash route: `#/g/zcg-2026-01`, `/#/g/zcg-2026-01`, `g/zcg-2026-01`
 * - Invite or coordinator link (full URL or hash fragment)
 */
export function parseOpenGrantInput(raw: string): Exclude<AppRoute, { kind: 'landing' | 'create' | 'demo' }> | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  if (ID_RE.test(trimmed)) {
    return { kind: 'grant', grantId: trimmed };
  }

  let candidateHash = trimmed;
  const hashIdx = trimmed.indexOf('#');
  if (hashIdx >= 0) {
    candidateHash = trimmed.slice(hashIdx);
  } else if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsedUrl = new URL(trimmed);
      candidateHash = parsedUrl.hash || parsedUrl.pathname;
    } catch {
      return null;
    }
  }

  const route = parseHashRoute(candidateHash, true);
  if (route.kind === 'grant' || route.kind === 'invite' || route.kind === 'coord') {
    return route;
  }
  return null;
}

export function routeToHash(route: AppRoute): string {
  switch (route.kind) {
    case 'landing':
      return '#/';
    case 'create':
      return '#/create';
    case 'demo':
      return '#/demo';
    case 'grant':
      return `#/g/${encodeURIComponent(route.grantId)}`;
    case 'invite':
      return `#/g/${encodeURIComponent(route.grantId)}/invite/${encodeURIComponent(route.memberId)}/${encodeURIComponent(route.inviteToken)}`;
    case 'coord':
      return `#/g/${encodeURIComponent(route.grantId)}/coord/${encodeURIComponent(route.coordToken)}`;
  }
}

export function currentBaseUrl(): string {
  if (typeof window !== 'undefined' && window.location) {
    const loc = window.location;
    const origin = typeof loc.origin === 'string' && loc.origin !== 'null' ? loc.origin : '';
    const pathname = typeof loc.pathname === 'string' ? loc.pathname : '/';
    return `${origin}${pathname}`;
  }
  return '';
}

export function buildGrantUrl(grantId: string, baseUrl?: string): string {
  return `${baseUrl ?? currentBaseUrl()}${routeToHash({ kind: 'grant', grantId })}`;
}

export function buildInviteUrl(
  grantId: string,
  memberId: string,
  inviteToken: string,
  baseUrl?: string
): string {
  return `${baseUrl ?? currentBaseUrl()}${routeToHash({
    kind: 'invite',
    grantId,
    memberId,
    inviteToken,
  })}`;
}

export function buildCoordinatorUrl(
  grantId: string,
  coordToken: string,
  baseUrl?: string
): string {
  return `${baseUrl ?? currentBaseUrl()}${routeToHash({
    kind: 'coord',
    grantId,
    coordToken,
  })}`;
}

export function readCurrentRoute(): AppRoute {
  if (
    typeof window === 'undefined' ||
    !window.location ||
    typeof window.location.hash !== 'string'
  ) {
    return { kind: 'demo' };
  }
  return parseHashRoute(window.location.hash, true);
}

export function navigateToRoute(route: AppRoute): void {
  const hash = routeToHash(route);
  if (typeof window !== 'undefined' && window.location) {
    window.location.hash = hash;
  }
}

function readCoordTokenMap(storage?: Pick<Storage, 'getItem'> | null): Record<string, string> {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    const raw = store?.getItem(COORD_TOKENS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (ID_RE.test(k) && typeof v === 'string' && TOKEN_RE.test(v)) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function readCoordinatorToken(
  grantId: string,
  storage?: Pick<Storage, 'getItem'> | null
): string | null {
  if (!ID_RE.test(grantId)) return null;
  const map = readCoordTokenMap(storage);
  return map[grantId] ?? null;
}

export function saveCoordinatorToken(
  grantId: string,
  token: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
): boolean {
  if (!ID_RE.test(grantId) || !TOKEN_RE.test(token)) return false;
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!store) return false;
    const map = readCoordTokenMap(store);
    map[grantId] = token;
    store.setItem(COORD_TOKENS_STORAGE_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

export function clearCoordinatorToken(
  grantId: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!store) return;
    const map = readCoordTokenMap(store);
    if (!(grantId in map)) return;
    delete map[grantId];
    store.setItem(COORD_TOKENS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // best-effort cleanup
  }
}
