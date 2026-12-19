// T0 placeholder (replaced by T4): proves @zgg/core + @zgg/zip321 run in the browser bundle.
import { isOrchardTestnetUA } from '@zgg/core';

const UA = 'utest1pmslle44wr0egglc2ec6dxglu6k3qmca2xkrmpcfr8hl5kqpkt9mwxy5lu00qut7xke3sudxtckm5l0x7f2yk3403peep4hppykhh5jn';
const ok = isOrchardTestnetUA(UA);
const root = document.getElementById('root');
if (root) root.textContent = `ZGrant Guard scaffold. Orchard UA check in browser: ${ok ? 'PASS' : 'FAIL'}`;
(globalThis as Record<string, unknown>).__ZGG_SELFCHECK__ = ok;
