import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  appendEntry,
  buildRequest,
  decisionHash,
  entryHash,
  exportBundle,
  hexToBytes,
  parseStrictJson,
  rulesHash,
  signDecision,
  signRules,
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
const endorse = (memberId: KeyId): ReturnType<typeof signRules> =>
  signRules(rulesHash(rules), memberId, sk(memberId));

const AT = '2026-12-20T00:00:00Z';

function startJournal(): JournalEntry[] {
  return appendEntry([], 'rules-fixed', { rules }, AT);
}

function endorsedJournal(): JournalEntry[] {
  let journal = startJournal();
  journal = appendEntry(journal, 'rules-signature', endorse('boris'), AT);
  journal = appendEntry(journal, 'rules-signature', endorse('dana'), AT);
  return journal;
}

function approvedJournal(target: Decision = decision): JournalEntry[] {
  let journal = endorsedJournal();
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

  it('R3-2: A-B-A rules sequence without fresh endorsements and votes is code 1; fresh ones restore code 0', () => {
    const newRules: Rules = {
      ...rules,
      recusals: [...rules.recusals, { milestoneId: 'm2', memberId: 'dana' }],
    };
    let journal = approvedJournal();
    journal = appendEntry(journal, 'rules-fixed', { rules: newRules }, AT);
    journal = appendEntry(journal, 'rules-fixed', { rules }, AT);
    const res = verifyBundle(JSON.stringify(exportBundle(journal, [decision])));
    expect(res.code).toBe(1);
    expect(res.kind).toBe('failed');
    expect(res.reasons.join('\n')).toContain('rules not endorsed: 0 of 2');

    let fresh = appendEntry(journal, 'rules-signature', endorse('boris'), AT);
    fresh = appendEntry(fresh, 'rules-signature', endorse('dana'), AT);
    fresh = appendEntry(fresh, 'approval', approve('boris'), AT);
    fresh = appendEntry(fresh, 'approval', approve('dana'), AT);
    const freshRes = verifyBundle(JSON.stringify(exportBundle(fresh, [decision])));
    expect(freshRes.code).toBe(0);
    expect(freshRes.kind).toBe('approval-only');
  });

  it('K1: rules-pending bundles fail code 1 with "rules not endorsed: k of threshold"', () => {
    // Zero endorsements.
    let none = startJournal();
    none = appendEntry(none, 'approval', approve('boris'), AT);
    none = appendEntry(none, 'approval', approve('dana'), AT);
    const noneRes = verifyBundle(JSON.stringify(exportBundle(none, [decision])));
    expect(noneRes.code).toBe(1);
    expect(noneRes.kind).toBe('failed');
    expect(noneRes.reasons.join('\n')).toContain('rules not endorsed: 0 of 2');

    // One endorsement (short of threshold 2).
    let one = startJournal();
    one = appendEntry(one, 'rules-signature', endorse('boris'), AT);
    one = appendEntry(one, 'approval', approve('boris'), AT);
    one = appendEntry(one, 'approval', approve('dana'), AT);
    const oneRes = verifyBundle(JSON.stringify(exportBundle(one, [decision])));
    expect(oneRes.code).toBe(1);
    expect(oneRes.kind).toBe('failed');
    expect(oneRes.reasons.join('\n')).toContain('rules not endorsed: 1 of 2');

    // The generated rules-pending fixture behaves the same way.
    const fixtureText = readFileSync(
      new URL('../../../fixtures/demo/bundle.rules-pending.json', import.meta.url),
      'utf8'
    );
    const fixtureRes = verifyBundle(fixtureText);
    expect(fixtureRes.code).toBe(1);
    expect(fixtureRes.kind).toBe('failed');
    expect(fixtureRes.reasons.join('\n')).toContain('rules not endorsed: 1 of 2');
  });

  it('R4-1: earlier-period approval for a decision omitted from decisions[] is code 1 with and without a request', () => {
    const second: Decision = { ...decision, amountZat: '1000001' };
    let journal = endorsedJournal();
    journal = appendEntry(journal, 'approval', approve('boris', decision), AT);
    journal = appendEntry(journal, 'approval', approve('dana', decision), AT);
    journal = appendEntry(journal, 'approval', approve('boris', second), AT);
    journal = appendEntry(journal, 'approval', approve('dana', second), AT);
    journal = appendEntry(journal, 'rules-fixed', { rules }, AT);
    journal = appendEntry(journal, 'rules-signature', endorse('boris'), AT);
    journal = appendEntry(journal, 'rules-signature', endorse('dana'), AT);
    journal = appendEntry(journal, 'approval', approve('boris', decision), AT);
    journal = appendEntry(journal, 'approval', approve('dana', decision), AT);

    const noRequest = verifyBundle(JSON.stringify(exportBundle(journal, [decision])));
    expect(noRequest.code).toBe(1);
    expect(noRequest.kind).toBe('failed');
    expect(noRequest.reasons.join('\n')).toContain('unknown decisionHash');

    const withRequestJournal = appendEntry(
      journal,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: buildRequest(decision) },
      AT
    );
    const withRequest = verifyBundle(JSON.stringify(exportBundle(withRequestJournal, [decision])));
    expect(withRequest.code).toBe(1);
    expect(withRequest.kind).toBe('failed');
    expect(withRequest.reasons.join('\n')).toContain('unknown decisionHash');

    const complete = verifyBundle(JSON.stringify(exportBundle(withRequestJournal, [decision, second])));
    expect(complete.code).toBe(0);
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
    let conflict = endorsedJournal();
    conflict = appendEntry(conflict, 'approval', approve('boris', decision), AT);
    conflict = appendEntry(conflict, 'approval', approve('dana', decision), AT);
    conflict = appendEntry(conflict, 'approval', approve('boris', second), AT);
    conflict = appendEntry(conflict, 'approval', approve('dana', second), AT);
    const conflictRes = verifyBundle(JSON.stringify(exportBundle(conflict, [decision, second])));
    expect(conflictRes.code).toBe(1);
    expect(conflictRes.kind).toBe('failed');
    expect(conflictRes.reasons.join('\n')).toContain('conflict');

    // Dropping the competing decision from decisions[] must not turn conflict into approval:
    // the remaining approvals for the dropped hash stay unresolved semantic errors.
    const withRequest = appendEntry(
      conflict,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: buildRequest(decision) },
      AT
    );
    const bothBundle = exportBundle(withRequest, [decision, second]);
    const droppedBundle = exportBundle(withRequest, [decision]);
    expect(droppedBundle.journal).toEqual(bothBundle.journal);
    expect(droppedBundle.head).toEqual(bothBundle.head);
    const bothRes = verifyBundle(JSON.stringify(bothBundle));
    const droppedRes = verifyBundle(JSON.stringify(droppedBundle));
    expect(bothRes.code).toBe(1);
    expect(bothRes.kind).toBe('failed');
    expect(droppedRes.code).toBe(1);
    expect(droppedRes.kind).toBe('failed');
    expect(droppedRes.rulesHash).toBe(rulesHash(rules));
    expect(droppedRes.reasons.join('\n')).toContain('unknown decisionHash');
    const droppedJournal = verifyJournal(withRequest, [decision]);
    expect(droppedJournal.ok).toBe(true);
    expect(droppedJournal.errors.join('\n')).toContain('unknown decisionHash');
    expect(droppedJournal.state?.status).toBe('blocked');
    expect(droppedJournal.state?.allowed).toEqual([]);

    // Final evaluation also treats unresolved approvals as semantic errors without a request.
    const noRequestJournal = verifyJournal(conflict, [decision]);
    expect(noRequestJournal.ok).toBe(true);
    expect(noRequestJournal.errors.join('\n')).toContain('unknown decisionHash');
    expect(noRequestJournal.state?.status).toBe('blocked');
    expect(noRequestJournal.state?.allowed).toEqual([]);
    const noRequestBody = verifyBundle(JSON.stringify(exportBundle(conflict, [decision])));
    expect(noRequestBody.code).toBe(1);
    expect(noRequestBody.kind).toBe('failed');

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

  it('returns code 2 without throwing when rules extraction hits a malformed recusal memberId', () => {
    const parsed = JSON.parse(JSON.stringify(exportBundle(closedJournal(), [decision]))) as {
      journal: Array<{ payload: { rules?: { recusals?: Array<Record<string, unknown>> } } }>;
    };
    const rulesEntry = parsed.journal[0]!;
    const recusal = rulesEntry.payload.rules!.recusals![0]!;
    recusal.memberId = { toString: null };
    const text = JSON.stringify(parsed);
    let res: ReturnType<typeof verifyBundle> | undefined;
    expect(() => {
      res = verifyBundle(text);
    }).not.toThrow();
    expect(res?.code).toBe(2);
    expect(res?.kind).toBe('corrupt');
    expect(Array.isArray(res?.reasons)).toBe(true);
    expect(res?.reasons.length).toBeGreaterThan(0);
  });

  it('reports the closed tampered fixture as blocked with no allowed actions and code 1', () => {
    const text = readFileSync(
      new URL('../../../fixtures/demo/bundle.tampered.json', import.meta.url),
      'utf8'
    );
    const parsed = parseStrictJson(text) as Bundle;
    const journalRes = verifyJournal(parsed.journal, parsed.decisions);
    expect(journalRes.ok).toBe(true);
    expect(journalRes.errors.join('\n')).toContain('uri does not match');
    expect(journalRes.state?.status).toBe('blocked');
    expect(journalRes.state?.allowed).toEqual([]);
    const bundleRes = verifyBundle(text);
    expect(bundleRes.code).toBe(1);
    expect(bundleRes.kind).toBe('failed');
  });

  it('after open then cancel keeps approval-only and says there is no active payment request', () => {
    let cancelled = requestedJournal();
    cancelled = appendEntry(cancelled, 'cancelled', { reason: 'retry' }, AT);
    const res = verifyBundle(JSON.stringify(exportBundle(cancelled, [decision])));
    expect(res.code).toBe(0);
    expect(res.kind).toBe('approval-only');
    expect(res.reasons.join('\n')).toContain('no active payment request');
    expect(res.reasons.join('\n')).not.toContain('no payment request recorded');

    const plain = verifyBundle(JSON.stringify(exportBundle(approvedJournal(), [decision])));
    expect(plain.code).toBe(0);
    expect(plain.kind).toBe('approval-only');
    expect(plain.reasons.join('\n')).toContain('no payment request recorded');
  });

  it('keeps empty and invalid-shape payload strings structural (code 2)', () => {
    const approved = approvedJournal();
    const prev = approved[approved.length - 1]!;
    const emptyUriEntry = {
      seq: approved.length,
      prevHash: entryHash(prev),
      type: 'request-opened',
      payload: { decisionHash: decisionHash(decision), uri: '' },
      at: AT,
    };
    const emptyUriBundle = {
      v: 1,
      decisions: [decision],
      journal: [...approved, emptyUriEntry],
      head: { seq: emptyUriEntry.seq, hash: entryHash(emptyUriEntry as unknown as JournalEntry) },
    };
    const emptyUriRes = verifyBundle(JSON.stringify(emptyUriBundle));
    expect(emptyUriRes.code).toBe(2);
    expect(emptyUriRes.kind).toBe('corrupt');
    expect(emptyUriRes.reasons.join('\n')).toContain('uri must be a non-empty string');
  });
});
