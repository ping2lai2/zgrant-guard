// Regenerates fixtures/demo/bundle.{valid,approval-only,tampered,broken,rules-pending}.json
// from the DEMO fixtures.
// valid: full flow (all three members endorse the rules, boris+dana approve, request opened,
//        demo txid claimed, closed) -> zgg verify exit 0
// approval-only: rules endorsed, quorum, no request -> exit 0
// tampered: chain intact, but the opened request pays decision.tampered's recipient -> exit 1
// broken: valid bundle with the last journal entry edited (head mismatch) -> exit 2
// rules-pending: approvals but fewer than threshold rules-signatures -> exit 1
import { readFileSync, writeFileSync } from 'node:fs';
import {
  appendEntry, buildRequest, decisionHash, entryHash, exportBundle, signDecision, signRules,
  rulesHash, hexToBytes,
} from '../packages/core/src/index.ts';
import type { Decision, JournalEntry, Rules } from '../packages/core/src/index.ts';

const dir = new URL('../fixtures/demo/', import.meta.url);
const read = (n: string) => JSON.parse(readFileSync(new URL(n, dir), 'utf8'));
const rules: Rules = read('rules.json');
const decision: Decision = read('decision.json');
const tampered: Decision = read('decision.tampered.json');
const key = (id: string) => hexToBytes(read(`${id}.DEMO.key.json`).secretKey);
const h = decisionHash(decision);
const rh = rulesHash(rules);
const t0 = Date.parse('2026-12-20T09:00:00Z');
let n = 0;
const at = () => new Date(t0 + 60_000 * n++).toISOString();

// Contract v2 (K1): all three DEMO members endorse the rules right after rules-fixed.
// Aliya is recused on m1 but recusal is per milestone, so her endorsement counts.
const endorse = (j: JournalEntry[], ids: readonly string[]) => {
  let out = j;
  for (const id of ids) out = appendEntry(out, 'rules-signature', signRules(rh, id, key(id)), at());
  return out;
};

const base = appendEntry([], 'rules-fixed', { rules }, at());
let j: JournalEntry[] = endorse(base, ['aliya', 'boris', 'dana']);
for (const id of ['boris', 'dana']) j = appendEntry(j, 'approval', signDecision(h, id, key(id)), at());
const approvalOnly = exportBundle(j, [decision]);

const openFor = (uri: string) => {
  let k = appendEntry(j, 'request-opened', { decisionHash: h, uri }, at());
  k = appendEntry(k, 'paid-claimed', { txid: 'demo-txid-not-a-real-payment', demo: true }, at());
  return appendEntry(k, 'closed', {}, at());
};
const valid = exportBundle(openFor(buildRequest(decision)), [decision]);
const bad = exportBundle(openFor(buildRequest(tampered)), [decision]);
const broken = structuredClone(valid);
const last = broken.journal[broken.journal.length - 1];
broken.journal[broken.journal.length - 1] = { ...last, at: '2026-12-20T23:59:00.000Z' } as JournalEntry;
if (entryHash(broken.journal.at(-1)!) === broken.head.hash) throw new Error('broken bundle is not broken');

// rules-pending: only one endorsement (threshold is 2), so the two approvals do not count.
let pendingJournal: JournalEntry[] = endorse(base, ['aliya']);
for (const id of ['boris', 'dana']) {
  pendingJournal = appendEntry(pendingJournal, 'approval', signDecision(h, id, key(id)), at());
}
const rulesPending = exportBundle(pendingJournal, [decision]);

const w = (name: string, v: unknown) => writeFileSync(new URL(name, dir), JSON.stringify(v, null, 2) + '\n');
w('bundle.valid.json', valid);
w('bundle.approval-only.json', approvalOnly);
w('bundle.tampered.json', bad);
w('bundle.broken.json', broken);
w('bundle.rules-pending.json', rulesPending);
console.log('decisionHash', h);
console.log('rulesHash', rh);
