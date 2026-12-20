import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  appendEntry,
  buildRequest,
  bytesToHexLower,
  decisionHash,
  hexToBytes,
  rulesHash,
  signDecision,
  signRules,
  validateDecision,
  verifyBundle,
  verifyJournal,
} from './core.ts';
import type { Decision, Rules } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS, DEMO_RULES } from './demo-fixtures.ts';
import {
  STORAGE_KEY,
  buildCopyDecision,
  buildVerifiedExportBundle,
  canSignSelectedDecision,
  commitSnapshotMutation,
  computeJournalHead,
  countApprovalsByRulesPeriod,
  createInitialDemoData,
  readStorageSnapshot,
  saveStoredData,
} from './storage.ts';
import type { StoredData } from './storage.ts';
import {
  MEMO_PII_WARNING,
  applyDeclareRecusal,
  applyExternalApproval,
  buildRulesWithRecusal,
  canDeclareRecusal,
  detectMemoPii,
  formatVerdictDisplay,
  prepareExternalApproval,
  validateTxidInput,
} from './real-mode.ts';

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

function makeRealKeypair(seedByte: number): { secretKey: Uint8Array; pubkey: string } {
  const secretKey = new Uint8Array(32).fill(seedByte);
  const pubkey = bytesToHexLower(ed25519.getPublicKey(secretKey));
  return { secretKey, pubkey };
}

describe('J2 web real-mode signatures, rule changes and input checks', () => {
  it('accepts valid external approval with real (non-DEMO) keys, verifies against member pubkey, and persists via CAS', () => {
    const store = createMemoryStorage();
    const k1 = makeRealKeypair(11);
    const k2 = makeRealKeypair(22);
    const k3 = makeRealKeypair(33);

    // Real committee whose keys are NOT in DEMO_KEYS.
    const realRules: Rules = {
      version: 1,
      grantId: 'grant-real-1',
      members: [
        { id: 'alice', name: 'Alice', pubkey: k1.pubkey },
        { id: 'bob', name: 'Bob', pubkey: k2.pubkey },
        { id: 'carol', name: 'Carol', pubkey: k3.pubkey },
      ],
      threshold: 2,
      recusals: [],
    };
    const rh = rulesHash(realRules);
    const realDecision: Decision = {
      ...DEMO_DECISION,
      grantId: realRules.grantId,
      rulesHash: rh,
      memo: 'Milestone 1 real-mode payout',
    };
    let j0 = appendEntry([], 'rules-fixed', { rules: realRules }, '2026-12-20T13:00:00.000Z');
    // Contract v2 (K1): endorse real rules by threshold (2 of 3) before voting.
    j0 = appendEntry(
      j0,
      'rules-signature',
      signRules(rh, 'alice', k1.secretKey),
      '2026-12-20T13:00:00.100Z'
    );
    j0 = appendEntry(
      j0,
      'rules-signature',
      signRules(rh, 'bob', k2.secretKey),
      '2026-12-20T13:00:00.200Z'
    );
    const initial: StoredData = {
      journal: j0,
      decisions: [realDecision],
      head: computeJournalHead(j0),
    };
    const saved0 = saveStoredData(initial, null, store);
    expect(saved0.ok).toBe(true);
    if (!saved0.ok) return;

    const dHash = decisionHash(realDecision);
    const approval1 = signDecision(dHash, 'alice', k1.secretKey);
    const approval2 = signDecision(dHash, 'bob', k2.secretKey);

    const v0 = verifyJournal(initial.journal, initial.decisions);
    expect(v0.ok).toBe(true);

    // 1st external approval (alice) -> 1 of 2, pending.
    const res1 = applyExternalApproval({
      rawText: JSON.stringify(approval1, null, 2),
      journalOk: v0.ok,
      allowed: v0.state?.allowed,
      currentRules: realRules,
      currentRulesHash: rh,
      data: initial,
      at: '2026-12-20T13:00:01.000Z',
    });
    expect(res1.ok).toBe(true);
    if (!res1.ok) return;
    expect(res1.member.pubkey).toBe(k1.pubkey);
    expect(res1.verify.state?.verdict.tallies[0]?.counted).toBe(1);
    expect(res1.verify.state?.verdict.status).toBe('pending');

    const saved1 = commitSnapshotMutation({
      rendered: { token: saved0.token, raw: saved0.raw },
      latestKnown: { token: saved0.token, raw: saved0.raw },
      nextData: res1.nextData,
      storage: store,
    });
    expect(saved1.ok).toBe(true);
    if (!saved1.ok) return;

    // 2nd external approval (bob) -> 2 of 2, quorum reached!
    const res2 = applyExternalApproval({
      rawText: JSON.stringify(approval2),
      journalOk: res1.verify.ok,
      allowed: res1.verify.state?.allowed,
      currentRules: realRules,
      currentRulesHash: rh,
      data: res1.nextData,
      at: '2026-12-20T13:00:02.000Z',
    });
    expect(res2.ok).toBe(true);
    if (!res2.ok) return;
    expect(res2.member.pubkey).toBe(k2.pubkey);
    expect(res2.verify.state?.status).toBe('approved');
    expect(res2.verify.state?.verdict.status).toBe('approved');
    expect(res2.verify.state?.verdict.approvedHash).toBe(dHash);

    // Stale CAS snapshot from saved0 is rejected (R4-3).
    const staleCas = commitSnapshotMutation({
      rendered: { token: saved0.token, raw: saved0.raw },
      latestKnown: { token: saved1.token, raw: saved1.raw },
      nextData: res2.nextData,
      storage: store,
    });
    expect(staleCas.ok).toBe(false);
    if (!staleCas.ok) expect(staleCas.conflict).toBe(true);

    // Fresh CAS snapshot succeeds.
    const saved2 = commitSnapshotMutation({
      rendered: { token: saved1.token, raw: saved1.raw },
      latestKnown: { token: saved1.token, raw: saved1.raw },
      nextData: res2.nextData,
      storage: store,
    });
    expect(saved2.ok).toBe(true);
    if (!saved2.ok) return;

    // Complete real-mode payout flow with real 64-hex txid -> verifyBundle returns code 0.
    const uri = buildRequest(realDecision);
    const jReq = appendEntry(
      res2.nextData.journal,
      'request-opened',
      { decisionHash: dHash, uri },
      '2026-12-20T13:00:03.000Z'
    );
    const txCheck = validateTxidInput(`  ${'AB'.repeat(32)}  `, false);
    expect(txCheck.ok).toBe(true);
    if (!txCheck.ok) return;
    expect(txCheck.txid).toBe('ab'.repeat(32));
    const jPaid = appendEntry(
      jReq,
      'paid-claimed',
      { txid: txCheck.txid, demo: false },
      '2026-12-20T13:00:04.000Z'
    );
    const jClosed = appendEntry(jPaid, 'closed', {}, '2026-12-20T13:00:05.000Z');
    const finalData: StoredData = {
      journal: jClosed,
      decisions: res2.nextData.decisions,
      head: computeJournalHead(jClosed),
    };
    const exported = buildVerifiedExportBundle(finalData);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const bundleCheck = verifyBundle(JSON.stringify(exported.bundle), { expectRules: rh });
    expect(bundleCheck.code).toBe(0);
    expect(bundleCheck.pinned).toBe(true);
  });

  it('refuses external approvals with wrong key, unknown member, unknown decision, stale rules, duplicate, malformed JSON/shape, or disallowed payout state', () => {
    const initial = createInitialDemoData();
    const rh = rulesHash(DEMO_RULES);
    const dHash = decisionHash(DEMO_DECISION);
    const v0 = verifyJournal(initial.journal, initial.decisions);
    expect(v0.ok).toBe(true);

    // Wrong key (Dana's secret key claiming to be Boris).
    const wrongKeyApproval = signDecision(dHash, 'boris', hexToBytes(DEMO_KEYS.dana!.secretKey));
    const wrongKeyRes = prepareExternalApproval({
      rawText: JSON.stringify(wrongKeyApproval),
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      journal: initial.journal,
      decisions: initial.decisions,
    });
    expect(wrongKeyRes.ok).toBe(false);
    if (!wrongKeyRes.ok) expect(wrongKeyRes.code).toBe('invalid-signature');

    // Unknown memberId.
    const unknownMemberApproval = signDecision(
      dHash,
      'eve',
      hexToBytes(DEMO_KEYS.boris!.secretKey)
    );
    const unknownMemberRes = prepareExternalApproval({
      rawText: JSON.stringify(unknownMemberApproval),
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      journal: initial.journal,
      decisions: initial.decisions,
    });
    expect(unknownMemberRes.ok).toBe(false);
    if (!unknownMemberRes.ok) expect(unknownMemberRes.code).toBe('unknown-member');

    // Unknown decisionHash (not in bundle).
    const otherDecision: Decision = { ...DEMO_DECISION, memo: 'Not in bundle' };
    const unknownDecApproval = signDecision(
      decisionHash(otherDecision),
      'boris',
      hexToBytes(DEMO_KEYS.boris!.secretKey)
    );
    const unknownDecRes = prepareExternalApproval({
      rawText: JSON.stringify(unknownDecApproval),
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      journal: initial.journal,
      decisions: initial.decisions,
    });
    expect(unknownDecRes.ok).toBe(false);
    if (!unknownDecRes.ok) expect(unknownDecRes.code).toBe('unknown-decision');

    // Stale rulesHash (decision is in bundle, but journal moved to newer rules).
    const newRules: Rules = { ...DEMO_RULES, recusals: [] };
    const newRh = rulesHash(newRules);
    const jNewRules = appendEntry(
      initial.journal,
      'rules-fixed',
      { rules: newRules },
      '2026-12-20T13:10:00.000Z'
    );
    const staleApproval = signDecision(dHash, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey));
    const staleRes = prepareExternalApproval({
      rawText: JSON.stringify(staleApproval),
      journalOk: true,
      allowed: ['approve'],
      currentRules: newRules,
      currentRulesHash: newRh,
      journal: jNewRules,
      decisions: initial.decisions,
    });
    expect(staleRes.ok).toBe(false);
    if (!staleRes.ok) {
      expect(staleRes.code).toBe('stale-rules');
      expect(staleRes.reason).toMatch(/Edit a copy/i);
    }

    // Duplicate approval in current rules period refused.
    const validBoris = signDecision(dHash, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey));
    const applied1 = applyExternalApproval({
      rawText: JSON.stringify(validBoris),
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      data: initial,
      at: '2026-12-20T13:10:01.000Z',
    });
    expect(applied1.ok).toBe(true);
    if (!applied1.ok) return;

    const dupRes = applyExternalApproval({
      rawText: JSON.stringify(validBoris),
      journalOk: true,
      allowed: applied1.verify.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      data: applied1.nextData,
      at: '2026-12-20T13:10:02.000Z',
    });
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) expect(dupRes.code).toBe('duplicate');

    // Duplicate JSON key refused by parseStrictJson.
    const dupJsonText = `{"memberId":"boris","memberId":"dana","decisionHash":"${dHash}","sig":"${validBoris.sig}"}`;
    const dupKeyRes = prepareExternalApproval({
      rawText: dupJsonText,
      journalOk: true,
      allowed: ['approve'],
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      journal: initial.journal,
      decisions: initial.decisions,
    });
    expect(dupKeyRes.ok).toBe(false);
    if (!dupKeyRes.ok) expect(dupKeyRes.code).toBe('invalid-json');

    // Extra property refused by strict shape check.
    const extraKeyRes = prepareExternalApproval({
      rawText: JSON.stringify({ ...validBoris, extra: true }),
      journalOk: true,
      allowed: ['approve'],
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      journal: initial.journal,
      decisions: initial.decisions,
    });
    expect(extraKeyRes.ok).toBe(false);
    if (!extraKeyRes.ok) expect(extraKeyRes.code).toBe('invalid-shape');

    // Disallowed payout state (e.g. request-open / closed / blocked -> no 'approve' in allowed).
    const disallowedRes = prepareExternalApproval({
      rawText: JSON.stringify(validBoris),
      journalOk: true,
      allowed: ['claim-paid', 'cancel'],
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      journal: initial.journal,
      decisions: initial.decisions,
    });
    expect(disallowedRes.ok).toBe(false);
    if (!disallowedRes.ok) expect(disallowedRes.code).toBe('not-allowed');
  });

  it('declaring a recusal appends rules-fixed, resets current-period votes, makes old decisions stale, and blocks after request-opened or closed', () => {
    // Start with 0 recusals so adding 1 recusal leaves 2 of 3 eligible (quorum still reachable).
    const baseRules: Rules = { ...DEMO_RULES, recusals: [] };
    const baseRh = rulesHash(baseRules);
    const baseDecision: Decision = { ...DEMO_DECISION, rulesHash: baseRh };
    let j0 = appendEntry([], 'rules-fixed', { rules: baseRules }, '2026-12-20T13:20:00.000Z');
    j0 = appendEntry(
      j0,
      'rules-signature',
      signRules(baseRh, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey)),
      '2026-12-20T13:20:00.100Z'
    );
    j0 = appendEntry(
      j0,
      'rules-signature',
      signRules(baseRh, 'dana', hexToBytes(DEMO_KEYS.dana!.secretKey)),
      '2026-12-20T13:20:00.200Z'
    );
    const a1 = signDecision(
      decisionHash(baseDecision),
      'boris',
      hexToBytes(DEMO_KEYS.boris!.secretKey)
    );
    const j1 = appendEntry(j0, 'approval', a1, '2026-12-20T13:20:01.000Z');
    const dataWithVote: StoredData = {
      journal: j1,
      decisions: [baseDecision],
      head: computeJournalHead(j1),
    };

    expect(countApprovalsByRulesPeriod(dataWithVote.journal).currentPeriodApprovals).toBe(1);

    // Declare recusal for Aliya on m1 -> appends rules-fixed, resets current-period votes to 0.
    const recRes = applyDeclareRecusal({
      journalOk: true,
      status: 'voting',
      currentRules: baseRules,
      memberId: 'aliya',
      milestoneId: 'm1',
      data: dataWithVote,
      at: '2026-12-20T13:20:02.000Z',
    });
    expect(recRes.ok).toBe(true);
    if (!recRes.ok) return;

    expect(recRes.rules.recusals).toEqual([{ milestoneId: 'm1', memberId: 'aliya' }]);
    expect(recRes.rulesHash).not.toBe(baseRh);
    expect(recRes.nextData.journal[recRes.nextData.journal.length - 1]?.type).toBe('rules-fixed');
    // Contract v2 (K1): new rules start at rules-pending until re-endorsed.
    expect(recRes.verify.state?.status).toBe('rules-pending');

    // Old votes stop counting in the new period.
    const periodCounts = countApprovalsByRulesPeriod(recRes.nextData.journal);
    expect(periodCounts.currentPeriodApprovals).toBe(0);
    expect(periodCounts.earlierPeriodApprovals).toBe(1);
    expect(recRes.verify.state?.verdict.perVote).toEqual([]);
    expect(recRes.verify.state?.verdict.tallies[0]?.counted).toBe(0);

    // Re-endorse the new rules (threshold 2) to re-enter voting.
    let jEndorsed = appendEntry(
      recRes.nextData.journal,
      'rules-signature',
      signRules(recRes.rulesHash, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey)),
      '2026-12-20T13:20:02.100Z'
    );
    jEndorsed = appendEntry(
      jEndorsed,
      'rules-signature',
      signRules(recRes.rulesHash, 'dana', hexToBytes(DEMO_KEYS.dana!.secretKey)),
      '2026-12-20T13:20:02.200Z'
    );
    const vEndorsed = verifyJournal(jEndorsed, recRes.nextData.decisions);
    expect(vEndorsed.ok).toBe(true);
    expect(vEndorsed.state?.status).toBe('voting');

    // Old decision is now stale; signing is disabled and message points to Edit a copy.
    const signGate = canSignSelectedDecision({
      journalOk: vEndorsed.ok,
      allowed: vEndorsed.state?.allowed,
      decision: baseDecision,
      currentRulesHash: recRes.rulesHash,
    });
    expect(signGate.ok).toBe(false);
    if (!signGate.ok) {
      expect(signGate.reason).toMatch(/Edit a copy/i);
    }

    // Edit a copy binds to the new rulesHash and can be signed.
    const freshCopy = buildCopyDecision(baseDecision, recRes.rulesHash, {
      recipient: baseDecision.recipient,
      amountZat: baseDecision.amountZat,
      memo: baseDecision.memo,
    });
    expect(validateDecision(freshCopy, recRes.rules).ok).toBe(true);
    expect(
      canSignSelectedDecision({
        journalOk: true,
        allowed: vEndorsed.state?.allowed,
        decision: freshCopy,
        currentRulesHash: recRes.rulesHash,
      }).ok
    ).toBe(true);

    // Duplicate recusal for Aliya on m1 is refused.
    const dupRec = buildRulesWithRecusal(recRes.rules, 'aliya', 'm1');
    expect(dupRec.ok).toBe(false);

    // After request-opened (even if cancelled) and when closed, recusal is disallowed.
    const dFreshHash = decisionHash(freshCopy);
    const j2 = appendEntry(
      jEndorsed,
      'approval',
      signDecision(dFreshHash, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey)),
      '2026-12-20T13:20:03.000Z'
    );
    const j3 = appendEntry(
      j2,
      'approval',
      signDecision(dFreshHash, 'dana', hexToBytes(DEMO_KEYS.dana!.secretKey)),
      '2026-12-20T13:20:04.000Z'
    );
    const jReq = appendEntry(
      j3,
      'request-opened',
      { decisionHash: dFreshHash, uri: buildRequest(freshCopy) },
      '2026-12-20T13:20:05.000Z'
    );
    expect(
      canDeclareRecusal({
        journalOk: true,
        status: 'request-open',
        journal: jReq,
        currentRules: recRes.rules,
        milestoneId: 'm1',
      }).ok
    ).toBe(false);

    const jCancelled = appendEntry(
      jReq,
      'cancelled',
      { reason: 'wallet timeout' },
      '2026-12-20T13:20:06.000Z'
    );
    expect(
      canDeclareRecusal({
        journalOk: true,
        status: 'approved',
        journal: jCancelled,
        currentRules: recRes.rules,
        milestoneId: 'm1',
      }).ok
    ).toBe(false);

    const jPaid = appendEntry(
      jReq,
      'paid-claimed',
      { txid: 'demo-tx-1', demo: true },
      '2026-12-20T13:20:07.000Z'
    );
    const jClosed = appendEntry(jPaid, 'closed', {}, '2026-12-20T13:20:08.000Z');
    expect(
      canDeclareRecusal({
        journalOk: true,
        status: 'closed',
        journal: jClosed,
        currentRules: recRes.rules,
        milestoneId: 'm1',
      }).ok
    ).toBe(false);
  });

  it('two recusals out of three at threshold 2 produces core verdict "unreachable" and clear UI message', () => {
    const store = createMemoryStorage();
    // DEMO_RULES already has 1 recusal (aliya on m1) with 3 members and threshold 2.
    const initial = createInitialDemoData();
    const s0 = saveStoredData(initial, null, store);
    expect(s0.ok).toBe(true);
    if (!s0.ok) return;

    // Declare 2nd recusal (boris on m1) -> only dana remains eligible (< threshold 2).
    const rec2 = applyDeclareRecusal({
      journalOk: true,
      status: 'voting',
      currentRules: DEMO_RULES,
      memberId: 'boris',
      milestoneId: 'm1',
      data: initial,
      at: '2026-12-20T13:30:00.000Z',
    });
    expect(rec2.ok).toBe(true);
    if (!rec2.ok) return;

    expect(rec2.verify.ok).toBe(true);
    expect(rec2.verify.state?.status).toBe('blocked');
    expect(rec2.verify.state?.verdict.status).toBe('unreachable');
    expect(rec2.verify.state?.verdict.eligibleMembers).toEqual(['dana']);
    expect(rec2.verify.state?.verdict.threshold).toBe(2);
    expect(rec2.verify.state?.allowed).toEqual([]);

    const display = formatVerdictDisplay(rec2.verify.state?.verdict);
    expect(display.tone).toBe('danger');
    expect(display.text).toBe('Quorum unreachable — threshold is never lowered');

    // Persisting via CAS succeeds and reloads cleanly in blocked/unreachable state.
    const s1 = commitSnapshotMutation({
      rendered: { token: s0.token, raw: s0.raw },
      latestKnown: { token: s0.token, raw: s0.raw },
      nextData: rec2.nextData,
      storage: store,
    });
    expect(s1.ok).toBe(true);

    const reloaded = readStorageSnapshot(store);
    expect(reloaded.load.ok).toBe(true);
    if (!reloaded.load.ok) return;
    const vReload = verifyJournal(reloaded.load.data.journal, reloaded.load.data.decisions);
    expect(vReload.ok).toBe(true);
    expect(vReload.state?.verdict.status).toBe('unreachable');
    expect(vReload.state?.status).toBe('blocked');
  });

  it('validates txid input: real mode trims + lowercases 64 hex chars; demo mode allows demo txids', () => {
    const validLower = '0123456789abcdef'.repeat(4);
    const validUpperPadded = `  ${validLower.toUpperCase()} \n`;

    // Real mode (demo=false): trims + lowercases valid 64 hex.
    expect(validateTxidInput(validLower, false)).toEqual({
      ok: true,
      txid: validLower,
      demo: false,
    });
    expect(validateTxidInput(validUpperPadded, false)).toEqual({
      ok: true,
      txid: validLower,
      demo: false,
    });

    // Real mode rejects non-hex, wrong length, empty, demo strings.
    for (const bad of [
      '',
      '   ',
      'demo-tx-001',
      'a'.repeat(63),
      'a'.repeat(65),
      'g'.repeat(64),
      `0x${'a'.repeat(62)}`,
    ]) {
      const res = validateTxidInput(bad, false);
      expect(res.ok, bad).toBe(false);
    }

    // Demo mode (demo=true): accepts demo txid up to 128 chars, rejects empty or >128.
    expect(validateTxidInput('  demo-tx-001  ', true)).toEqual({
      ok: true,
      txid: 'demo-tx-001',
      demo: true,
    });
    expect(validateTxidInput('', true).ok).toBe(false);
    expect(validateTxidInput('x'.repeat(129), true).ok).toBe(false);
  });

  it('detects personal data heuristics in memo (email, 7+ digit phone, URL with query) as non-blocking warning', () => {
    // Email address
    const emailRes = detectMemoPii('Send receipt to alice.smith@example.org');
    expect(emailRes.hasWarning).toBe(true);
    expect(emailRes.kinds).toContain('email');
    expect(emailRes.message).toBe(MEMO_PII_WARNING);

    // Phone numbers of 7+ digits (various formats)
    for (const phoneMemo of [
      'Call +1 (555) 123-4567 for invoice',
      'Phone: 555-1234',
      'Reach me at +44 20 7946 0958',
      'Contact 555.123.4567',
      'Ext 1234567',
    ]) {
      const phoneRes = detectMemoPii(phoneMemo);
      expect(phoneRes.hasWarning, phoneMemo).toBe(true);
      expect(phoneRes.kinds, phoneMemo).toContain('phone');
      expect(phoneRes.message).toBe(MEMO_PII_WARNING);
    }

    // URL with query string
    for (const urlMemo of [
      'Invoice https://example.com/pay?user=alice&id=42',
      'See http://grants.org/?token=secret',
      'Ref www.example.org/doc?ref=123',
    ]) {
      const urlRes = detectMemoPii(urlMemo);
      expect(urlRes.hasWarning, urlMemo).toBe(true);
      expect(urlRes.kinds, urlMemo).toContain('url-query');
      expect(urlRes.message).toBe(MEMO_PII_WARNING);
    }

    // Clean memos do NOT trigger false positives.
    for (const cleanMemo of [
      '',
      'Milestone 1: ZIP-321 parser and tests',
      'Grant 2026-12-20 milestone m1 payout',
      'PR https://github.com/org/repo/pull/42',
      'Ref #123456',
    ]) {
      const cleanRes = detectMemoPii(cleanMemo);
      expect(cleanRes.hasWarning, cleanMemo).toBe(false);
      expect(cleanRes.kinds, cleanMemo).toEqual([]);
      expect(cleanRes.message).toBeNull();
    }

    // Non-blocking: a decision with a PII warning in memo still passes validateDecision.
    const decisionWithEmail = buildCopyDecision(DEMO_DECISION, DEMO_DECISION.rulesHash, {
      recipient: DEMO_DECISION.recipient,
      amountZat: DEMO_DECISION.amountZat,
      memo: 'Contact alice@example.com for milestone 1',
    });
    expect(detectMemoPii(decisionWithEmail.memo).hasWarning).toBe(true);
    expect(validateDecision(decisionWithEmail, DEMO_RULES).ok).toBe(true);
  });
});
