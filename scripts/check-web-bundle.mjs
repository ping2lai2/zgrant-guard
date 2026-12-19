// T0 check: the built browser bundle contains no Node-only loader and the
// vendored unified-address decoder works inside it (Orchard UA => PASS).
import { readdirSync, readFileSync } from 'node:fs';
const dir = new URL('../apps/web/dist/assets/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
for (const f of files) {
  const src = readFileSync(new URL(f, dir), 'utf8');
  if (/node:module|createRequire/.test(src)) throw new Error(`${f} references node:module/createRequire`);
}
const el = { textContent: '' };
globalThis.document = { getElementById: () => el, createElement: () => ({ relList: { supports: () => true } }), querySelectorAll: () => [] };
globalThis.MutationObserver = class { observe() {} };
for (const f of files) await import(new URL(f, dir).href);
console.log(el.textContent);
if (globalThis.__ZGG_SELFCHECK__ !== true) process.exit(1);
