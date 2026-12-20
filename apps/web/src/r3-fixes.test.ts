import { describe, expect, it } from 'vitest';
import {
  appendEntry,
  buildRequest,
  checkWalletMemo,
  decisionHash,
  diffDecisions,
  hexToBytes,
  paymentMemo,
  reconcile,
  rulesHash,
  signDecision,
  signRules,
  validateDecision,
  verifyBundle,
  verifyJournal,
} from './core.ts';
import type { Decision, Rules } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS, DEMO_RULES, DEMO_TAMPERED_DECISION } from './demo-fixtures.ts';
import {
  STORAGE_KEY,
  buildCopyDecision,
  buildVerifiedExportBundle,
  canDisplayOpenRequest,
  canSignSelectedDecision,
  checkImportPolicy,
  checkOpenRequestReconcile,
  computeJournalHead,
  createInitialDemoData,
  decodeUtf8Strict,
  readStorageSnapshot,
  saveStoredData,
} from './storage.ts';
import type { StoredData } from './storage.ts';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function signBy(data: StoredData, decision: Decision, memberId: string, at: string): StoredData {
  const hash = decisionHash(decision);
  const key = DEMO_KEYS[memberId]!;
  const approval = signDecision(hash, memberId, hexToBytes(key.secretKey));
  const nextJournal = appendEntry(data.journal, 'approval', approval, at);
  return {
    journal: nextJournal,
    decisions: data.decisions,
    head: computeJournalHead(nextJournal),
  };
}

describe('R3 web review fixes', () => {
  it('R3-3: refuses re-importing an earlier quorum export after conflict (and after any approval)', () => {
    // 1. Fresh demo journal: replacing with another bundle is allowed.
    const fresh = createInitialDemoData();
    const afterBoris = signBy(fresh, DEMO_DECISION, 'boris', '2026-12-20T10:00:01.000Z');
    const atQuorum = signBy(afterBoris, DEMO_DECISION, 'dana', '2026-12-20T10:00:02.000Z');

    expect(checkImportPolicy(fresh, 'voting', atQuorum).ok).toBe(true);

    // 2. Once local has even one approval (e.g. Aliya recused, still status 'voting'),
    // replacing with an unrelated/earlier bundle is refused.
    const afterAliya = signBy(fresh, DEMO_DECISION, 'aliya', '2026-12-20T10:00:00.500Z');
    const recusedPolicy = checkImportPolicy(afterAliya, 'voting', atQuorum);
    expect(recusedPolicy.ok).toBe(false);
    if (!recusedPolicy.ok) {
      expect(recusedPolicy.reason).toContain('Reset demo');
    }

    // 3. Exact R3-3 repro: export at quorum, add modified copy and reach conflict,
    // then attempt to re-import the earlier quorum export -> MUST be refused.
    const copyDecision: Decision = {
      ...DEMO_DECISION,
      recipient: DEMO_TAMPERED_DECISION.recipient,
    };
    const withCopy: StoredData = {
      ...atQuorum,
      decisions: [...atQuorum.decisions, copyDecision],
    };
    const conflict1 = signBy(withCopy, copyDecision, 'boris', '2026-12-20T10:00:03.000Z');
    const atConflict = signBy(conflict1, copyDecision, 'dana', '2026-12-20T10:00:04.000Z');

    const conflictCheck = verifyJournal(atConflict.journal, atConflict.decisions);
    expect(conflictCheck.ok).toBe(true);
    expect(conflictCheck.state?.status).toBe('blocked');
    expect(conflictCheck.state?.verdict.status).toBe('conflict');

    const rollbackPolicy = checkImportPolicy(atConflict, 'blocked', atQuorum);
    expect(rollbackPolicy.ok).toBe(false);
    if (!rollbackPolicy.ok) {
      expect(rollbackPolicy.reason).toContain('Reset demo');
    }

    // 4. Strict extension of local journal (same prefix + hashes) IS accepted.
    expect(checkImportPolicy(afterBoris, 'voting', atQuorum).ok).toBe(true);

    // 5. Closed local milestone always refuses import.
    expect(checkImportPolicy(atQuorum, 'closed', atConflict).ok).toBe(false);
  });

  it('R3-4: persists head {seq, hash}, blocks truncated/modified tail on reload, and exports stored head', () => {
    const store = createMemoryStorage();
    const initial = createInitialDemoData();
    const savedInit = saveStoredData(initial, null, store);
    expect(savedInit.ok).toBe(true);
    if (!savedInit.ok) return;

    const afterBoris = signBy(initial, DEMO_DECISION, 'boris', '2026-12-20T10:01:00.000Z');
    const afterDana = signBy(afterBoris, DEMO_DECISION, 'dana', '2026-12-20T10:01:01.000Z');
    const savedQuorum = saveStoredData(afterDana, savedInit.raw, store);
    expect(savedQuorum.ok).toBe(true);
    if (!savedQuorum.ok) return;

    // Intact reload verifies head and matches stored head.
    const reloaded = readStorageSnapshot(store);
    expect(reloaded.load.ok).toBe(true);
    if (!reloaded.load.ok) return;
    expect(reloaded.load.data.head).toEqual(afterDana.head);

    // Export uses stored/verified head.
    const exported = buildVerifiedExportBundle(reloaded.load.data);
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      expect(exported.bundle.head).toEqual(afterDana.head);
      expect(verifyBundle(JSON.stringify(exported.bundle)).code).toBe(0);
    }

    // Truncate tail in localStorage (drop last entry while keeping stored head).
    const parsedRaw = JSON.parse(store.getItem(STORAGE_KEY)!) as StoredData;
    const truncated = {
      journal: parsedRaw.journal.slice(0, -1),
      decisions: parsedRaw.decisions,
      head: parsedRaw.head,
    };
    store.setItem(STORAGE_KEY, JSON.stringify(truncated));

    const truncatedSnap = readStorageSnapshot(store);
    expect(truncatedSnap.load.ok).toBe(false);
    if (!truncatedSnap.load.ok) {
      expect(truncatedSnap.load.error).toMatch(/head mismatch/i);
    }

    // Export refuses a truncated journal whose head does not match the last entry.
    const badExport = buildVerifiedExportBundle(truncated);
    expect(badExport.ok).toBe(false);

    // Missing head in localStorage is also rejected as corrupt.
    store.setItem(
      STORAGE_KEY,
      JSON.stringify({ journal: parsedRaw.journal, decisions: parsedRaw.decisions })
    );
    const missingHeadSnap = readStorageSnapshot(store);
    expect(missingHeadSnap.load.ok).toBe(false);
    if (!missingHeadSnap.load.ok) {
      expect(missingHeadSnap.load.error).toMatch(/head/i);
    }
  });

  it('R3-5: re-checks storage freshness immediately before writing in the single persist path', () => {
    const store = createMemoryStorage();
    const initial = createInitialDemoData();
    const saved0 = saveStoredData(initial, null, store);
    expect(saved0.ok).toBe(true);
    if (!saved0.ok) return;

    // Tab A reads snapshot.
    const tabASnap = readStorageSnapshot(store);
    expect(tabASnap.load.ok).toBe(true);

    // Tab B writes a new vote while Tab A is doing synchronous verification.
    const tabBData = signBy(initial, DEMO_DECISION, 'boris', '2026-12-20T10:02:00.000Z');
    const savedB = saveStoredData(tabBData, tabASnap.raw, store);
    expect(savedB.ok).toBe(true);
    if (!savedB.ok) return;

    // Tab A now attempts to write using its stale expectedRaw -> MUST abort with conflict
    // and preserve Tab B's data.
    const tabAData = signBy(initial, DEMO_DECISION, 'dana', '2026-12-20T10:02:01.000Z');
    const savedA = saveStoredData(tabAData, tabASnap.raw, store);
    expect(savedA.ok).toBe(false);
    if (!savedA.ok) {
      expect(savedA.conflict).toBe(true);
      if (savedA.conflict && savedA.snapshot.load.ok) {
        expect(savedA.snapshot.load.data.head).toEqual(tabBData.head);
      }
    }
    expect(store.getItem(STORAGE_KEY)).toBe(savedB.raw);
  });

  it('R3-6: requires reconcile(uri, decision).ok with zero issues before writing or showing link/QR', () => {
    const validUri = buildRequest(DEMO_DECISION);
    const okCheck = checkOpenRequestReconcile(validUri, DEMO_DECISION);
    expect(okCheck.ok).toBe(true);
    expect(okCheck.result.problems).toEqual([]);

    expect(
      canDisplayOpenRequest({
        openedInThisSession: true,
        status: 'request-open',
        openRequest: { decisionHash: decisionHash(DEMO_DECISION), uri: validUri },
        openRequestDecision: DEMO_DECISION,
        openReconcile: okCheck.result,
      })
    ).toBe(true);

    // Tampered URI with extra param fails reconciliation and blocks write + QR display.
    const tamperedUri = `${validUri}&label=spoofed`;
    const badCheck = checkOpenRequestReconcile(tamperedUri, DEMO_DECISION);
    expect(badCheck.ok).toBe(false);
    expect(badCheck.result.problems).toContain('extra-param');

    expect(
      canDisplayOpenRequest({
        openedInThisSession: true,
        status: 'request-open',
        openRequest: { decisionHash: decisionHash(DEMO_DECISION), uri: tamperedUri },
        openRequestDecision: DEMO_DECISION,
        openReconcile: reconcile(tamperedUri, DEMO_DECISION),
      })
    ).toBe(false);

    // After reload (openedInThisSession=false), link/QR are never shown.
    expect(
      canDisplayOpenRequest({
        openedInThisSession: false,
        status: 'request-open',
        openRequest: { decisionHash: decisionHash(DEMO_DECISION), uri: validUri },
        openRequestDecision: DEMO_DECISION,
        openReconcile: okCheck.result,
      })
    ).toBe(false);
  });

  it('R3-7: disables signing on rulesHash mismatch and binds new copies to current rulesHash', () => {
    const updatedRules: Rules = {
      ...DEMO_RULES,
      recusals: [],
    };
    const newRulesHash = rulesHash(updatedRules);
    expect(newRulesHash).not.toBe(DEMO_DECISION.rulesHash);

    const initial = createInitialDemoData();
    let journalWithNewRules = appendEntry(
      initial.journal,
      'rules-fixed',
      { rules: updatedRules },
      '2026-12-20T10:03:00.000Z'
    );
    journalWithNewRules = appendEntry(
      journalWithNewRules,
      'rules-signature',
      signRules(newRulesHash, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey)),
      '2026-12-20T10:03:01.000Z'
    );
    journalWithNewRules = appendEntry(
      journalWithNewRules,
      'rules-signature',
      signRules(newRulesHash, 'dana', hexToBytes(DEMO_KEYS.dana!.secretKey)),
      '2026-12-20T10:03:02.000Z'
    );
    const checked = verifyJournal(journalWithNewRules, [DEMO_DECISION]);
    expect(checked.ok).toBe(true);
    expect(checked.state?.status).toBe('voting');
    expect(checked.state?.verdict.rulesHash).toBe(newRulesHash);

    // Signing stale decision must be disabled.
    const staleGate = canSignSelectedDecision({
      journalOk: checked.ok,
      allowed: checked.state?.allowed,
      decision: DEMO_DECISION,
      currentRulesHash: newRulesHash,
    });
    expect(staleGate.ok).toBe(false);
    if (!staleGate.ok) {
      expect(staleGate.reason).toMatch(/rulesHash/i);
    }

    // "Edit a copy" binds the new copy to currentRulesHash.
    const freshCopy = buildCopyDecision(DEMO_DECISION, newRulesHash, {
      recipient: DEMO_DECISION.recipient,
      amountZat: DEMO_DECISION.amountZat,
      memo: DEMO_DECISION.memo,
    });
    expect(freshCopy.rulesHash).toBe(newRulesHash);
    expect(validateDecision(freshCopy, updatedRules).ok).toBe(true);

    const freshGate = canSignSelectedDecision({
      journalOk: checked.ok,
      allowed: checked.state?.allowed,
      decision: freshCopy,
      currentRulesHash: newRulesHash,
    });
    expect(freshGate.ok).toBe(true);
  });

  it('R3-8: strictly decodes imported files as UTF-8 and rejects invalid byte sequences', () => {
    const validBytes = new TextEncoder().encode('{"hello":"привет 🚀"}');
    const validRes = decodeUtf8Strict(validBytes);
    expect(validRes.ok).toBe(true);
    if (validRes.ok) {
      expect(validRes.text).toBe('{"hello":"привет 🚀"}');
    }

    // Invalid UTF-8 byte 0xff
    const invalidByte = new Uint8Array([0x7b, 0xff, 0x7d]);
    expect(decodeUtf8Strict(invalidByte).ok).toBe(false);

    // Truncated multi-byte sequence
    const truncatedUtf8 = new Uint8Array([0xc3]);
    expect(decodeUtf8Strict(truncatedUtf8).ok).toBe(false);

    // Overlong encoding
    const overlongUtf8 = new Uint8Array([0xc0, 0xaf]);
    expect(decodeUtf8Strict(overlongUtf8).ok).toBe(false);
  });

  it('README demo script (steps 1-8) succeeds end-to-end with persisted head', () => {
    const store = createMemoryStorage();
    const initial = createInitialDemoData();
    const s0 = saveStoredData(initial, null, store);
    expect(s0.ok).toBe(true);
    if (!s0.ok) return;

    // Step 1: Sign as Aliya (recused) and Boris -> 1 of 2, pending.
    let cur = signBy(initial, DEMO_DECISION, 'aliya', '2026-12-20T11:00:01.000Z');
    cur = signBy(cur, DEMO_DECISION, 'boris', '2026-12-20T11:00:02.000Z');
    const v1 = verifyJournal(cur.journal, cur.decisions);
    expect(v1.ok).toBe(true);
    expect(v1.state?.verdict.status).toBe('pending');
    expect(v1.state?.verdict.tallies[0]?.counted).toBe(1);

    // Step 2: Sign as Dana -> Quorum reached.
    cur = signBy(cur, DEMO_DECISION, 'dana', '2026-12-20T11:00:03.000Z');
    const v2 = verifyJournal(cur.journal, cur.decisions);
    expect(v2.ok).toBe(true);
    expect(v2.state?.status).toBe('approved');

    // Step 3: Edit a copy (change recipient) -> 0 votes, diff shows recipient.
    const currentRulesHash = v2.state!.verdict.rulesHash;
    const modifiedCopy = buildCopyDecision(DEMO_DECISION, currentRulesHash, {
      recipient: DEMO_TAMPERED_DECISION.recipient,
      amountZat: DEMO_DECISION.amountZat,
      memo: DEMO_DECISION.memo,
    });
    expect(validateDecision(modifiedCopy, DEMO_RULES).ok).toBe(true);
    cur = { ...cur, decisions: [...cur.decisions, modifiedCopy] };
    const diffs = diffDecisions(DEMO_DECISION, modifiedCopy);
    expect(diffs.map((d) => d.field)).toEqual(['recipient']);
    const v3 = verifyJournal(cur.journal, cur.decisions);
    expect(v3.state?.verdict.tallies[1]?.counted).toBe(0);

    // Step 4: Open payment request -> reconcile ok, persist with head.
    const uri = buildRequest(DEMO_DECISION);
    const rec = checkOpenRequestReconcile(uri, DEMO_DECISION);
    expect(rec.ok).toBe(true);
    const jReq = appendEntry(
      cur.journal,
      'request-opened',
      { decisionHash: decisionHash(DEMO_DECISION), uri },
      '2026-12-20T11:00:04.000Z'
    );
    cur = { journal: jReq, decisions: cur.decisions, head: computeJournalHead(jReq) };
    const sReq = saveStoredData(cur, s0.raw, store);
    expect(sReq.ok).toBe(true);
    if (!sReq.ok) return;

    // Step 5: Reload -> Needs reconciliation, second request impossible.
    const reload1 = readStorageSnapshot(store);
    expect(reload1.load.ok).toBe(true);
    if (!reload1.load.ok) return;
    const v5 = verifyJournal(reload1.load.data.journal, reload1.load.data.decisions);
    expect(v5.ok).toBe(true);
    expect(v5.state?.status).toBe('request-open');
    expect(v5.state?.allowed).toEqual(['claim-paid', 'cancel']);

    // Step 6: Record demo txid -> Close milestone -> Reload -> closed.
    const jPaid = appendEntry(
      reload1.load.data.journal,
      'paid-claimed',
      { txid: 'demo-tx-001', demo: true },
      '2026-12-20T11:00:05.000Z'
    );
    const jClosed = appendEntry(jPaid, 'closed', {}, '2026-12-20T11:00:06.000Z');
    const closedData: StoredData = {
      journal: jClosed,
      decisions: reload1.load.data.decisions,
      head: computeJournalHead(jClosed),
    };
    const sClosed = saveStoredData(closedData, reload1.raw, store);
    expect(sClosed.ok).toBe(true);

    const reload2 = readStorageSnapshot(store);
    expect(reload2.load.ok).toBe(true);
    if (!reload2.load.ok) return;
    const v6 = verifyJournal(reload2.load.data.journal, reload2.load.data.decisions);
    expect(v6.state?.status).toBe('closed');

    // Step 7: Verify wallet memo matches approved decision.
    const memoText = paymentMemo(DEMO_DECISION);
    expect(checkWalletMemo(memoText, DEMO_DECISION).status).toBe('matches');

    // Step 8: Export bundle.json -> verifyBundle returns code 0.
    const built = buildVerifiedExportBundle(reload2.load.data);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const verified = verifyBundle(JSON.stringify(built.bundle));
    expect(verified.code).toBe(0);
    expect(verified.kind).toBe('payment-request-checked');
  });
});
