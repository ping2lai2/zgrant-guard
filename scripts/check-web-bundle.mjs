// The built browser bundle contains no Node-only loader, and the vendored
// unified-address decoder works inside it (selfcheck entry: Orchard UA => PASS).
import { readdirSync, readFileSync } from 'node:fs';
const dist = new URL('../apps/web/dist/', import.meta.url);
const assets = new URL('assets/', dist);
for (const f of readdirSync(assets).filter((f) => f.endsWith('.js'))) {
  if (/node:module|createRequire/.test(readFileSync(new URL(f, assets), 'utf8'))) {
    throw new Error(`${f} references node:module/createRequire`);
  }
}
const manifest = JSON.parse(readFileSync(new URL('.vite/manifest.json', dist), 'utf8'));
const entry = Object.values(manifest).find((e) => e.isEntry && e.src === 'selfcheck.html');
if (!entry) throw new Error('selfcheck entry missing from manifest');
const el = { textContent: '' };
globalThis.document = {
  getElementById: () => el,
  createElement: () => ({ relList: { supports: () => true } }),
  querySelectorAll: () => [],
};
globalThis.MutationObserver = class { observe() {} };
await import(new URL(entry.file, dist).href);
console.log(el.textContent);
if (globalThis.__ZGG_SELFCHECK__ !== true) process.exit(1);
