// Build-time self-check entry (owned by Opus, not part of the app UI):
// proves @zgg/core + @zgg/zip321 (vendored UA decoder) run inside the browser bundle.
// Checked by scripts/check-web-bundle.mjs; open /selfcheck.html in a browser for a manual check.
import { isOrchardTestnetUA } from '@zgg/core';

const UA = 'utest1pmslle44wr0egglc2ec6dxglu6k3qmca2xkrmpcfr8hl5kqpkt9mwxy5lu00qut7xke3sudxtckm5l0x7f2yk3403peep4hppykhh5jn';
const ok = isOrchardTestnetUA(UA);
const el = document.getElementById('selfcheck');
if (el) el.textContent = `Orchard UA check in browser: ${ok ? 'PASS' : 'FAIL'}`;
(globalThis as Record<string, unknown>).__ZGG_SELFCHECK__ = ok;
