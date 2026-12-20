import { describe, expect, it } from 'vitest';
import {
  appendEntry,
  buildRequest,
  decisionHash,
  hexToBytes,
  signDecision,
  verifyApproval,
  verifyJournal,
} from './core.ts';
import type { Decision, Rules } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS, DEMO_RULES } from './demo-fixtures.ts';
import {
  STORAGE_KEY,
  buildRawBackupFile,
  checkMemberDemoKeyMatch,
  checkRenderedSnapshotFresh,
  commitSnapshotMutation,
  computeJournalHead,
  countApprovalsByRulesPeriod,
  createInitialDemoData,
  readStorageSnapshot,
  saveStoredData,
} from './storage.ts';
import type { SnapshotIdentity, StoredData } from './storage.ts';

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

describe('R4 web review fixes', () => {
  it('R4-2: detects legacy (no head) zgg:v1 storage, keeps actions blocked, and offers raw backup without manufacturing a head', () => {
    const store = createMemoryStorage();
    const initial = createInitialDemoData();
    const afterBoris = signBy(initial, DEMO_DECISION, 'boris', '2026-12-20T12:00:01.000Z');
    const afterDana = signBy(afterBoris, DEMO_DECISION, 'dana', '2026-12-20T12:00:02.000Z');
    const uri = buildRequest(DEMO_DECISION);
    const jReq = appendEntry(
      afterDana.journal,
      'request-opened',
      { decisionHash: decisionHash(DEMO_DECISION), uri },
      '2026-12-20T12:00:03.000Z'
    );

    // Pre-upgrade 6e1ab13 format: { journal, decisions } with no head field.
    const legacyRaw = JSON.stringify({ journal: jReq, decisions: afterDana.decisions });
    store.setItem(STORAGE_KEY, legacyRaw);

    const snap = readStorageSnapshot(store);
    expect(snap.load.ok).toBe(false);
    expect(snap.raw).toBe(legacyRaw);
    if (!snap.load.ok) {
      expect(snap.load.kind).toBe('legacy-no-head');
      expect(snap.load.error).toMatch(/legacy/i);
      expect(snap.load.error).toMatch(/head/i);
    }

    // Raw backup preserves exact pre-upgrade payload and does not modify localStorage or manufacture a head.
    const backup = buildRawBackupFile(snap.raw, snap.load.ok ? null : snap.load.kind);
    expect(backup).not.toBeNull();
    expect(backup?.filename).toBe('zgg-v1-legacy-raw-backup.json');
    expect(backup?.content).toBe(legacyRaw);
    expect(store.getItem(STORAGE_KEY)).toBe(legacyRaw);

    // Head mismatch (present head with truncated tail) is classified as head-mismatch, NOT legacy.
    const fullWithHead = {
      journal: jReq.slice(0, -1),
      decisions: afterDana.decisions,
      head: computeJournalHead(jReq),
    };
    store.setItem(STORAGE_KEY, JSON.stringify(fullWithHead));
    const truncatedSnap = readStorageSnapshot(store);
    expect(truncatedSnap.load.ok).toBe(false);
    if (!truncatedSnap.load.ok) {
      expect(truncatedSnap.load.kind).toBe('head-mismatch');
    }

    // Explicit reset from legacy snapshot replaces storage with head-protected demo data.
    store.setItem(STORAGE_KEY, legacyRaw);
    const legacySnapAgain = readStorageSnapshot(store);
    const fresh = createInitialDemoData();
    const resetRes = commitSnapshotMutation({
      rendered: { token: legacySnapAgain.token, raw: legacySnapAgain.raw },
      latestKnown: { token: legacySnapAgain.token, raw: legacySnapAgain.raw },
      nextData: fresh,
      storage: store,
    });
    expect(resetRes.ok).toBe(true);
    const afterReset = readStorageSnapshot(store);
    expect(afterReset.load.ok).toBe(true);
  });

  it('R4-3: rejects a stale click handler firing during a deferred reload after a storage event', () => {
    const store = createMemoryStorage();

    // Tab A boots and reaches quorum (Render 1).
    const initial = createInitialDemoData();
    const s0 = saveStoredData(initial, null, store);
    expect(s0.ok).toBe(true);
    if (!s0.ok) return;

    const afterBoris = signBy(initial, DEMO_DECISION, 'boris', '2026-12-20T12:10:01.000Z');
    const atQuorum = signBy(afterBoris, DEMO_DECISION, 'dana', '2026-12-20T12:10:02.000Z');
    const s1 = saveStoredData(atQuorum, s0.raw, store);
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;

    // Render 1 committed state in Tab A.
    let committedState = {
      data: atQuorum,
      identity: { token: s1.token, raw: s1.raw } as SnapshotIdentity,
    };
    const latestKnownRef: { current: SnapshotIdentity } = {
      current: { token: s1.token, raw: s1.raw },
    };

    // Capture Render 1's click handler closure (bound to Render 1's data and rendered identity).
    const render1Data = committedState.data;
    const render1Identity = committedState.identity;
    const handleStaleSignClick = () => {
      const freshCheck = checkRenderedSnapshotFresh(
        render1Identity,
        latestKnownRef.current,
        store
      );
      if (!freshCheck.ok) {
        return { rejected: true as const, stage: 'pre-check' as const };
      }
      const next = signBy(render1Data, DEMO_DECISION, 'aliya', '2026-12-20T12:10:05.000Z');
      const saveRes = commitSnapshotMutation({
        rendered: render1Identity,
        latestKnown: latestKnownRef.current,
        nextData: next,
        storage: store,
      });
      return { rejected: !saveRes.ok, stage: 'persist' as const };
    };

    // Tab B opens a payment request and writes to localStorage.
    const uri = buildRequest(DEMO_DECISION);
    const jReq = appendEntry(
      atQuorum.journal,
      'request-opened',
      { decisionHash: decisionHash(DEMO_DECISION), uri },
      '2026-12-20T12:10:03.000Z'
    );
    const tabBData: StoredData = {
      journal: jReq,
      decisions: atQuorum.decisions,
      head: computeJournalHead(jReq),
    };
    const s2 = saveStoredData(tabBData, s1.raw, store);
    expect(s2.ok).toBe(true);
    if (!s2.ok) return;

    // Storage event fires in Tab A: updates latestKnownRef immediately, but React commit is deferred!
    const incomingSnap = readStorageSnapshot(store);
    expect(incomingSnap.load.ok).toBe(true);
    latestKnownRef.current = { token: incomingSnap.token, raw: incomingSnap.raw };
    const commitDeferredReload = () => {
      if (incomingSnap.load.ok) {
        committedState = {
          data: incomingSnap.load.data,
          identity: { token: incomingSnap.token, raw: incomingSnap.raw },
        };
      }
    };

    // Click hits Render 1's stale handler BEFORE commitDeferredReload runs!
    const clickOutcome = handleStaleSignClick();
    expect(clickOutcome.rejected).toBe(true);

    // Even calling commitSnapshotMutation directly from the stale render must be rejected
    // and must NOT overwrite Tab B's request-opened entry.
    const directStaleAttempt = signBy(
      render1Data,
      DEMO_DECISION,
      'aliya',
      '2026-12-20T12:10:06.000Z'
    );
    const directRes = commitSnapshotMutation({
      rendered: render1Identity,
      latestKnown: latestKnownRef.current,
      nextData: directStaleAttempt,
      storage: store,
    });
    expect(directRes.ok).toBe(false);
    if (!directRes.ok) {
      expect(directRes.conflict).toBe(true);
    }

    // Tab B's request-opened entry is still intact in localStorage.
    expect(store.getItem(STORAGE_KEY)).toBe(s2.raw);

    // Once the deferred reload commits Render 2, a Render 2 mutation (paid-claimed) succeeds.
    commitDeferredReload();
    const jPaid = appendEntry(
      committedState.data.journal,
      'paid-claimed',
      { txid: 'demo-tx-r4', demo: true },
      '2026-12-20T12:10:07.000Z'
    );
    const render2Res = commitSnapshotMutation({
      rendered: committedState.identity,
      latestKnown: latestKnownRef.current,
      nextData: {
        journal: jPaid,
        decisions: committedState.data.decisions,
        head: computeJournalHead(jPaid),
      },
      storage: store,
    });
    expect(render2Res.ok).toBe(true);
  });

  it('R4-4: requires DEMO fixture pubkey to match the current rules member pubkey before signing', () => {
    const borisMember = DEMO_RULES.members.find((m) => m.id === 'boris')!;
    const danaMember = DEMO_RULES.members.find((m) => m.id === 'dana')!;

    // Matching pubkey -> allowed.
    expect(checkMemberDemoKeyMatch(borisMember, DEMO_KEYS.boris).ok).toBe(true);

    // Imported rules keeping member id "boris" but registered with a different pubkey -> refused.
    const mismatchedRules: Rules = {
      ...DEMO_RULES,
      members: [
        DEMO_RULES.members[0]!,
        { id: 'boris', name: 'Boris (Rotated Key)', pubkey: danaMember.pubkey },
        { id: 'carol', name: 'Carol', pubkey: borisMember.pubkey },
      ],
    };
    const rotatedBoris = mismatchedRules.members.find((m) => m.id === 'boris')!;
    const mismatchCheck = checkMemberDemoKeyMatch(rotatedBoris, DEMO_KEYS.boris);
    expect(mismatchCheck.ok).toBe(false);
    if (!mismatchCheck.ok) {
      expect(mismatchCheck.reason).toMatch(/pubkey/i);
    }

    // Defense in depth: signing with DEMO_KEYS.boris would fail verifyApproval against mismatchedRules.
    const badApproval = signDecision(
      decisionHash(DEMO_DECISION),
      'boris',
      hexToBytes(DEMO_KEYS.boris!.secretKey)
    );
    expect(verifyApproval(badApproval, mismatchedRules)).toBe(false);

    // Member without any loaded DEMO key -> refused.
    const carolMember = mismatchedRules.members.find((m) => m.id === 'carol')!;
    const missingKeyCheck = checkMemberDemoKeyMatch(carolMember, DEMO_KEYS.carol);
    expect(missingKeyCheck.ok).toBe(false);
  });

  it('R4-5: counts current-period vs earlier-period approvals separately after a rules change', () => {
    const initial = createInitialDemoData();
    expect(countApprovalsByRulesPeriod(initial.journal)).toEqual({
      latestRulesSeq: 0,
      currentPeriodApprovals: 0,
      earlierPeriodApprovals: 0,
      totalApprovals: 0,
    });

    // Two approvals in rules period 1.
    const v1 = signBy(initial, DEMO_DECISION, 'boris', '2026-12-20T12:20:01.000Z');
    const v2 = signBy(v1, DEMO_DECISION, 'dana', '2026-12-20T12:20:02.000Z');
    expect(countApprovalsByRulesPeriod(v2.journal)).toEqual({
      latestRulesSeq: 0,
      currentPeriodApprovals: 2,
      earlierPeriodApprovals: 0,
      totalApprovals: 2,
    });

    // Rules change appended -> current period has 0 approvals, earlier period has 2 archived votes.
    // Note: createInitialDemoData() has seq 0 (rules-fixed) + seq 1..3 (3 DEMO rules-signatures),
    // followed by 2 approvals at seq 4..5, so the new rules-fixed lands at seq 6.
    const updatedRules: Rules = { ...DEMO_RULES, recusals: [] };
    const jNewRules = appendEntry(
      v2.journal,
      'rules-fixed',
      { rules: updatedRules },
      '2026-12-20T12:20:03.000Z'
    );
    expect(countApprovalsByRulesPeriod(jNewRules)).toEqual({
      latestRulesSeq: 6,
      currentPeriodApprovals: 0,
      earlierPeriodApprovals: 2,
      totalApprovals: 2,
    });

    // Adding a vote in the new rules period increments currentPeriodApprovals while preserving earlierPeriodApprovals.
    const dNew: Decision = {
      ...DEMO_DECISION,
      rulesHash: verifyJournal(jNewRules, [DEMO_DECISION]).state!.verdict.rulesHash,
    };
    const afterNewVote = signBy(
      {
        journal: jNewRules,
        decisions: [DEMO_DECISION, dNew],
        head: computeJournalHead(jNewRules),
      },
      dNew,
      'boris',
      '2026-12-20T12:20:04.000Z'
    );
    expect(countApprovalsByRulesPeriod(afterNewVote.journal)).toEqual({
      latestRulesSeq: 6,
      currentPeriodApprovals: 1,
      earlierPeriodApprovals: 2,
      totalApprovals: 3,
    });
  });
});
