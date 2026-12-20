export const THEME_COLOR_DARK = '#090d16';
export const THEME_COLOR_LIGHT = '#f8fafc';

export interface ServiceWorkerContainerLike {
  register: (scriptURL: string) => Promise<unknown>;
}

export interface NavigatorLike {
  serviceWorker?: ServiceWorkerContainerLike;
}

export interface RegisterServiceWorkerOptions {
  /** Only register in production builds (`import.meta.env.PROD`). */
  isProd?: boolean;
  /** Override navigator for unit testing. */
  nav?: NavigatorLike | null;
  /** Relative URL of the hand-written service worker script. */
  swUrl?: string;
}

/**
 * Registers the minimal app-shell service worker in production builds only.
 * Never throws if service workers are unsupported or registration fails.
 */
export async function registerServiceWorker(
  options: RegisterServiceWorkerOptions = {}
): Promise<unknown | null> {
  const isProd = options.isProd ?? Boolean(import.meta.env?.PROD);
  if (!isProd) return null;

  const nav =
    options.nav !== undefined
      ? options.nav
      : typeof navigator !== 'undefined'
        ? navigator
        : null;
  if (!nav?.serviceWorker || typeof nav.serviceWorker.register !== 'function') {
    return null;
  }

  const swUrl = options.swUrl ?? './sw.js';
  try {
    return await nav.serviceWorker.register(swUrl);
  } catch {
    return null;
  }
}

/**
 * Syncs the active color scheme to `<meta name="theme-color">` so installed PWAs
 * and mobile browser chrome reflect manual light/dark toggles immediately.
 */
export function syncThemeColorMeta(
  scheme: 'light' | 'dark',
  doc: Pick<Document, 'querySelectorAll'> | null = typeof document !== 'undefined' ? document : null
): void {
  if (!doc || typeof doc.querySelectorAll !== 'function') return;
  const color = scheme === 'dark' ? THEME_COLOR_DARK : THEME_COLOR_LIGHT;
  const metas = doc.querySelectorAll('meta[name="theme-color"]');
  for (const meta of metas) {
    meta.setAttribute('content', color);
  }
}
