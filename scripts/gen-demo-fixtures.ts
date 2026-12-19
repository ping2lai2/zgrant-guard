// Regenerates fixtures/demo/{rules,decision,decision.tampered,*.DEMO.key}.json.
// DEMO ONLY: keys are public test fixtures, never use them for anything real.
// Deterministic: secret keys are sha256("zgg-demo-key:" + id).
import { writeFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { rulesHash, validateDecision, validateRules } from '../packages/core/src/index.ts';
import type { Decision, Rules } from '../packages/core/src/index.ts';

// Public donation addresses of testnet faucets (Orchard-only UAs), used as demo recipients.
export const RECIPIENT_A = 'utest1pmslle44wr0egglc2ec6dxglu6k3qmca2xkrmpcfr8hl5kqpkt9mwxy5lu00qut7xke3sudxtckm5l0x7f2yk3403peep4hppykhh5jn';
export const RECIPIENT_B = 'utest1ymhg0safk7cxr2pfygwknmjy304gw0et6430fnxpyjcg9z6f4ep9fvf36axztphnnrnl0neekh2h009jdfuzs4xhr3gftxde267raprwt42a203hxg0udy7e897l4ncc9ea9s0lh80vvdredgvmqac8rtfsvmd04kealacw9dpzcwxl8qnfsww7j9cuqk0d9v25mc5azc2qsvq6r3af';

const dir = new URL('../fixtures/demo/', import.meta.url);
const people = [
  { id: 'aliya', name: 'Aliya (DEMO)' },
  { id: 'boris', name: 'Boris (DEMO)' },
  { id: 'dana', name: 'Dana (DEMO)' },
];
const members = people.map((p) => {
  const secretKey = sha256(new TextEncoder().encode(`zgg-demo-key:${p.id}`));
  const pubkey = bytesToHex(ed25519.getPublicKey(secretKey));
  writeFileSync(
    new URL(`${p.id}.DEMO.key.json`, dir),
    JSON.stringify({ warning: 'DEMO KEY - PUBLIC TEST FIXTURE - NEVER USE FOR REAL FUNDS OR DECISIONS', memberId: p.id, secretKey: bytesToHex(secretKey), pubkey }, null, 2) + '\n'
  );
  return { id: p.id, name: p.name, pubkey };
});

const rules: Rules = {
  version: 1,
  grantId: 'demo-grant',
  members,
  threshold: 2,
  recusals: [{ milestoneId: 'm1', memberId: 'aliya' }],
};
const rv = validateRules(rules);
if (!rv.ok) throw new Error(rv.errors.join('; '));

const decision: Decision = {
  v: 1,
  grantId: 'demo-grant',
  milestoneId: 'm1',
  rulesHash: rulesHash(rules),
  network: 'test',
  recipient: RECIPIENT_A,
  amountZat: '1000000',
  memo: 'Milestone 1 payout (DEMO)',
};
const tampered: Decision = { ...decision, recipient: RECIPIENT_B };
for (const d of [decision, tampered]) {
  const v = validateDecision(d, rules);
  if (!v.ok) throw new Error(v.errors.join('; '));
}
const w = (name: string, v: unknown) => writeFileSync(new URL(name, dir), JSON.stringify(v, null, 2) + '\n');
w('rules.json', rules);
w('decision.json', decision);
w('decision.tampered.json', tampered);
console.log('rulesHash', rulesHash(rules));
