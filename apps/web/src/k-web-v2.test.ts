import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  MAX_MEMO_BYTES,
  MEMO_PREFIX,
  appendEntry,
  buildRequest,
  bytesToHexLower,
  checkWalletMemo,
  decisionHash,
  endorsementSummary,
  hexToBytes,
  paymentMemo,
  rulesHash,
  signDecision,
  signRules,
  verifyBundle,
  verifyJournal,
  verifyRulesSignature,
} from './core.ts';
import type { Decision, Rules } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS, DEMO_RULES, DEMO_TAMPERED_DECISION } from './demo-fixtures.ts';
import {
  STORAGE_KEY,
  buildCopyDecision,
  buildVerifiedExportBundle,
  canSignSelectedDecision,
  checkOpenRequestReconcile,
  commitSnapshotMutation,
  computeJournalHead,
  createInitialDemoData,
  readStorageSnapshot,
  saveStoredData,
} from './storage.ts';
import type { StoredData } from './storage.ts';
import {
  applyDeclareRecusal,
  applyDemoRulesEndorsement,
  applyExternalSignature,
  formatRecusalNotice,
  formatRulesPendingText,
  formatVerdictDisplay,
  getCurrentPeriodEndorsements,
} from './real-mode.ts';
import {
  applyAddFirstDecision,
  applyOwnKeyApproval,
  applyOwnKeyRulesEndorsement,
  buildMemoPlaceholder,
  createNewGrantData,
  estimatePaymentMemoBytes,
} from './grant-flow.ts';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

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

function makeKeypair(seedByte: number): { secretKeyHex: string; secretKey: Uint8Array; pubkey: string } {
  const secretKey = new Uint8Array(32).fill(seedByte);
  const secretKeyHex = bytesToHexLower(secretKey);
  const pubkey = bytesToHexLower(ed25519.getPublicKey(secretKey));
  return { secretKeyHex, secretKey, pubkey };
}

function makeUnendorsedDemoData(): StoredData {
  const j0 = appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, '2026-12-20T15:00:00.000Z');
  return {
    journal: j0,
    decisions: [DEMO_DECISION],
    head: computeJournalHead(j0),
  };
}

describe('K-web contract v2: committee rules endorsement, ZGG2 memo, and CLI verify', () => {
  it('Reset demo yields Voting status with rules-fixed followed by 3 valid DEMO rules-signature endorsements', () => {
    const fresh = createInitialDemoData();
    expect(fresh.journal).toHaveLength(4);
    expect(fresh.journal[0]?.type).toBe('rules-fixed');
    expect(fresh.journal[1]?.type).toBe('rules-signature');
    expect(fresh.journal[2]?.type).toBe('rules-signature');
    expect(fresh.journal[3]?.type).toBe('rules-signature');

    const endorsedIds = fresh.journal
      .slice(1)
      .map((e) => (e.type === 'rules-signature' ? e.payload.memberId : ''));
    expect(endorsedIds).toEqual(['aliya', 'boris', 'dana']);

    for (const entry of fresh.journal.slice(1)) {
      expect(entry.type).toBe('rules-signature');
      if (entry.type === 'rules-signature') {
        expect(verifyRulesSignature(entry.payload, DEMO_RULES)).toBe(true);
      }
    }

    const summary = endorsementSummary(fresh.journal);
    expect(summary).toEqual({ endorsed: 3, threshold: 2 });

    const endorsements = getCurrentPeriodEndorsements(fresh.journal, DEMO_RULES);
    expect(endorsements.endorsedCount).toBe(3);
    expect(endorsements.threshold).toBe(2);
    expect(endorsements.isEndorsed).toBe(true);
    expect(endorsements.perMember.every((m) => m.endorsed)).toBe(true);

    const verified = verifyJournal(fresh.journal, fresh.decisions);
    expect(verified.ok).toBe(true);
    expect(verified.errors).toEqual([]);
    expect(verified.state?.status).toBe('voting');
    expect(verified.state?.allowed).toEqual(['approve']);
  });

  it('displays k-of-threshold endorsement progress and per-member state while rules-pending', () => {
    const unendorsed = makeUnendorsedDemoData();
    const v0 = verifyJournal(unendorsed.journal, unendorsed.decisions);
    expect(v0.ok).toBe(true);
    expect(v0.state?.status).toBe('rules-pending');
    expect(v0.state?.allowed).toEqual(['endorse-rules']);

    const e0 = getCurrentPeriodEndorsements(unendorsed.journal, DEMO_RULES);
    expect(e0.endorsedCount).toBe(0);
    expect(e0.threshold).toBe(2);
    expect(e0.isEndorsed).toBe(false);
    expect(e0.perMember.map((m) => [m.member.id, m.endorsed])).toEqual([
      ['aliya', false],
      ['boris', false],
      ['dana', false],
    ]);
    expect(formatRulesPendingText(e0.endorsedCount, e0.threshold)).toBe(
      'Rules awaiting committee signatures: 0 of 2'
    );
    expect(
      formatVerdictDisplay(v0.state?.verdict, {
        status: v0.state?.status,
        endorsedCount: e0.endorsedCount,
        threshold: e0.threshold,
      })
    ).toEqual({
      text: 'Rules awaiting committee signatures: 0 of 2',
      tone: 'warn',
    });

    // After 1 endorsement (aliya, who is recused on m1, can still endorse rules!)
    const r1 = applyDemoRulesEndorsement({
      memberId: 'aliya',
      isDemoMode: true,
      keyFixture: DEMO_KEYS.aliya,
      journalOk: v0.ok,
      allowed: v0.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rulesHash(DEMO_RULES),
      data: unendorsed,
      at: '2026-12-20T15:01:00.000Z',
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.verify.state?.status).toBe('rules-pending');

    const e1 = getCurrentPeriodEndorsements(r1.nextData.journal, DEMO_RULES);
    expect(e1.endorsedCount).toBe(1);
    expect(e1.isEndorsed).toBe(false);
    expect(e1.perMember.map((m) => [m.member.id, m.endorsed])).toEqual([
      ['aliya', true],
      ['boris', false],
      ['dana', false],
    ]);
    expect(formatRulesPendingText(e1.endorsedCount, e1.threshold)).toBe(
      'Rules awaiting committee signatures: 1 of 2'
    );
  });

  it('DEMO endorse transitions rules-pending -> voting via CAS and refuses duplicate, non-demo mode, or key mismatch', () => {
    const store = createMemoryStorage();
    const unendorsed = makeUnendorsedDemoData();
    const rh = rulesHash(DEMO_RULES);
    const s0 = saveStoredData(unendorsed, null, store);
    expect(s0.ok).toBe(true);
    if (!s0.ok) return;

    const v0 = verifyJournal(unendorsed.journal, unendorsed.decisions);
    expect(v0.state?.status).toBe('rules-pending');

    // Refused outside demo mode
    const outsideDemo = applyDemoRulesEndorsement({
      memberId: 'aliya',
      isDemoMode: false,
      keyFixture: DEMO_KEYS.aliya,
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      data: unendorsed,
      at: '2026-12-20T15:02:00.000Z',
    });
    expect(outsideDemo.ok).toBe(false);
    if (!outsideDemo.ok) expect(outsideDemo.code).toBe('demo-disabled');

    // Refused on DEMO key pubkey mismatch
    const wrongFixture = applyDemoRulesEndorsement({
      memberId: 'aliya',
      isDemoMode: true,
      keyFixture: DEMO_KEYS.boris,
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      data: unendorsed,
      at: '2026-12-20T15:02:00.000Z',
    });
    expect(wrongFixture.ok).toBe(false);
    if (!wrongFixture.ok) expect(wrongFixture.code).toBe('key-mismatch');

    // 1st DEMO endorse (aliya)
    const e1 = applyDemoRulesEndorsement({
      memberId: 'aliya',
      isDemoMode: true,
      keyFixture: DEMO_KEYS.aliya,
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      data: unendorsed,
      at: '2026-12-20T15:02:01.000Z',
    });
    expect(e1.ok).toBe(true);
    if (!e1.ok) return;
    expect(verifyRulesSignature(e1.signature, DEMO_RULES)).toBe(true);
    expect(e1.verify.state?.status).toBe('rules-pending');

    const s1 = commitSnapshotMutation({
      rendered: { token: s0.token, raw: s0.raw },
      latestKnown: { token: s0.token, raw: s0.raw },
      nextData: e1.nextData,
      storage: store,
    });
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;

    // Duplicate DEMO endorse by aliya refused
    const dup = applyDemoRulesEndorsement({
      memberId: 'aliya',
      isDemoMode: true,
      keyFixture: DEMO_KEYS.aliya,
      journalOk: true,
      allowed: e1.verify.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      data: e1.nextData,
      at: '2026-12-20T15:02:02.000Z',
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.code).toBe('duplicate');

    // 2nd DEMO endorse (boris) -> threshold 2 reached -> voting!
    const e2 = applyDemoRulesEndorsement({
      memberId: 'boris',
      isDemoMode: true,
      keyFixture: DEMO_KEYS.boris,
      journalOk: true,
      allowed: e1.verify.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      data: e1.nextData,
      at: '2026-12-20T15:02:03.000Z',
    });
    expect(e2.ok).toBe(true);
    if (!e2.ok) return;
    expect(e2.verify.state?.status).toBe('voting');
    expect(e2.verify.state?.allowed).toEqual(['approve']);

    const s2 = commitSnapshotMutation({
      rendered: { token: s1.token, raw: s1.raw },
      latestKnown: { token: s1.token, raw: s1.raw },
      nextData: e2.nextData,
      storage: store,
    });
    expect(s2.ok).toBe(true);
  });

  it('Start a new grant starts at rules-pending; own-key endorse works via JSON and raw 64-hex without persisting secrets', () => {
    const store = createMemoryStorage();
    const alice = makeKeypair(111);
    const bob = makeKeypair(112);
    const outsider = makeKeypair(113);

    const grant = createNewGrantData(
      {
        grantId: 'v2-own-key',
        milestoneId: 'm1',
        members: [
          { id: 'alice', name: 'Alice', pubkey: alice.pubkey },
          { id: 'bob', name: 'Bob', pubkey: bob.pubkey },
        ],
        threshold: 2,
        recusals: [],
      },
      '2026-12-20T15:05:00.000Z'
    );
    expect(grant.ok).toBe(true);
    if (!grant.ok) return;
    expect(grant.verify.state?.status).toBe('rules-pending');
    expect(grant.verify.state?.allowed).toEqual(['endorse-rules']);

    const s0 = saveStoredData(grant.data, null, store);
    expect(s0.ok).toBe(true);
    if (!s0.ok) return;

    // Pubkey mismatch refused (never echoes secret)
    const badKey = applyOwnKeyRulesEndorsement({
      rawInput: outsider.secretKeyHex,
      selectedMemberId: 'alice',
      journalOk: true,
      allowed: grant.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: grant.data,
      at: '2026-12-20T15:05:01.000Z',
    });
    expect(badKey.ok).toBe(false);
    if (!badKey.ok) {
      expect(badKey.code).toBe('pubkey-mismatch');
      expect(badKey.reason).not.toContain(outsider.secretKeyHex);
    }

    // 1st endorse via zgg keygen JSON (alice)
    const aliceJson = JSON.stringify({
      memberId: 'alice',
      secretKey: alice.secretKeyHex,
      pubkey: alice.pubkey,
    });
    const end1 = applyOwnKeyRulesEndorsement({
      rawInput: aliceJson,
      journalOk: true,
      allowed: grant.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: grant.data,
      at: '2026-12-20T15:05:02.000Z',
    });
    expect(end1.ok).toBe(true);
    if (!end1.ok) return;
    expect(verifyRulesSignature(end1.signature, grant.rules)).toBe(true);
    expect(end1.verify.state?.status).toBe('rules-pending');

    // Duplicate own-key endorse refused
    const dupEnd = applyOwnKeyRulesEndorsement({
      rawInput: aliceJson,
      journalOk: true,
      allowed: end1.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: end1.nextData,
      at: '2026-12-20T15:05:03.000Z',
    });
    expect(dupEnd.ok).toBe(false);
    if (!dupEnd.ok) expect(dupEnd.code).toBe('duplicate');

    const s1 = commitSnapshotMutation({
      rendered: { token: s0.token, raw: s0.raw },
      latestKnown: { token: s0.token, raw: s0.raw },
      nextData: end1.nextData,
      storage: store,
    });
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;

    // 2nd endorse via raw 64-hex key (bob) -> voting!
    const end2 = applyOwnKeyRulesEndorsement({
      rawInput: bob.secretKeyHex,
      selectedMemberId: 'bob',
      journalOk: true,
      allowed: end1.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: end1.nextData,
      at: '2026-12-20T15:05:04.000Z',
    });
    expect(end2.ok).toBe(true);
    if (!end2.ok) return;
    expect(end2.verify.state?.status).toBe('voting');

    const s2 = commitSnapshotMutation({
      rendered: { token: s1.token, raw: s1.raw },
      latestKnown: { token: s1.token, raw: s1.raw },
      nextData: end2.nextData,
      storage: store,
    });
    expect(s2.ok).toBe(true);

    // No secret keys ever stored
    const raw = store.getItem(STORAGE_KEY) ?? '';
    expect(raw.toLowerCase()).not.toContain(alice.secretKeyHex.toLowerCase());
    expect(raw.toLowerCase()).not.toContain(bob.secretKeyHex.toLowerCase());
    expect(raw).not.toContain('secretKey');
  });

  it('pasted external signature auto-detects RulesSignature vs Approval and enforces all acceptance/refusal rules', () => {
    const store = createMemoryStorage();
    const alice = makeKeypair(121);
    const bob = makeKeypair(122);
    const carol = makeKeypair(123);
    const outsider = makeKeypair(124);

    const grant = createNewGrantData(
      {
        grantId: 'v2-external-sig',
        milestoneId: 'm1',
        members: [
          { id: 'alice', name: 'Alice', pubkey: alice.pubkey },
          { id: 'bob', name: 'Bob', pubkey: bob.pubkey },
          { id: 'carol', name: 'Carol', pubkey: carol.pubkey },
        ],
        threshold: 2,
        recusals: [],
      },
      '2026-12-20T15:10:00.000Z'
    );
    expect(grant.ok).toBe(true);
    if (!grant.ok) return;

    const added = applyAddFirstDecision({
      journalOk: true,
      rules: grant.rules,
      currentRulesHash: grant.rulesHash,
      milestoneId: 'm1',
      recipient: DEMO_DECISION.recipient,
      amountTaz: '0.05',
      memo: 'External v2 test',
      data: grant.data,
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    const s0 = saveStoredData(added.nextData, null, store);
    expect(s0.ok).toBe(true);
    if (!s0.ok) return;

    const v0 = verifyJournal(added.nextData.journal, added.nextData.decisions);
    expect(v0.state?.status).toBe('rules-pending');

    // 1. Refused: foreign rulesHash
    const otherRules: Rules = { ...grant.rules, grantId: 'other-grant' };
    const foreignSig = signRules(rulesHash(otherRules), 'alice', alice.secretKey);
    const foreignRes = applyExternalSignature({
      rawText: JSON.stringify(foreignSig),
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: added.nextData,
      at: '2026-12-20T15:10:01.000Z',
    });
    expect(foreignRes.ok).toBe(false);
    if (!foreignRes.ok) {
      expect(foreignRes.kind).toBe('rules-signature');
      expect(foreignRes.code).toBe('foreign-rules');
    }

    // 2. Refused: unknown member
    const unknownSig = signRules(grant.rulesHash, 'mallory', outsider.secretKey);
    const unknownRes = applyExternalSignature({
      rawText: JSON.stringify(unknownSig),
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: added.nextData,
      at: '2026-12-20T15:10:01.000Z',
    });
    expect(unknownRes.ok).toBe(false);
    if (!unknownRes.ok) {
      expect(unknownRes.kind).toBe('rules-signature');
      expect(unknownRes.code).toBe('unknown-member');
    }

    // 3. Refused: wrong signing key for valid member
    const badSig = signRules(grant.rulesHash, 'alice', bob.secretKey);
    const badSigRes = applyExternalSignature({
      rawText: JSON.stringify(badSig),
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: added.nextData,
      at: '2026-12-20T15:10:01.000Z',
    });
    expect(badSigRes.ok).toBe(false);
    if (!badSigRes.ok) {
      expect(badSigRes.kind).toBe('rules-signature');
      expect(badSigRes.code).toBe('invalid-signature');
    }

    // 4. Refused: Approval pasted while status is rules-pending
    const earlyApproval = signDecision(added.decisionHash, 'alice', alice.secretKey);
    const earlyApprovalRes = applyExternalSignature({
      rawText: JSON.stringify(earlyApproval),
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: added.nextData,
      at: '2026-12-20T15:10:01.000Z',
    });
    expect(earlyApprovalRes.ok).toBe(false);
    if (!earlyApprovalRes.ok) {
      expect(earlyApprovalRes.kind).toBe('approval');
      expect(earlyApprovalRes.code).toBe('not-allowed');
    }

    // 5. Accepted: valid RulesSignature from alice (auto-detected)
    const aliceRulesSig = signRules(grant.rulesHash, 'alice', alice.secretKey);
    const acc1 = applyExternalSignature({
      rawText: JSON.stringify(aliceRulesSig, null, 2),
      journalOk: true,
      allowed: v0.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: added.nextData,
      at: '2026-12-20T15:10:02.000Z',
    });
    expect(acc1.ok).toBe(true);
    if (!acc1.ok || acc1.kind !== 'rules-signature') return;
    expect(acc1.member.id).toBe('alice');
    expect(acc1.verify.state?.status).toBe('rules-pending');

    // 6. Refused: duplicate RulesSignature from alice
    const dupRes = applyExternalSignature({
      rawText: JSON.stringify(aliceRulesSig),
      journalOk: true,
      allowed: acc1.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: acc1.nextData,
      at: '2026-12-20T15:10:03.000Z',
    });
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) {
      expect(dupRes.kind).toBe('rules-signature');
      expect(dupRes.code).toBe('duplicate');
    }

    // 7. Accepted: 2nd valid RulesSignature from bob -> status becomes voting
    const bobRulesSig = signRules(grant.rulesHash, 'bob', bob.secretKey);
    const acc2 = applyExternalSignature({
      rawText: JSON.stringify(bobRulesSig),
      journalOk: true,
      allowed: acc1.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: acc1.nextData,
      at: '2026-12-20T15:10:04.000Z',
    });
    expect(acc2.ok).toBe(true);
    if (!acc2.ok || acc2.kind !== 'rules-signature') return;
    expect(acc2.verify.state?.status).toBe('voting');

    // 8. Now in voting: pasting an Approval JSON auto-detects as 'approval' and succeeds!
    const approvalRes = applyExternalSignature({
      rawText: JSON.stringify(earlyApproval),
      journalOk: true,
      allowed: acc2.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: acc2.nextData,
      at: '2026-12-20T15:10:05.000Z',
    });
    expect(approvalRes.ok).toBe(true);
    if (!approvalRes.ok || approvalRes.kind !== 'approval') return;
    expect(approvalRes.member.id).toBe('alice');
    expect(approvalRes.verify.state?.verdict.tallies[0]?.counted).toBe(1);

    // Persist final state via CAS
    const sFinal = commitSnapshotMutation({
      rendered: { token: s0.token, raw: s0.raw },
      latestKnown: { token: s0.token, raw: s0.raw },
      nextData: approvalRes.nextData,
      storage: store,
    });
    expect(sFinal.ok).toBe(true);
  });

  it('approvals before rules endorsement are blocked by web gates and never count in journal verification even after later endorsements', () => {
    const unendorsed = makeUnendorsedDemoData();
    const rh = rulesHash(DEMO_RULES);
    const dHash = decisionHash(DEMO_DECISION);
    const v0 = verifyJournal(unendorsed.journal, unendorsed.decisions);
    expect(v0.state?.status).toBe('rules-pending');

    // Web signing gate blocks approvals while rules-pending
    const gate = canSignSelectedDecision({
      journalOk: v0.ok,
      allowed: v0.state?.allowed,
      decision: DEMO_DECISION,
      currentRulesHash: rh,
    });
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reason).toMatch(/endorse/i);

    // Own-key approval is refused while rules-pending
    const ownAttempt = applyOwnKeyApproval({
      rawInput: DEMO_KEYS.boris!.secretKey,
      selectedMemberId: 'boris',
      journalOk: v0.ok,
      allowed: v0.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      decision: DEMO_DECISION,
      data: unendorsed,
      at: '2026-12-20T15:15:01.000Z',
    });
    expect(ownAttempt.ok).toBe(false);
    if (!ownAttempt.ok) expect(ownAttempt.code).toBe('not-allowed');

    // Even if approvals were appended structurally before endorsements, core verifyJournal
    // does NOT count them — not even after threshold endorsements are appended later.
    let j = appendEntry(
      unendorsed.journal,
      'approval',
      signDecision(dHash, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey)),
      '2026-12-20T15:15:01.000Z'
    );
    j = appendEntry(
      j,
      'approval',
      signDecision(dHash, 'dana', hexToBytes(DEMO_KEYS.dana!.secretKey)),
      '2026-12-20T15:15:02.000Z'
    );
    const vBeforeEndorse = verifyJournal(j, [DEMO_DECISION]);
    expect(vBeforeEndorse.ok).toBe(true);
    expect(vBeforeEndorse.state?.status).toBe('rules-pending');
    expect(vBeforeEndorse.state?.verdict.tallies[0]?.counted).toBe(0);

    // Append endorsements AFTER those approvals -> status moves to voting, but early approvals STILL count as 0!
    j = appendEntry(
      j,
      'rules-signature',
      signRules(rh, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey)),
      '2026-12-20T15:15:03.000Z'
    );
    j = appendEntry(
      j,
      'rules-signature',
      signRules(rh, 'dana', hexToBytes(DEMO_KEYS.dana!.secretKey)),
      '2026-12-20T15:15:04.000Z'
    );
    const vAfterEndorse = verifyJournal(j, [DEMO_DECISION]);
    expect(vAfterEndorse.ok).toBe(true);
    expect(vAfterEndorse.state?.status).toBe('voting');
    expect(vAfterEndorse.state?.verdict.status).toBe('pending');
    expect(vAfterEndorse.state?.verdict.tallies[0]?.counted).toBe(0);
  });

  it('declaring a recusal fixes new rules, returns to rules-pending, and warns that members must re-sign the rules and re-approve', () => {
    const baseRules: Rules = { ...DEMO_RULES, recusals: [] };
    const baseRh = rulesHash(baseRules);
    const baseDecision: Decision = { ...DEMO_DECISION, rulesHash: baseRh };

    let j = appendEntry([], 'rules-fixed', { rules: baseRules }, '2026-12-20T15:20:00.000Z');
    j = appendEntry(
      j,
      'rules-signature',
      signRules(baseRh, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey)),
      '2026-12-20T15:20:01.000Z'
    );
    j = appendEntry(
      j,
      'rules-signature',
      signRules(baseRh, 'dana', hexToBytes(DEMO_KEYS.dana!.secretKey)),
      '2026-12-20T15:20:02.000Z'
    );
    const data: StoredData = {
      journal: j,
      decisions: [baseDecision],
      head: computeJournalHead(j),
    };

    const rec = applyDeclareRecusal({
      journalOk: true,
      status: 'voting',
      currentRules: baseRules,
      memberId: 'aliya',
      milestoneId: 'm1',
      data,
      at: '2026-12-20T15:20:03.000Z',
    });
    expect(rec.ok).toBe(true);
    if (!rec.ok) return;

    // Status returns to rules-pending with 0 endorsements for the new rules
    expect(rec.verify.state?.status).toBe('rules-pending');
    expect(rec.verify.state?.allowed).toEqual(['endorse-rules']);
    const endAfter = getCurrentPeriodEndorsements(rec.nextData.journal, rec.rules);
    expect(endAfter.endorsedCount).toBe(0);
    expect(endAfter.threshold).toBe(2);

    // Notice explicitly says members must re-sign the rules and re-approve
    const notice = formatRecusalNotice({
      memberLabel: 'Aliya (DEMO)',
      milestoneId: 'm1',
      rulesHash: rec.rulesHash,
      threshold: rec.rules.threshold,
      unreachable: false,
    });
    expect(notice).toMatch(/re-sign the rules/i);
    expect(notice).toMatch(/re-approve/i);

    // Old rules-signature is rejected as foreign against the new rules
    const oldRulesSig = signRules(baseRh, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey));
    const foreignRes = applyExternalSignature({
      rawText: JSON.stringify(oldRulesSig),
      journalOk: true,
      allowed: rec.verify.state?.allowed,
      currentRules: rec.rules,
      currentRulesHash: rec.rulesHash,
      data: rec.nextData,
      at: '2026-12-20T15:20:04.000Z',
    });
    expect(foreignRes.ok).toBe(false);
    if (!foreignRes.ok) expect(foreignRes.code).toBe('foreign-rules');
  });

  it('ZGG2 memo placeholders and byte counter come from core with full 64-hex hash', () => {
    expect(MEMO_PREFIX).toBe('ZGG2');

    // Placeholder with an active decision equals core paymentMemo (ZGG2 + full 64-hex decisionHash)
    const phWithDecision = buildMemoPlaceholder({
      targetDecision: DEMO_DECISION,
      grantId: DEMO_RULES.grantId,
      milestoneId: DEMO_DECISION.milestoneId,
    });
    expect(phWithDecision).toBe(paymentMemo(DEMO_DECISION));
    expect(phWithDecision.startsWith(`ZGG2;g=${DEMO_DECISION.grantId};m=${DEMO_DECISION.milestoneId};d=${decisionHash(DEMO_DECISION)}\n`)).toBe(true);
    expect(phWithDecision).not.toContain('ZGG1');

    // Fallback placeholder (when 0 decisions yet) still uses ZGG2 + 64-hex placeholder hash
    const phFallback = buildMemoPlaceholder({
      grantId: 'my-grant',
      milestoneId: 'm1',
    });
    expect(phFallback).toMatch(/^ZGG2;g=my-grant;m=m1;d=[0-9a-f]{64}\n/);
    expect(phFallback).not.toContain('ZGG1');

    // Byte counter uses core ZGG2 format and matches exact paymentMemo byte length
    const exactBytes = new TextEncoder().encode(paymentMemo(DEMO_DECISION)).length;
    expect(
      estimatePaymentMemoBytes(DEMO_DECISION.grantId, DEMO_DECISION.milestoneId, DEMO_DECISION.memo)
    ).toBe(exactBytes);
    expect(
      estimatePaymentMemoBytes(DEMO_DECISION.grantId, DEMO_DECISION.milestoneId, 'a'.repeat(MAX_MEMO_BYTES))
    ).toBeGreaterThan(MAX_MEMO_BYTES);
  });

  it('Acceptance: node cli/zgg.ts verify exits 0 on a bundle exported by web storage helpers after the README demo flow', () => {
    const store = createMemoryStorage();
    const initial = createInitialDemoData();
    const s0 = saveStoredData(initial, null, store);
    expect(s0.ok).toBe(true);
    if (!s0.ok) return;

    const dHash = decisionHash(DEMO_DECISION);
    const signDemo = (data: StoredData, memberId: string, at: string): StoredData => {
      const approval = signDecision(dHash, memberId, hexToBytes(DEMO_KEYS[memberId]!.secretKey));
      const nextJournal = appendEntry(data.journal, 'approval', approval, at);
      return { journal: nextJournal, decisions: data.decisions, head: computeJournalHead(nextJournal) };
    };

    // Steps 1-2: Aliya (recused) + Boris + Dana sign -> Approved
    let cur = signDemo(initial, 'aliya', '2026-12-20T16:00:01.000Z');
    cur = signDemo(cur, 'boris', '2026-12-20T16:00:02.000Z');
    cur = signDemo(cur, 'dana', '2026-12-20T16:00:03.000Z');

    // Step 3: Edit a copy (alternate recipient)
    const modifiedCopy = buildCopyDecision(DEMO_DECISION, rulesHash(DEMO_RULES), {
      recipient: DEMO_TAMPERED_DECISION.recipient,
      amountZat: DEMO_DECISION.amountZat,
      memo: DEMO_DECISION.memo,
    });
    cur = { ...cur, decisions: [...cur.decisions, modifiedCopy] };

    // Step 4: Open payment request after reconciliation
    const uri = buildRequest(DEMO_DECISION);
    expect(checkOpenRequestReconcile(uri, DEMO_DECISION).ok).toBe(true);
    const jReq = appendEntry(
      cur.journal,
      'request-opened',
      { decisionHash: dHash, uri },
      '2026-12-20T16:00:04.000Z'
    );
    cur = { journal: jReq, decisions: cur.decisions, head: computeJournalHead(jReq) };
    const sReq = commitSnapshotMutation({
      rendered: { token: s0.token, raw: s0.raw },
      latestKnown: { token: s0.token, raw: s0.raw },
      nextData: cur,
      storage: store,
    });
    expect(sReq.ok).toBe(true);
    if (!sReq.ok) return;

    // Step 5-6: Reload, claim demo txid, close milestone
    const reload1 = readStorageSnapshot(store);
    expect(reload1.load.ok).toBe(true);
    if (!reload1.load.ok) return;
    const jPaid = appendEntry(
      reload1.load.data.journal,
      'paid-claimed',
      { txid: 'demo-tx-v2-001', demo: true },
      '2026-12-20T16:00:05.000Z'
    );
    const jClosed = appendEntry(jPaid, 'closed', {}, '2026-12-20T16:00:06.000Z');
    const closedData: StoredData = {
      journal: jClosed,
      decisions: reload1.load.data.decisions,
      head: computeJournalHead(jClosed),
    };
    const sClosed = commitSnapshotMutation({
      rendered: { token: reload1.token, raw: reload1.raw },
      latestKnown: { token: reload1.token, raw: reload1.raw },
      nextData: closedData,
      storage: store,
    });
    expect(sClosed.ok).toBe(true);

    // Step 7: Verify ZGG2 wallet memo matches
    const memo = paymentMemo(DEMO_DECISION);
    expect(memo.startsWith('ZGG2;')).toBe(true);
    expect(checkWalletMemo(memo, DEMO_DECISION).status).toBe('matches');

    // Step 8: Export bundle via web helper and verify with `node cli/zgg.ts verify` -> exit 0
    const reload2 = readStorageSnapshot(store);
    expect(reload2.load.ok).toBe(true);
    if (!reload2.load.ok) return;
    const exported = buildVerifiedExportBundle(reload2.load.data);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const bundleJson = JSON.stringify(exported.bundle, null, 2) + '\n';
    expect(verifyBundle(bundleJson).code).toBe(0);

    const tmpDir = mkdtempSync(join(tmpdir(), 'zgg-web-v2-'));
    const bundlePath = join(tmpDir, 'bundle.web-demo.json');
    try {
      writeFileSync(bundlePath, bundleJson, 'utf8');
      const stdout = execFileSync(
        process.execPath,
        [join(REPO_ROOT, 'cli/zgg.ts'), 'verify', bundlePath, '--expect-rules', rulesHash(DEMO_RULES)],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      );
      expect(stdout).toContain('result: payment-request-checked');
      expect(stdout).toContain('verdict: approved');
      expect(stdout).toContain('state: closed');
      expect(stdout).toContain('pinned: true');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
