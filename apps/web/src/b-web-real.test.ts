import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  MAX_MEMO_BYTES,
  appendEntry,
  buildRequest,
  bytesToHexLower,
  decisionHash,
  exportBundle,
  paymentMemo,
  rulesHash,
  validateDecision,
  verifyApproval,
  verifyBundle,
  verifyJournal,
} from './core.ts';
import type { Decision, Rules } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS, DEMO_RULES, DEMO_TAMPERED_DECISION } from './demo-fixtures.ts';
import {
  STORAGE_KEY,
  buildCopyDecision,
  commitSnapshotMutation,
  computeJournalHead,
  createInitialDemoData,
  readStorageSnapshot,
  saveStoredData,
} from './storage.ts';
import type { StoredData } from './storage.ts';
import {
  MAX_GRANT_MEMBERS,
  applyAddFirstDecision,
  applyOwnKeyApproval,
  applyOwnKeyRulesEndorsement,
  buildFirstDecision,
  buildNewGrantRules,
  canStartNewGrant,
  createNewGrantData,
  estimatePaymentMemoBytes,
  hasAnyDemoPubkey,
  inspectOwnKey,
  isDemoModeRules,
  parseOwnKeyInput,
  tazToZat,
  verifyOwnKeyMatchesMember,
} from './grant-flow.ts';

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

describe('B-web real use: new grant, first decision, TAZ conversion, own-key signing, demo mode', () => {
  describe('tazToZat exact conversion edge cases', () => {
    it('converts valid TAZ values accurately using exact integer math', () => {
      expect(tazToZat('0.01')).toEqual({ ok: true, amountZat: '1000000' });
      expect(tazToZat('0.00000001')).toEqual({ ok: true, amountZat: '1' });
      expect(tazToZat('1')).toEqual({ ok: true, amountZat: '100000000' });
      expect(tazToZat('1.23456789')).toEqual({ ok: true, amountZat: '123456789' });
      expect(tazToZat('  0.10000000  ')).toEqual({ ok: true, amountZat: '10000000' });
      expect(tazToZat('21000000')).toEqual({ ok: true, amountZat: '2100000000000000' });
      expect(tazToZat('21000000.00000000')).toEqual({ ok: true, amountZat: '2100000000000000' });
    });

    it('rejects too many decimals, > 21M TAZ, zero, negative, and malformed strings', () => {
      const tooMany = tazToZat('0.000000001');
      expect(tooMany.ok).toBe(false);
      if (!tooMany.ok) expect(tooMany.error).toMatch(/8 decimal/i);

      const tooManyTrailingZero = tazToZat('1.000000000');
      expect(tooManyTrailingZero.ok).toBe(false);

      const overMaxFrac = tazToZat('21000000.00000001');
      expect(overMaxFrac.ok).toBe(false);
      if (!overMaxFrac.ok) expect(overMaxFrac.error).toMatch(/21,000,000/);

      const overMaxWhole = tazToZat('21000001');
      expect(overMaxWhole.ok).toBe(false);

      for (const bad of ['', '   ', '0', '0.0', '0.00000000', '-0.01', '+0.01', '1e-2', '01', '00.5', '.5', '1.', '1,000', 'abc']) {
        expect(tazToZat(bad).ok).toBe(false);
      }
    });
  });

  describe('Start a new grant rules & first decision validation', () => {
    it('validates rules with 1..7 members and recusals per milestone, writes first rules-fixed entry, and adds first decision', () => {
      const k1 = makeKeypair(101);
      const k2 = makeKeypair(102);
      const k3 = makeKeypair(103);

      const grantRes = createNewGrantData(
        {
          grantId: 'zcg-real-2026',
          milestoneId: 'm1',
          members: [
            { id: 'alice', name: 'Alice', pubkey: k1.pubkey },
            { id: 'bob', name: 'Bob', pubkey: k2.pubkey },
            { id: 'carol', name: 'Carol', pubkey: k3.pubkey },
          ],
          threshold: 2,
          recusals: [
            { milestoneId: 'm1', memberId: 'alice' },
            { milestoneId: 'm2', memberId: 'bob' },
          ],
        },
        '2026-12-20T14:00:00.000Z',
        'voting'
      );

      expect(grantRes.ok).toBe(true);
      if (!grantRes.ok) return;

      expect(grantRes.data.journal).toHaveLength(1);
      expect(grantRes.data.journal[0]?.seq).toBe(0);
      expect(grantRes.data.journal[0]?.type).toBe('rules-fixed');
      expect(grantRes.data.decisions).toEqual([]);
      expect(grantRes.verify.ok).toBe(true);
      expect(grantRes.rulesHash).toBe(rulesHash(grantRes.rules));
      expect(isDemoModeRules(grantRes.rules)).toBe(false);

      // Add first decision using TAZ amount conversion and validateDecision
      const decRes = applyAddFirstDecision({
        journalOk: grantRes.verify.ok,
        rules: grantRes.rules,
        currentRulesHash: grantRes.rulesHash,
        milestoneId: 'm1',
        recipient: DEMO_DECISION.recipient,
        amountTaz: '0.01',
        memo: 'Milestone 1 real grant payout',
        data: grantRes.data,
      });

      expect(decRes.ok).toBe(true);
      if (!decRes.ok) return;

      expect(decRes.decision.grantId).toBe('zcg-real-2026');
      expect(decRes.decision.milestoneId).toBe('m1');
      expect(decRes.decision.rulesHash).toBe(grantRes.rulesHash);
      expect(decRes.decision.amountZat).toBe('1000000');
      expect(decRes.nextData.decisions).toHaveLength(1);
      expect(decRes.verify.ok).toBe(true);

      // Adding a second decision through applyAddFirstDecision is refused; Edit a copy works instead.
      const secondAttempt = applyAddFirstDecision({
        journalOk: true,
        rules: grantRes.rules,
        currentRulesHash: grantRes.rulesHash,
        milestoneId: 'm1',
        recipient: DEMO_TAMPERED_DECISION.recipient,
        amountTaz: '0.02',
        memo: 'Second version',
        data: decRes.nextData,
      });
      expect(secondAttempt.ok).toBe(false);

      const copy = buildCopyDecision(decRes.decision, grantRes.rulesHash, {
        recipient: DEMO_TAMPERED_DECISION.recipient,
        amountZat: '2000000',
        memo: 'Edited copy v2',
      });
      expect(validateDecision(copy, grantRes.rules).ok).toBe(true);
    });

    it('supports 1 and 7 members, and rejects 0 or 8 members, invalid fields, and open requests', () => {
      // Open request blocks starting a new grant
      const openGate = canStartNewGrant('request-open');
      expect(openGate.ok).toBe(false);
      if (!openGate.ok) expect(openGate.reason).toMatch(/open payment request/i);
      expect(canStartNewGrant('voting').ok).toBe(true);
      expect(canStartNewGrant('approved').ok).toBe(true);
      expect(canStartNewGrant('sent-claimed').ok).toBe(true);
      expect(canStartNewGrant('closed').ok).toBe(true);

      const k1 = makeKeypair(1);
      expect(
        createNewGrantData(
          {
            grantId: 'solo-grant',
            milestoneId: 'm1',
            members: [{ id: 'solo', name: 'Solo', pubkey: k1.pubkey }],
            threshold: 1,
            recusals: [],
          },
          '2026-12-20T14:00:00.000Z',
          'request-open'
        ).ok
      ).toBe(false);

      // 1 member valid
      expect(
        buildNewGrantRules({
          grantId: 'solo-grant',
          milestoneId: 'm1',
          members: [{ id: 'solo', name: 'Solo', pubkey: k1.pubkey }],
          threshold: 1,
          recusals: [],
        }).ok
      ).toBe(true);

      // 7 members valid
      const sevenMembers = Array.from({ length: MAX_GRANT_MEMBERS }, (_, i) => ({
        id: `member-${i + 1}`,
        name: `Member ${i + 1}`,
        pubkey: makeKeypair(20 + i).pubkey,
      }));
      expect(
        buildNewGrantRules({
          grantId: 'seven-member-grant',
          milestoneId: 'm1',
          members: sevenMembers,
          threshold: 4,
          recusals: [],
        }).ok
      ).toBe(true);

      // 0 members invalid
      expect(
        buildNewGrantRules({
          grantId: 'empty-grant',
          milestoneId: 'm1',
          members: [],
          threshold: 1,
          recusals: [],
        }).ok
      ).toBe(false);

      // 8 members (> MAX_GRANT_MEMBERS) invalid
      const eightMembers = [
        ...sevenMembers,
        { id: 'member-8', name: 'Member 8', pubkey: makeKeypair(40).pubkey },
      ];
      expect(
        buildNewGrantRules({
          grantId: 'eight-member-grant',
          milestoneId: 'm1',
          members: eightMembers,
          threshold: 4,
          recusals: [],
        }).ok
      ).toBe(false);

      // Invalid grantId, milestoneId, bad pubkey, threshold > members, unknown recusal member
      const badGrant = buildNewGrantRules({
        grantId: 'BAD_ID!',
        milestoneId: 'BAD!',
        members: [{ id: 'alice', name: 'Alice', pubkey: 'not-a-hex-key' }],
        threshold: 2,
        recusals: [{ milestoneId: 'm1', memberId: 'ghost' }],
      });
      expect(badGrant.ok).toBe(false);
      if (!badGrant.ok) {
        expect(badGrant.errors.length).toBeGreaterThanOrEqual(4);
      }
    });

    it('validates first decision recipient, amount, and memo byte limit via core helpers', () => {
      const k1 = makeKeypair(51);
      const built = buildNewGrantRules({
        grantId: 'test-grant',
        milestoneId: 'm1',
        members: [{ id: 'alice', name: 'Alice', pubkey: k1.pubkey }],
        threshold: 1,
        recusals: [],
      });
      expect(built.ok).toBe(true);
      if (!built.ok) return;

      // Bad recipient (not a testnet Orchard UA)
      const badRecipient = buildFirstDecision({
        rules: built.rules,
        currentRulesHash: built.rulesHash,
        milestoneId: 'm1',
        recipient: 'tmInvalidTransparentAddress',
        amountTaz: '0.5',
        memo: 'ok',
      });
      expect(badRecipient.ok).toBe(false);

      // Bad TAZ amount (> 21M)
      const badAmount = buildFirstDecision({
        rules: built.rules,
        currentRulesHash: built.rulesHash,
        milestoneId: 'm1',
        recipient: DEMO_DECISION.recipient,
        amountTaz: '21000001',
        memo: 'ok',
      });
      expect(badAmount.ok).toBe(false);

      // Oversized memo (> MAX_MEMO_BYTES)
      const oversizedMemo = 'x'.repeat(MAX_MEMO_BYTES);
      expect(estimatePaymentMemoBytes('test-grant', 'm1', oversizedMemo)).toBeGreaterThan(
        MAX_MEMO_BYTES
      );
      const badMemo = buildFirstDecision({
        rules: built.rules,
        currentRulesHash: built.rulesHash,
        milestoneId: 'm1',
        recipient: DEMO_DECISION.recipient,
        amountTaz: '0.01',
        memo: oversizedMemo,
      });
      expect(badMemo.ok).toBe(false);

      // Live byte estimate matches core paymentMemo byte length exactly
      const validDec = buildFirstDecision({
        rules: built.rules,
        currentRulesHash: built.rulesHash,
        milestoneId: 'm1',
        recipient: DEMO_DECISION.recipient,
        amountTaz: '0.01',
        memo: 'Проверка UTF-8 memo',
      });
      expect(validDec.ok).toBe(true);
      if (validDec.ok) {
        const expectedBytes = new TextEncoder().encode(paymentMemo(validDec.decision)).length;
        expect(estimatePaymentMemoBytes('test-grant', 'm1', validDec.decision.memo)).toBe(
          expectedBytes
        );
      }
    });
  });

  describe('Sign with my key: pubkey check, CAS persist, and zero secret persistence', () => {
    it('signs with zgg keygen JSON and raw 64-hex key, reaches quorum, and NEVER writes secrets to storage', () => {
      const localStore = createMemoryStorage();
      const sessionStore = createMemoryStorage();

      const alice = makeKeypair(61);
      const bob = makeKeypair(62);
      const carol = makeKeypair(63);

      const grant = createNewGrantData(
        {
          grantId: 'real-own-key-grant',
          milestoneId: 'm1',
          members: [
            { id: 'alice', name: 'Alice', pubkey: alice.pubkey },
            { id: 'bob', name: 'Bob', pubkey: bob.pubkey },
            { id: 'carol', name: 'Carol', pubkey: carol.pubkey },
          ],
          threshold: 2,
          recusals: [],
        },
        '2026-12-20T14:10:00.000Z'
      );
      expect(grant.ok).toBe(true);
      if (!grant.ok) return;

      const s0 = saveStoredData(grant.data, null, localStore);
      expect(s0.ok).toBe(true);
      if (!s0.ok) return;

      const added = applyAddFirstDecision({
        journalOk: true,
        rules: grant.rules,
        currentRulesHash: grant.rulesHash,
        milestoneId: 'm1',
        recipient: DEMO_DECISION.recipient,
        amountTaz: '0.25',
        memo: 'Own-key signed payout',
        data: grant.data,
      });
      expect(added.ok).toBe(true);
      if (!added.ok) return;

      const s1 = commitSnapshotMutation({
        rendered: { token: s0.token, raw: s0.raw },
        latestKnown: { token: s0.token, raw: s0.raw },
        nextData: added.nextData,
        storage: localStore,
      });
      expect(s1.ok).toBe(true);
      if (!s1.ok) return;

      // 1st signature: paste `zgg keygen` JSON for alice
      const aliceKeyJson = JSON.stringify(
        { memberId: 'alice', secretKey: alice.secretKeyHex, pubkey: alice.pubkey },
        null,
        2
      );
      const inspectedAlice = inspectOwnKey({
        rawInput: aliceKeyJson,
        currentRules: grant.rules,
      });
      expect(inspectedAlice.ok).toBe(true);
      if (inspectedAlice.ok) {
        expect(inspectedAlice.mode).toBe('json');
        expect(inspectedAlice.member.id).toBe('alice');
        expect(inspectedAlice.derivedPubkey).toBe(alice.pubkey);
      }

      // Endorse the new grant's rules with alice (JSON) and bob (raw 64-hex) so voting opens (K1).
      const v0 = verifyJournal(added.nextData.journal, added.nextData.decisions);
      expect(v0.ok).toBe(true);
      expect(v0.state?.status).toBe('rules-pending');

      const endorse1 = applyOwnKeyRulesEndorsement({
        rawInput: aliceKeyJson,
        journalOk: v0.ok,
        allowed: v0.state?.allowed,
        currentRules: grant.rules,
        currentRulesHash: grant.rulesHash,
        data: added.nextData,
        at: '2026-12-20T14:10:01.000Z',
      });
      expect(endorse1.ok).toBe(true);
      if (!endorse1.ok) return;
      expect(endorse1.verify.state?.status).toBe('rules-pending');

      const sEndorse1 = commitSnapshotMutation({
        rendered: { token: s1.token, raw: s1.raw },
        latestKnown: { token: s1.token, raw: s1.raw },
        nextData: endorse1.nextData,
        storage: localStore,
      });
      expect(sEndorse1.ok).toBe(true);
      if (!sEndorse1.ok) return;

      const endorse2 = applyOwnKeyRulesEndorsement({
        rawInput: bob.secretKeyHex,
        selectedMemberId: 'bob',
        journalOk: endorse1.verify.ok,
        allowed: endorse1.verify.state?.allowed,
        currentRules: grant.rules,
        currentRulesHash: grant.rulesHash,
        data: endorse1.nextData,
        at: '2026-12-20T14:10:02.000Z',
      });
      expect(endorse2.ok).toBe(true);
      if (!endorse2.ok) return;
      expect(endorse2.verify.state?.status).toBe('voting');

      const sEndorse2 = commitSnapshotMutation({
        rendered: { token: sEndorse1.token, raw: sEndorse1.raw },
        latestKnown: { token: sEndorse1.token, raw: sEndorse1.raw },
        nextData: endorse2.nextData,
        storage: localStore,
      });
      expect(sEndorse2.ok).toBe(true);
      if (!sEndorse2.ok) return;

      const v1 = verifyJournal(endorse2.nextData.journal, endorse2.nextData.decisions);
      expect(v1.ok).toBe(true);
      const sign1 = applyOwnKeyApproval({
        rawInput: aliceKeyJson,
        journalOk: v1.ok,
        allowed: v1.state?.allowed,
        currentRules: grant.rules,
        currentRulesHash: grant.rulesHash,
        decision: added.decision,
        data: endorse2.nextData,
        at: '2026-12-20T14:10:05.000Z',
      });
      expect(sign1.ok).toBe(true);
      if (!sign1.ok) return;
      expect(verifyApproval(sign1.approval, grant.rules)).toBe(true);

      const s2 = commitSnapshotMutation({
        rendered: { token: sEndorse2.token, raw: sEndorse2.raw },
        latestKnown: { token: sEndorse2.token, raw: sEndorse2.raw },
        nextData: sign1.nextData,
        storage: localStore,
      });
      expect(s2.ok).toBe(true);
      if (!s2.ok) return;

      // 2nd signature: raw 64-hex secret key + member selector for bob
      const v2 = verifyJournal(sign1.nextData.journal, sign1.nextData.decisions);
      expect(v2.ok).toBe(true);
      const sign2 = applyOwnKeyApproval({
        rawInput: bob.secretKeyHex,
        selectedMemberId: 'bob',
        journalOk: v2.ok,
        allowed: v2.state?.allowed,
        currentRules: grant.rules,
        currentRulesHash: grant.rulesHash,
        decision: added.decision,
        data: sign1.nextData,
        at: '2026-12-20T14:10:10.000Z',
      });
      expect(sign2.ok).toBe(true);
      if (!sign2.ok) return;
      expect(sign2.verify.state?.status).toBe('approved');
      expect(sign2.verify.state?.verdict.status).toBe('approved');

      const s3 = commitSnapshotMutation({
        rendered: { token: s2.token, raw: s2.raw },
        latestKnown: { token: s2.token, raw: s2.raw },
        nextData: sign2.nextData,
        storage: localStore,
      });
      expect(s3.ok).toBe(true);
      if (!s3.ok) return;

      // Verify bundle passes core verifyBundle with code 0
      const bundle = exportBundle(sign2.nextData.journal, sign2.nextData.decisions);
      const verified = verifyBundle(JSON.stringify(bundle), { expectRules: grant.rulesHash });
      expect(verified.code).toBe(0);
      expect(verified.pinned).toBe(true);

      // Assert secrets are NEVER written to localStorage or sessionStorage!
      expect(sessionStore.length).toBe(0);
      expect(localStore.length).toBe(1);
      const rawStored = localStore.getItem(STORAGE_KEY) ?? '';
      expect(rawStored.length).toBeGreaterThan(0);
      expect(rawStored.toLowerCase()).not.toContain(alice.secretKeyHex.toLowerCase());
      expect(rawStored.toLowerCase()).not.toContain(bob.secretKeyHex.toLowerCase());
      expect(rawStored).not.toContain('secretKey');

      // Reload from localStorage succeeds cleanly
      const reloaded = readStorageSnapshot(localStore);
      expect(reloaded.load.ok).toBe(true);
    });

    it('refuses own-key pubkey mismatch, wrong JSON pubkey, unknown member, duplicate approval, and never echoes secret in errors', () => {
      const alice = makeKeypair(71);
      const bob = makeKeypair(72);
      const outsider = makeKeypair(73);

      const grant = createNewGrantData(
        {
          grantId: 'mismatch-test',
          milestoneId: 'm1',
          members: [
            { id: 'alice', name: 'Alice', pubkey: alice.pubkey },
            { id: 'bob', name: 'Bob', pubkey: bob.pubkey },
          ],
          threshold: 2,
          recusals: [],
        },
        '2026-12-20T14:20:00.000Z'
      );
      expect(grant.ok).toBe(true);
      if (!grant.ok) return;

      const added = applyAddFirstDecision({
        journalOk: true,
        rules: grant.rules,
        currentRulesHash: grant.rulesHash,
        milestoneId: 'm1',
        recipient: DEMO_DECISION.recipient,
        amountTaz: '0.01',
        memo: 'Mismatch check',
        data: grant.data,
      });
      expect(added.ok).toBe(true);
      if (!added.ok) return;

      // 1. Raw 64-hex key of Bob selected under Alice -> pubkey mismatch refused
      const wrongMemberHex = applyOwnKeyApproval({
        rawInput: bob.secretKeyHex,
        selectedMemberId: 'alice',
        journalOk: true,
        allowed: ['approve'],
        currentRules: grant.rules,
        currentRulesHash: grant.rulesHash,
        decision: added.decision,
        data: added.nextData,
        at: '2026-12-20T14:20:01.000Z',
      });
      expect(wrongMemberHex.ok).toBe(false);
      if (!wrongMemberHex.ok) {
        expect(wrongMemberHex.code).toBe('pubkey-mismatch');
        expect(wrongMemberHex.reason).not.toContain(bob.secretKeyHex);
      }

      // 2. Key JSON claiming memberId 'alice' but using outsider's keypair -> pubkey mismatch refused
      const wrongJsonMember = applyOwnKeyApproval({
        rawInput: JSON.stringify({
          memberId: 'alice',
          secretKey: outsider.secretKeyHex,
          pubkey: outsider.pubkey,
        }),
        journalOk: true,
        allowed: ['approve'],
        currentRules: grant.rules,
        currentRulesHash: grant.rulesHash,
        decision: added.decision,
        data: added.nextData,
        at: '2026-12-20T14:20:02.000Z',
      });
      expect(wrongJsonMember.ok).toBe(false);
      if (!wrongJsonMember.ok) {
        expect(wrongJsonMember.code).toBe('pubkey-mismatch');
        expect(wrongJsonMember.reason).not.toContain(outsider.secretKeyHex);
      }

      // 3. Key JSON whose pubkey field doesn't match its own secretKey -> invalid-key refused
      const inconsistentJson = parseOwnKeyInput({
        rawInput: JSON.stringify({
          memberId: 'alice',
          secretKey: bob.secretKeyHex,
          pubkey: alice.pubkey,
        }),
      });
      expect(inconsistentJson.ok).toBe(false);
      if (!inconsistentJson.ok) {
        expect(inconsistentJson.code).toBe('invalid-key');
        expect(inconsistentJson.reason).not.toContain(bob.secretKeyHex);
      }

      // 4. Unknown memberId in key JSON -> unknown-member refused
      const unknownMember = verifyOwnKeyMatchesMember({
        memberId: 'outsider',
        derivedPubkey: outsider.pubkey,
        currentRules: grant.rules,
      });
      expect(unknownMember.ok).toBe(false);
      if (!unknownMember.ok) expect(unknownMember.code).toBe('unknown-member');

      // 5. Malformed JSON containing a secret substring never echoes it
      const secretMarker = 'deadbeef'.repeat(8);
      const malformed = parseOwnKeyInput({ rawInput: `{"secretKey":"${secretMarker}` });
      expect(malformed.ok).toBe(false);
      if (!malformed.ok) {
        expect(malformed.reason).not.toContain(secretMarker);
      }

      // 6. Duplicate own-key approval in same rules period is refused.
      // R7-9: endorse the rules first (threshold 2 of 2) so the duplicate check
      // relies solely on core verdict.perVote, never on a synthetic fallback.
      const endAlice = applyOwnKeyRulesEndorsement({
        rawInput: alice.secretKeyHex,
        selectedMemberId: 'alice',
        mode: 'hex',
        journalOk: true,
        allowed: ['endorse-rules'],
        currentRules: grant.rules,
        currentRulesHash: grant.rulesHash,
        data: added.nextData,
        at: '2026-12-20T14:20:02.500Z',
      });
      expect(endAlice.ok).toBe(true);
      if (!endAlice.ok) return;
      const endBob = applyOwnKeyRulesEndorsement({
        rawInput: bob.secretKeyHex,
        selectedMemberId: 'bob',
        mode: 'hex',
        journalOk: true,
        allowed: endAlice.verify.state?.allowed,
        currentRules: grant.rules,
        currentRulesHash: grant.rulesHash,
        data: endAlice.nextData,
        at: '2026-12-20T14:20:02.600Z',
      });
      expect(endBob.ok).toBe(true);
      if (!endBob.ok) return;
      const vEndorsed = verifyJournal(endBob.nextData.journal, endBob.nextData.decisions);
      expect(vEndorsed.state?.status).toBe('voting');

      const firstAlice = applyOwnKeyApproval({
        rawInput: alice.secretKeyHex,
        selectedMemberId: 'alice',
        journalOk: true,
        allowed: vEndorsed.state?.allowed,
        currentRules: grant.rules,
        currentRulesHash: grant.rulesHash,
        decision: added.decision,
        data: endBob.nextData,
        at: '2026-12-20T14:20:03.000Z',
      });
      expect(firstAlice.ok).toBe(true);
      if (!firstAlice.ok) return;

      const dupAlice = applyOwnKeyApproval({
        rawInput: alice.secretKeyHex,
        selectedMemberId: 'alice',
        journalOk: true,
        allowed: firstAlice.verify.state?.allowed,
        currentRules: grant.rules,
        currentRulesHash: grant.rulesHash,
        decision: added.decision,
        data: firstAlice.nextData,
        at: '2026-12-20T14:20:04.000Z',
      });
      expect(dupAlice.ok).toBe(false);
      if (!dupAlice.ok) expect(dupAlice.code).toBe('duplicate');
    });
  });

  describe('Explicit demo-mode detection', () => {
    it('detects DEMO fixture pubkeys accurately and disables demo mode for real or mixed committees', () => {
      // Initial DEMO_RULES -> demo mode ON
      expect(isDemoModeRules(DEMO_RULES)).toBe(true);
      expect(hasAnyDemoPubkey(DEMO_RULES)).toBe(true);

      // DEMO_RULES with changed recusals -> still demo mode ON
      const demoAfterRecusal: Rules = {
        ...DEMO_RULES,
        recusals: [...DEMO_RULES.recusals, { milestoneId: 'm1', memberId: 'boris' }],
      };
      expect(isDemoModeRules(demoAfterRecusal)).toBe(true);

      // Real committee -> demo mode OFF
      const k1 = makeKeypair(81);
      const k2 = makeKeypair(82);
      const k3 = makeKeypair(83);
      const realRules: Rules = {
        version: 1,
        grantId: 'real-grant',
        members: [
          { id: 'alice', name: 'Alice', pubkey: k1.pubkey },
          { id: 'bob', name: 'Bob', pubkey: k2.pubkey },
          { id: 'carol', name: 'Carol', pubkey: k3.pubkey },
        ],
        threshold: 2,
        recusals: [],
      };
      expect(isDemoModeRules(realRules)).toBe(false);
      expect(hasAnyDemoPubkey(realRules)).toBe(false);

      // DEMO member IDs with rotated real pubkeys -> demo mode OFF
      const rotatedDemoIds: Rules = {
        ...DEMO_RULES,
        members: [
          { id: 'aliya', name: 'Aliya', pubkey: k1.pubkey },
          { id: 'boris', name: 'Boris', pubkey: k2.pubkey },
          { id: 'dana', name: 'Dana', pubkey: k3.pubkey },
        ],
      };
      expect(isDemoModeRules(rotatedDemoIds)).toBe(false);
      expect(hasAnyDemoPubkey(rotatedDemoIds)).toBe(false);

      // Mixed committee (1 DEMO key + 2 real keys) -> demo mode OFF, mixed warning ON
      const mixedRules: Rules = {
        version: 1,
        grantId: 'mixed-grant',
        members: [
          { id: 'aliya', name: 'Aliya', pubkey: DEMO_KEYS.aliya!.pubkey },
          { id: 'bob', name: 'Bob', pubkey: k2.pubkey },
          { id: 'carol', name: 'Carol', pubkey: k3.pubkey },
        ],
        threshold: 2,
        recusals: [],
      };
      expect(isDemoModeRules(mixedRules)).toBe(false);
      expect(hasAnyDemoPubkey(mixedRules)).toBe(true);

      // Null/empty -> demo mode OFF
      expect(isDemoModeRules(null)).toBe(false);
      expect(isDemoModeRules(undefined)).toBe(false);
      expect(isDemoModeRules({ ...realRules, members: [] })).toBe(false);
    });

    it('keeps demo-mode boot and open-request guard consistent with README demo flow', () => {
      const initial = createInitialDemoData();
      const v0 = verifyJournal(initial.journal, initial.decisions);
      expect(v0.ok).toBe(true);
      expect(v0.state?.status).toBe('voting');
      expect(canStartNewGrant(v0.state?.status).ok).toBe(true);

      // Simulate reaching quorum and opening a request -> canStartNewGrant must refuse
      const dHash = decisionHash(DEMO_DECISION);
      const aBoris = applyOwnKeyApproval({
        rawInput: DEMO_KEYS.boris!.secretKey,
        selectedMemberId: 'boris',
        journalOk: true,
        allowed: ['approve'],
        currentRules: DEMO_RULES,
        currentRulesHash: rulesHash(DEMO_RULES),
        decision: DEMO_DECISION,
        data: initial,
        at: '2026-12-20T14:30:01.000Z',
      });
      expect(aBoris.ok).toBe(true);
      if (!aBoris.ok) return;

      const aDana = applyOwnKeyApproval({
        rawInput: DEMO_KEYS.dana!.secretKey,
        selectedMemberId: 'dana',
        journalOk: true,
        allowed: ['approve'],
        currentRules: DEMO_RULES,
        currentRulesHash: rulesHash(DEMO_RULES),
        decision: DEMO_DECISION,
        data: aBoris.nextData,
        at: '2026-12-20T14:30:02.000Z',
      });
      expect(aDana.ok).toBe(true);
      if (!aDana.ok) return;

      const uri = buildRequest(DEMO_DECISION);
      const jOpen = appendEntry(
        aDana.nextData.journal,
        'request-opened',
        { decisionHash: dHash, uri },
        '2026-12-20T14:30:03.000Z'
      );
      const openData: StoredData = {
        journal: jOpen,
        decisions: aDana.nextData.decisions,
        head: computeJournalHead(jOpen),
      };
      const vOpen = verifyJournal(openData.journal, openData.decisions);
      expect(vOpen.ok).toBe(true);
      expect(vOpen.state?.status).toBe('request-open');
      expect(canStartNewGrant(vOpen.state?.status).ok).toBe(false);
    });
  });
});
