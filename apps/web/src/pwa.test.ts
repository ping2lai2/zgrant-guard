import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  THEME_COLOR_DARK,
  THEME_COLOR_LIGHT,
  registerServiceWorker,
  syncThemeColorMeta,
} from './pwa.ts';

const PUBLIC_DIR = new URL('../public/', import.meta.url);
const MANIFEST_URL = new URL('manifest.webmanifest', PUBLIC_DIR);
const SW_URL = new URL('sw.js', PUBLIC_DIR);
const INDEX_HTML_URL = new URL('../index.html', import.meta.url);
const MAIN_TSX_URL = new URL('./main.tsx', import.meta.url);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPngDimensions(fileUrl: URL): { width: number; height: number } {
  const buf = readFileSync(fileUrl);
  expect(buf.subarray(0, 8).equals(PNG_MAGIC), `${fileUrl.pathname} must be a valid PNG`).toBe(
    true
  );
  // IHDR chunk width (bytes 16..19) and height (bytes 20..23), big-endian uint32
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('PWA manifest, icons, HTML meta tags, and service worker', () => {
  it('manifest.webmanifest is valid JSON with required fields and every referenced PNG icon exists with expected dimensions', () => {
    expect(existsSync(MANIFEST_URL)).toBe(true);
    const raw = readFileSync(MANIFEST_URL, 'utf8');
    const manifest = JSON.parse(raw) as {
      name?: string;
      short_name?: string;
      display?: string;
      start_url?: string;
      theme_color?: string;
      background_color?: string;
      icons?: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };

    expect(manifest.name).toBe('ZGrant Guard');
    expect(manifest.short_name).toBe('ZGuard');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('./');
    expect(manifest.theme_color).toBe(THEME_COLOR_DARK);
    expect(manifest.background_color).toBe(THEME_COLOR_DARK);
    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons!.length).toBeGreaterThanOrEqual(4);

    const has192 = manifest.icons!.some((i) => i.sizes === '192x192' && i.type === 'image/png');
    const has512 = manifest.icons!.some((i) => i.sizes === '512x512' && i.type === 'image/png');
    const hasMaskable = manifest.icons!.some((i) => i.purpose?.includes('maskable'));
    expect(has192).toBe(true);
    expect(has512).toBe(true);
    expect(hasMaskable).toBe(true);

    for (const icon of manifest.icons!) {
      const iconUrl = new URL(icon.src.replace(/^\.\//, ''), PUBLIC_DIR);
      expect(existsSync(iconUrl), `Icon missing: ${icon.src}`).toBe(true);
      const dims = readPngDimensions(iconUrl);
      const [expectedW, expectedH] = icon.sizes.split('x').map(Number);
      expect(dims.width).toBe(expectedW);
      expect(dims.height).toBe(expectedH);
    }

    const appleIconUrl = new URL('icons/apple-touch-icon.png', PUBLIC_DIR);
    expect(existsSync(appleIconUrl)).toBe(true);
    expect(readPngDimensions(appleIconUrl)).toEqual({ width: 180, height: 180 });
  });

  it('index.html includes manifest link, apple-touch-icon, light/dark theme-color metas, and viewport-fit=cover', () => {
    const html = readFileSync(INDEX_HTML_URL, 'utf8');
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('rel="manifest"');
    expect(html).toContain('manifest.webmanifest');
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).toContain('apple-touch-icon.png');
    expect(html).toContain(`name="theme-color" content="${THEME_COLOR_DARK}"`);
    expect(html).toContain(`name="theme-color" content="${THEME_COLOR_LIGHT}"`);
    expect(html).toContain('prefers-color-scheme: dark');
    expect(html).toContain('prefers-color-scheme: light');
  });

  it('public/sw.js uses a versioned cache, network-first for index.html, and never touches localStorage', () => {
    expect(existsSync(SW_URL)).toBe(true);
    const sw = readFileSync(SW_URL, 'utf8');
    expect(sw).toMatch(/CACHE_NAME\s*=\s*['"]zgg-shell-v\d+['"]/);
    expect(sw).toContain('index.html');
    expect(sw).toContain('fetch(request)');
    expect(sw).toContain('caches.delete');
    expect(sw).not.toMatch(/\blocalStorage\b/);
  });

  it('registers the service worker only in production builds (import.meta.env.PROD)', async () => {
    const register = vi.fn().mockResolvedValue({ scope: './' });
    const fakeNav = { serviceWorker: { register } };

    // Non-production: must NOT register
    const devResult = await registerServiceWorker({ isProd: false, nav: fakeNav });
    expect(devResult).toBeNull();
    expect(register).not.toHaveBeenCalled();

    // Production: registers ./sw.js
    const prodResult = await registerServiceWorker({ isProd: true, nav: fakeNav });
    expect(prodResult).toEqual({ scope: './' });
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith('./sw.js');

    // Unsupported browser: returns null without throwing
    expect(await registerServiceWorker({ isProd: true, nav: {} })).toBeNull();

    // Registration failure: swallowed gracefully
    const failingNav = {
      serviceWorker: { register: vi.fn().mockRejectedValue(new Error('offline')) },
    };
    expect(await registerServiceWorker({ isProd: true, nav: failingNav })).toBeNull();

    // main.tsx gates SW registration on import.meta.env.PROD
    const mainSource = readFileSync(MAIN_TSX_URL, 'utf8');
    expect(mainSource).toContain('import.meta.env.PROD');
    expect(mainSource).toContain('registerServiceWorker');
  });

  it('syncThemeColorMeta updates theme-color meta elements for dark and light modes', () => {
    const attrs = new Map<string, string>();
    const fakeMeta = {
      setAttribute(name: string, value: string) {
        attrs.set(name, value);
      },
    };
    const fakeDoc = {
      querySelectorAll: () => [fakeMeta] as unknown as NodeListOf<Element>,
    };

    syncThemeColorMeta('dark', fakeDoc);
    expect(attrs.get('content')).toBe(THEME_COLOR_DARK);
    syncThemeColorMeta('light', fakeDoc);
    expect(attrs.get('content')).toBe(THEME_COLOR_LIGHT);
  });
});
