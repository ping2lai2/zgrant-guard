import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  bytesToHexLower,
  decisionHash,
  hexToBytes,
  rulesHash,
  signDecision,
  signRules,
  verifyApproval,
  verifyRulesSignature,
} from '../src/index.ts';
import type { Approval, Decision, Rules, RulesSignature } from '../src/index.ts';

const fx = (name: string) => JSON.parse(readFileSync(new URL(`../../../fixtures/demo/${name}`, import.meta.url), 'utf8'));
const rules: Rules = fx('rules.json');
const decision: Decision = fx('decision.json');
type KeyFile = { memberId: string; secretKey: string; pubkey: string };
const keys: Record<'aliya' | 'boris' | 'dana', KeyFile> = {
  aliya: fx('aliya.DEMO.key.json'),
  boris: fx('boris.DEMO.key.json'),
  dana: fx('dana.DEMO.key.json'),
};
const sk = (id: 'aliya' | 'boris' | 'dana'): Uint8Array => hexToBytes(keys[id].secretKey);
const hash = decisionHash(decision);

describe('signDecision', () => {
  it('signs the 32 raw hash bytes with the registered DEMO key', () => {
    for (const id of ['aliya', 'boris', 'dana'] as const) {
      const approval = signDecision(hash, id, sk(id));
      expect(approval).toEqual({
        memberId: id,
        decisionHash: hash,
        sig: bytesToHexLower(ed25519.sign(hexToBytes(hash), sk(id))),
      });
      expect(approval.sig).toMatch(/^[0-9a-f]{128}$/);
      expect(keys[id].pubkey).toBe(bytesToHexLower(ed25519.getPublicKey(sk(id))));
      expect(verifyApproval(approval, rules)).toBe(true);
    }
  });

  it('rejects a decision hash that is not 64 lowercase hex characters', () => {
    const badHashes: unknown[] = [
      '',
      'zz'.repeat(32),
      hash.slice(0, 63),
      hash.slice(0, 62),
      hash + '00',
      hash.toUpperCase(),
      null,
      undefined,
      123,
      '0x' + hash.slice(2),
    ];
    for (const bad of badHashes) {
      expect(() => signDecision(bad as string, 'boris', sk('boris')), String(bad)).toThrow(TypeError);
    }
    expect(() => signDecision('0'.repeat(64), 'boris', sk('boris'))).not.toThrow();
  });
});

describe('verifyApproval', () => {
  it('verifies signatures over raw hash bytes but rejects a UTF-8 hex-string signature', () => {
    const good = signDecision(hash, 'boris', sk('boris'));
    expect(verifyApproval(good, rules)).toBe(true);

    const wrongSig = bytesToHexLower(ed25519.sign(new TextEncoder().encode(hash), sk('boris')));
    expect(wrongSig).not.toBe(good.sig);
    const overHexText: Approval = { memberId: 'boris', decisionHash: hash, sig: wrongSig };
    expect(verifyApproval(overHexText, rules)).toBe(false);
  });

  it('rejects a signature by a key not registered, or by the right key under another memberId', () => {
    const outsiderSk = new Uint8Array(32).fill(7);
    expect(verifyApproval(signDecision(hash, 'boris', outsiderSk), rules)).toBe(false);
    expect(verifyApproval(signDecision(hash, 'boris', sk('dana')), rules)).toBe(false);
    expect(verifyApproval(signDecision(hash, 'eve', sk('dana')), rules)).toBe(false);
    expect(verifyApproval(signDecision(hash, 'dana', sk('dana')), rules)).toBe(true);
  });

  it('rejects rules with small-order or non-canonical member pubkeys', () => {
    const good = signDecision(hash, 'boris', sk('boris'));
    for (const pubkey of ['01' + '00'.repeat(31), 'ec' + 'ff'.repeat(30) + '7f', 'ed' + 'ff'.repeat(30) + '7f']) {
      const badRules = {
        ...rules,
        members: rules.members.map((m) => (m.id === 'boris' ? { ...m, pubkey } : m)),
      } as Rules;
      expect(verifyApproval(good, badRules), pubkey).toBe(false);
    }
  });

  it('rejects a tampered signature or wrong decision hash', () => {
    const good = signDecision(hash, 'boris', sk('boris'));
    const tamperedSig: Approval = { ...good, sig: (good.sig[0] === '0' ? '1' : '0') + good.sig.slice(1) };
    const otherHash = decisionHash({ ...decision, memo: 'changed' });
    const otherDecision: Approval = { ...good, decisionHash: otherHash };
    expect(verifyApproval(tamperedSig, rules)).toBe(false);
    expect(verifyApproval(otherDecision, rules)).toBe(false);
  });

  it('returns false without throwing on garbage approval or rules input', () => {
    const good = signDecision(hash, 'boris', sk('boris'));
    const garbageApprovals: unknown[] = [
      null,
      undefined,
      42,
      'approval',
      [],
      {},
      { memberId: 1, decisionHash: hash, sig: good.sig },
      { memberId: 'boris', decisionHash: 1, sig: good.sig },
      { memberId: 'boris', decisionHash: hash, sig: 1 },
      { memberId: 'boris', decisionHash: hash.slice(0, 62), sig: good.sig },
      { memberId: 'boris', decisionHash: hash.toUpperCase(), sig: good.sig },
      { memberId: 'boris', decisionHash: hash, sig: 'zz' },
      { memberId: 'boris', decisionHash: hash, sig: '00'.repeat(63) },
      { memberId: 'boris', decisionHash: hash, sig: '00'.repeat(64) },
    ];
    for (const input of garbageApprovals) {
      expect(() => verifyApproval(input as Approval, rules)).not.toThrow();
      expect(verifyApproval(input as Approval, rules), JSON.stringify(input)).toBe(false);
    }
    const garbageRules: unknown[] = [null, undefined, 42, 'rules', [], {}, { members: null }, { members: [null, 1] }];
    for (const input of garbageRules) {
      expect(() => verifyApproval(good, input as Rules)).not.toThrow();
      expect(verifyApproval(good, input as Rules)).toBe(false);
    }
    // A rules object whose matching member has a malformed key still returns false.
    const badKeyRules = {
      ...rules,
      members: rules.members.map((m) => (m.id === 'boris' ? { ...m, pubkey: 'not-hex' } : m)),
    } as Rules;
    expect(verifyApproval(good, badKeyRules)).toBe(false);
    expect(rulesHash(rules)).toBe(decision.rulesHash);
  });
});

describe('signRules and verifyRulesSignature (contract v2 K1)', () => {
  const rh = rulesHash(rules);
  const domainMessage = (hash: string): Uint8Array => {
    const prefix = new TextEncoder().encode('zgg:rules:v1:');
    const message = new Uint8Array(prefix.length + 32);
    message.set(prefix, 0);
    message.set(hexToBytes(hash), prefix.length);
    return message;
  };

  it('signs UTF-8("zgg:rules:v1:") || 32 raw rulesHash bytes and verifies with the registered key', () => {
    for (const id of ['aliya', 'boris', 'dana'] as const) {
      const signature = signRules(rh, id, sk(id));
      expect(signature).toEqual({
        memberId: id,
        rulesHash: rh,
        sig: bytesToHexLower(ed25519.sign(domainMessage(rh), sk(id))),
      });
      expect(signature.sig).toMatch(/^[0-9a-f]{128}$/);
      expect(verifyRulesSignature(signature, rules)).toBe(true);
    }
  });

  it('rejects a rulesHash that is not 64 lowercase hex characters', () => {
    const badHashes: unknown[] = [
      '',
      'zz'.repeat(32),
      rh.slice(0, 63),
      rh.slice(0, 62),
      rh + '00',
      rh.toUpperCase(),
      null,
      undefined,
      123,
      '0x' + rh.slice(2),
    ];
    for (const bad of badHashes) {
      expect(() => signRules(bad as string, 'boris', sk('boris')), String(bad)).toThrow(TypeError);
    }
  });

  it('rejects a foreign rulesHash, another member id and an unregistered key', () => {
    const otherRules: Rules = { ...rules, grantId: 'other-grant' };
    const otherRh = rulesHash(otherRules);
    expect(otherRh).not.toBe(rh);

    // Signed for other rules: does not verify against `rules`.
    expect(verifyRulesSignature(signRules(otherRh, 'boris', sk('boris')), rules)).toBe(false);
    // Signed for these rules: does not verify against other rules.
    expect(verifyRulesSignature(signRules(rh, 'boris', sk('boris')), otherRules)).toBe(false);
    // Tampered rulesHash field.
    expect(verifyRulesSignature({ ...signRules(rh, 'boris', sk('boris')), rulesHash: otherRh }, rules)).toBe(false);
    // Right key under another memberId, unknown member, wrong key.
    expect(verifyRulesSignature(signRules(rh, 'boris', sk('dana')), rules)).toBe(false);
    expect(verifyRulesSignature(signRules(rh, 'eve', sk('dana')), rules)).toBe(false);
    expect(verifyRulesSignature(signRules(rh, 'boris', new Uint8Array(32).fill(7)), rules)).toBe(false);
    expect(verifyRulesSignature(signRules(rh, 'dana', sk('dana')), rules)).toBe(true);
  });

  it('domain separation: an approval sig over the same 32 bytes is not a rules-signature and vice versa', () => {
    // The decision-hash bytes of a decision crafted from the rules hash, signed without the domain
    // prefix (approval style), must NOT verify as a rules-signature.
    const approvalStyleSig = bytesToHexLower(ed25519.sign(hexToBytes(rh), sk('boris')));
    expect(approvalStyleSig).not.toBe(signRules(rh, 'boris', sk('boris')).sig);
    const forgedSignature: RulesSignature = { memberId: 'boris', rulesHash: rh, sig: approvalStyleSig };
    expect(verifyRulesSignature(forgedSignature, rules)).toBe(false);

    // A rules-signature (domain-prefixed message) must NOT verify as an approval over the same
    // 32 bytes.
    const rulesStyleSig = signRules(rh, 'boris', sk('boris')).sig;
    const forgedApproval: Approval = { memberId: 'boris', decisionHash: rh, sig: rulesStyleSig };
    expect(verifyApproval(forgedApproval, rules)).toBe(false);
  });

  it('returns false without throwing on garbage signature or rules input', () => {
    const good = signRules(rh, 'boris', sk('boris'));
    const garbageSignatures: unknown[] = [
      null,
      undefined,
      42,
      'signature',
      [],
      {},
      { memberId: 1, rulesHash: rh, sig: good.sig },
      { memberId: 'boris', rulesHash: 1, sig: good.sig },
      { memberId: 'boris', rulesHash: rh, sig: 1 },
      { memberId: 'boris', rulesHash: rh.slice(0, 62), sig: good.sig },
      { memberId: 'boris', rulesHash: rh.toUpperCase(), sig: good.sig },
      { memberId: 'boris', rulesHash: rh, sig: 'zz' },
      { memberId: 'boris', rulesHash: rh, sig: '00'.repeat(63) },
      { memberId: 'boris', rulesHash: rh, sig: '00'.repeat(64) },
    ];
    for (const input of garbageSignatures) {
      expect(() => verifyRulesSignature(input as RulesSignature, rules)).not.toThrow();
      expect(verifyRulesSignature(input as RulesSignature, rules), JSON.stringify(input)).toBe(false);
    }
    const garbageRules: unknown[] = [null, undefined, 42, 'rules', [], {}, { members: null }, { members: [null, 1] }];
    for (const input of garbageRules) {
      expect(() => verifyRulesSignature(good, input as Rules)).not.toThrow();
      expect(verifyRulesSignature(good, input as Rules)).toBe(false);
    }
  });
});
