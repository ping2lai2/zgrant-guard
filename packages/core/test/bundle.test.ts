import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  appendEntry,
  buildRequest,
  decisionHash,
  entryHash,
  exportBundle,
  hexToBytes,
  rulesHash,
  signDecision,
  verifyBundle,
  verifyJournal,
} from '../src/index.ts';
import type { Approval, Bundle, Decision, JournalEntry, Rules } from '../src/index.ts';

const fx = (name: string) => JSON.parse(readFileSync(new URL(`../../../fixtures/demo/${name}`, import.meta.url), 'utf8'));
const rules: Rules = fx('rules.json');
const decision: Decision = fx('decision.json');
const tampered: Decision = fx('decision.tampered.json');
type KeyId = 'aliya' | 'boris' | 'dana';
type KeyFile = { memberId: string; secretKey: string; pubkey: string };
const keys: Record<KeyId, KeyFile> = {
  aliya: fx('aliya.DEMO.key.json'),
  boris: fx('boris.DEMO.key.json'),
  dana: fx('dana.DEMO.key.json'),
};
const sk = (id: KeyId): Uint8Array => hexToBytes(keys[id].secretKey);
const approve = (memberId: KeyId, target: Decision = decision): Approval =>
  signDecision(decisionHash(target), memberId, sk(memberId));

const AT = '2026-12-20T00:00:00Z';

function startJournal(): JournalEntry[] {
  return appendEntry([], 'rules-fixed', { rules }, AT);
}

function approvedJournal(target: Decision = decision): JournalEntry[] {
  let journal = startJournal();
  journal = appendEntry(journal, 'approval', approve('boris', target), AT);
  journal = appendEntry(journal, 'approval', approve('dana', target), AT);
  return journal;
}

function requestedJournal(target: Decision = decision): JournalEntry[] {
  let journal = approvedJournal(target);
  journal = appendEntry(
    journal,
    'request-opened',
    { decisionHash: decisionHash(target), uri: buildRequest(target) },
    AT
  );
  return journal;
}

function closedJournal(target: Decision = decision): JournalEntry[] {
  let journal = requestedJournal(target);
  journal = appendEntry(journal, 'paid-claimed', { txid: 'demo-txid-0001', demo: true }, AT);
  journal = appendEntry(journal, 'closed', {}, AT);
  return journal;
}

describe('exportBundle', () => {
  it('exports v1 bundle with the journal head and throws on an empty journal', () => {
    const journal = requestedJournal();
    const bundle = exportBundle(journal, [decision]);
    expect(bundle.v).toBe(1);
    expect(bundle.decisions).toEqual([decision]);
    expect(bundle.journal).toEqual(journal);
    expect(bundle.head).toEqual({
      seq: journal.length - 1,
      hash: verifyJournal(journal, [decision]).head?.hash,
    });
    expect(() => exportBundle([], [decision])).toThrow();
    expect(() => exportBundle(null as unknown as JournalEntry[], [decision])).toThrow();
  });
});

describe('verifyBundle — acceptance and corruption checks', () => {
  it('Test 13: modifying a middle payload breaks verifyJournal; modifying the last bundle entry or duplicating a key is code 2', () => {
    const journal = requestedJournal();
    const modifiedMiddle: JournalEntry[] = journal.map((entry, index) =>
      index === 1
        ? ({ ...entry, payload: { ...(entry.payload as Approval), sig: '00'.repeat(64) } } as JournalEntry)
        : entry
    );
    const journalRes = verifyJournal(modifiedMiddle, [decision]);
    expect(journalRes.ok).toBe(false);
    expect(journalRes.state).toBeUndefined();
    expect(journalRes.errors.length).toBeGreaterThan(0);

    const bundle = exportBundle(journal, [decision]);
    const parsed = JSON.parse(JSON.stringify(bundle)) as Bundle;
    const lastIndex = parsed.journal.length - 1;
    const lastEntry = parsed.journal[lastIndex]!;
    const payload = lastEntry.payload as { decisionHash: string; uri: string };
    const modifiedLast: Bundle = {
      ...parsed,
      journal: parsed.journal.map((entry, index) =>
        index === lastIndex
          ? ({ ...entry, payload: { ...payload, uri: `${payload.uri}&label=x` } } as JournalEntry)
          : entry
      ),
    };
    const lastRes = verifyBundle(JSON.stringify(modifiedLast));
    expect(lastRes.code).toBe(2);
    expect(lastRes.kind).toBe('corrupt');
    expect(lastRes.reasons.join('\n')).toContain('head');

    const bundleText = JSON.stringify(bundle);
    const duplicateText = bundleText.replace('"v":1', '"v":1,"v":1');
    expect(duplicateText).not.toBe(bundleText);
    const dupRes = verifyBundle(duplicateText);
    expect(dupRes.code).toBe(2);
    expect(dupRes.kind).toBe('corrupt');
  });

  it('Test 14: full closed flow gives 0 payment-request-checked; quorum without a request gives 0 approval-only', () => {
    const full = verifyBundle(JSON.stringify(exportBundle(closedJournal(), [decision])));
    expect(full.code).toBe(0);
    expect(full.kind).toBe('payment-request-checked');
    expect(full.rulesHash).toBe(rulesHash(rules));
    expect(full.pinned).toBe(false);
    expect(full.reasons.length).toBeGreaterThan(0);

    const approvalOnly = verifyBundle(JSON.stringify(exportBundle(approvedJournal(), [decision])));
    expect(approvalOnly.code).toBe(0);
    expect(approvalOnly.kind).toBe('approval-only');
    expect(approvalOnly.rulesHash).toBe(rulesHash(rules));
    expect(approvalOnly.pinned).toBe(false);

    // Also for request-open and sent-claimed states.
    const openRes = verifyBundle(JSON.stringify(exportBundle(requestedJournal(), [decision])));
    expect(openRes.code).toBe(0);
    expect(openRes.kind).toBe('payment-request-checked');

    let claimedJournal = requestedJournal();
    claimedJournal = appendEntry(claimedJournal, 'paid-claimed', { txid: 'demo-txid-0001', demo: true }, AT);
    const claimedRes = verifyBundle(JSON.stringify(exportBundle(claimedJournal, [decision])));
    expect(claimedRes.code).toBe(0);
    expect(claimedRes.kind).toBe('payment-request-checked');
  });

  it('pins rulesHash when --expect-rules matches and fails code 1 on mismatch', () => {
    const text = JSON.stringify(exportBundle(closedJournal(), [decision]));
    const expected = rulesHash(rules);

    const pinnedRes = verifyBundle(text, { expectRules: expected });
    expect(pinnedRes.code).toBe(0);
    expect(pinnedRes.kind).toBe('payment-request-checked');
    expect(pinnedRes.rulesHash).toBe(expected);
    expect(pinnedRes.pinned).toBe(true);

    const wrongRes = verifyBundle(text, { expectRules: '0'.repeat(64) });
    expect(wrongRes.code).toBe(1);
    expect(wrongRes.kind).toBe('failed');
    expect(wrongRes.rulesHash).toBe(expected);
    expect(wrongRes.pinned).toBe(false);
    expect(wrongRes.reasons.join('\n')).toContain('--expect-rules');
  });

  it('Test 15: re-hashed wrong uri is code 1 blocked; swapped decisions are code 1; request without quorum is code 1', () => {
    let wrongUri = approvedJournal();
    wrongUri = appendEntry(
      wrongUri,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: buildRequest(tampered) },
      AT
    );
    const wrongUriJournal = verifyJournal(wrongUri, [decision]);
    expect(wrongUriJournal.ok).toBe(true);
    expect(wrongUriJournal.errors.length).toBeGreaterThan(0);
    expect(wrongUriJournal.state?.status).toBe('blocked');
    expect(wrongUriJournal.state?.allowed).toEqual([]);
    const wrongUriBundle = verifyBundle(JSON.stringify(exportBundle(wrongUri, [decision])));
    expect(wrongUriBundle.code).toBe(1);
    expect(wrongUriBundle.kind).toBe('failed');
    expect(wrongUriBundle.reasons.join('\n')).toContain('uri does not match');
    expect(wrongUriBundle.rulesHash).toBe(rulesHash(rules));

    // Swap decisions[] for the tampered version: journal chain/head still validate, but no quorum.
    const swapped = verifyBundle(JSON.stringify(exportBundle(requestedJournal(), [tampered])));
    expect(swapped.code).toBe(1);
    expect(swapped.kind).toBe('failed');
    expect(swapped.rulesHash).toBe(rulesHash(rules));
    expect(swapped.reasons.length).toBeGreaterThan(0);

    // request-opened recorded before any quorum exists.
    let noQuorum = startJournal();
    noQuorum = appendEntry(
      noQuorum,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: buildRequest(decision) },
      AT
    );
    const noQuorumJournal = verifyJournal(noQuorum, [decision]);
    expect(noQuorumJournal.ok).toBe(true);
    expect(noQuorumJournal.errors.length).toBeGreaterThan(0);
    expect(noQuorumJournal.state?.status).toBe('blocked');
    expect(noQuorumJournal.state?.allowed).toEqual([]);
    const noQuorumBundle = verifyBundle(JSON.stringify(exportBundle(noQuorum, [decision])));
    expect(noQuorumBundle.code).toBe(1);
    expect(noQuorumBundle.kind).toBe('failed');
    expect(noQuorumBundle.reasons.join('\n')).toContain('quorum');
  });

  it('returns code 2 corrupt for garbage and wrong bundle shapes without throwing', () => {
    const valid = exportBundle(closedJournal(), [decision]);
    const broken: unknown[] = [
      '',
      '{',
      'not json',
      'null',
      '[]',
      '42',
      '{}',
      JSON.stringify({ ...valid, v: 2 }),
      JSON.stringify({ ...valid, decisions: {} }),
      JSON.stringify({ ...valid, journal: 'x' }),
      JSON.stringify({ ...valid, head: null }),
      JSON.stringify({ ...valid, extra: true }),
      JSON.stringify({ v: 1, decisions: valid.decisions, journal: valid.journal }),
      JSON.stringify({ ...valid, head: { seq: valid.head.seq + 1, hash: valid.head.hash } }),
      JSON.stringify({ ...valid, head: { seq: valid.head.seq, hash: '0'.repeat(64) } }),
      JSON.stringify({ ...valid, head: { seq: valid.head.seq, hash: valid.head.hash, extra: 1 } }),
    ];
    for (const input of broken) {
      expect(() => verifyBundle(input as string), String(input).slice(0, 60)).not.toThrow();
      const res = verifyBundle(input as string);
      expect(res.code, String(input).slice(0, 60)).toBe(2);
      expect(res.kind).toBe('corrupt');
    }
    // A structurally invalid journal inside an otherwise well-shaped bundle is corrupt (code 2),
    // and rulesHash stays populated when rules-fixed is still readable.
    const rulesEntry = valid.journal[0]!;
    const illegalEntry = {
      seq: 1,
      prevHash: entryHash(rulesEntry),
      type: 'paid-claimed',
      payload: { txid: 'tx-before-request', demo: true },
      at: AT,
    };
    const badJournalText = JSON.stringify({
      v: 1,
      decisions: [decision],
      journal: [rulesEntry, illegalEntry],
      head: { seq: 1, hash: entryHash(illegalEntry as unknown as JournalEntry) },
    });
    const badRes = verifyBundle(badJournalText);
    expect(badRes.code).toBe(2);
    expect(badRes.kind).toBe('corrupt');
    expect(badRes.reasons.join('\n')).toContain('paid-claimed');
    expect(badRes.rulesHash).toBe(rulesHash(rules));
  });

  it('returns code 1 failed for conflict verdicts and propagates semantic errors', () => {
    const second: Decision = { ...decision, amountZat: '1000001' };
    let conflict = startJournal();
    conflict = appendEntry(conflict, 'approval', approve('boris', decision), AT);
    conflict = appendEntry(conflict, 'approval', approve('dana', decision), AT);
    conflict = appendEntry(conflict, 'approval', approve('boris', second), AT);
    conflict = appendEntry(conflict, 'approval', approve('dana', second), AT);
    const conflictRes = verifyBundle(JSON.stringify(exportBundle(conflict, [decision, second])));
    expect(conflictRes.code).toBe(1);
    expect(conflictRes.kind).toBe('failed');
    expect(conflictRes.reasons.join('\n')).toContain('conflict');

    // A valid journal after cancellation reopening with a wrong URI is still failed.
    let cancelled = requestedJournal();
    cancelled = appendEntry(cancelled, 'cancelled', { reason: 'retry' }, AT);
    cancelled = appendEntry(
      cancelled,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: buildRequest(tampered) },
      AT
    );
    const cancelRes = verifyBundle(JSON.stringify(exportBundle(cancelled, [decision])));
    expect(cancelRes.code).toBe(1);
    expect(cancelRes.kind).toBe('failed');
    expect(cancelRes.reasons.join('\n')).toContain('uri does not match');
  });
});
