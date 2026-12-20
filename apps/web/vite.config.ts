import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** Replace invite/coord capability tokens in a URL with REDACTED. */
export function redactCapabilityTokens(url: string): string {
  return url.replace(/([?&](?:invite|coord)=)[^&#]*/g, '$1REDACTED');
}

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        // Vite logs the request URL on upstream errors; redact capability tokens
        // (?invite= / ?coord=) first. Our listener runs before Vite's logger.
        configure(proxy) {
          proxy.on('error', (_err, req) => {
            if (req && typeof req.url === 'string') req.url = redactCapabilityTokens(req.url);
          });
        },
      },
    },
  },
  // `vite preview` (production build, service worker active) needs the same /api relay.
  preview: {
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        // Vite logs the request URL on upstream errors; redact capability tokens
        // (?invite= / ?coord=) first. Our listener runs before Vite's logger.
        configure(proxy) {
          proxy.on('error', (_err, req) => {
            if (req && typeof req.url === 'string') req.url = redactCapabilityTokens(req.url);
          });
        },
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    manifest: true,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('index.html', import.meta.url)),
        selfcheck: fileURLToPath(new URL('selfcheck.html', import.meta.url)),
      },
    },
  },
});
