import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  canonicalJson,
  decisionHash,
  formatPaymentMemo,
  isOrchardTestnetUA,
  MAX_MEMO_BYTES,
  parseStrictJson,
  rulesHash,
  sha256Hex,
  validateDecision,
  validateRules,
} from '../src/index.ts';
import type { Decision, Rules } from '../src/index.ts';

const fx = (name: string) => JSON.parse(readFileSync(new URL(`../../../fixtures/demo/${name}`, import.meta.url), 'utf8'));
const rules: Rules = fx('rules.json');
const decision: Decision = fx('decision.json');
const SAPLING_TEST = 'ztestsapling10yy2ex5dcqkclhc7z7yrnjq2z6feyjad56ptwlfgmy77dmaqqrl9gyhprdx59qgmsnyfska2kez';

describe('canon', () => {
  it('JCS sorts keys and hashes deterministically', () => {
    expect(canonicalJson({ b: 1, a: 'é' })).toBe('{"a":"é","b":1}');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(decisionHash({ ...decision })).toBe(decisionHash(JSON.parse(JSON.stringify(decision))));
  });
  it('rejects values JCS cannot hash unambiguously', () => {
    expect(() => canonicalJson({ a: 1.5 })).toThrow();
    expect(() => canonicalJson({ a: 2 ** 60 })).toThrow();
    expect(() => canonicalJson({ a: 1n })).toThrow();
    expect(() => canonicalJson({ a: undefined })).toThrow();
    expect(() => canonicalJson({ a: '\uD800' })).toThrow();
  });
  it('rulesHash changes when a recusal is added', () => {
    expect(rulesHash({ ...rules, recusals: [] })).not.toBe(rulesHash(rules));
  });
  it('parseStrictJson matches JSON.parse and rejects duplicate keys', () => {
    const text = JSON.stringify({ a: [1, { b: 'x\\"y' }], c: null, d: true, e: -1500 });
    expect(parseStrictJson(text)).toEqual(JSON.parse(text));
    expect(() => parseStrictJson('{"a":1,"a":2}')).toThrow(/duplicate/);
    expect(() => parseStrictJson('{"a":{"b":1,"b":1}}')).toThrow(/duplicate/);
    expect(() => parseStrictJson('{"a":1} x')).toThrow();
    // fractions/exponents/unsafe integers would be rounded by Number(): reject at token level
    for (const bad of ['{"t":2.00000000000000001}', '{"s":1e-400}', '{"s":0.0}', '{"s":1E2}', '{"s":9007199254740993}', '{"s":-0}']) {
      expect(() => parseStrictJson(bad), bad).toThrow();
    }
    expect(parseStrictJson('{"s":-7,"t":9007199254740991}')).toEqual({ s: -7, t: 9007199254740991 });
    const proto = parseStrictJson('{"__proto__":{"x":1}}') as Record<string, unknown>;
    expect(Object.keys(proto)).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

describe('validate', () => {
  it('accepts the demo fixtures', () => {
    expect(validateRules(rules)).toEqual({ ok: true, value: rules });
    expect(validateDecision(decision, rules).ok).toBe(true);
    expect(decision.rulesHash).toBe(rulesHash(rules));
  });
  it('rejects duplicate member ids and duplicate public keys', () => {
    const dupId = { ...rules, members: [rules.members[0], { ...rules.members[1], id: rules.members[0].id }, rules.members[2]] };
    const dupKey = { ...rules, members: [rules.members[0], { ...rules.members[1], pubkey: rules.members[0].pubkey }, rules.members[2]] };
    expect(validateRules(dupId).ok).toBe(false);
    expect(validateRules(dupKey).ok).toBe(false);
  });
  it('rejects bad threshold, unknown recusal member, invalid key, extra fields', () => {
    expect(validateRules({ ...rules, threshold: 4 }).ok).toBe(false);
    expect(validateRules({ ...rules, threshold: 0 }).ok).toBe(false);
    expect(validateRules({ ...rules, recusals: [{ milestoneId: 'm1', memberId: 'zed' }] }).ok).toBe(false);
    expect(validateRules({ ...rules, members: [{ ...rules.members[0], pubkey: 'ab'.repeat(31) }, ...rules.members.slice(1)] }).ok).toBe(false);
    expect(validateRules({ ...rules, extra: 1 }).ok).toBe(false);
  });
  it('rejects small-order and non-canonical ed25519 public keys', () => {
    const smallOrderKeys = [
      '01' + '00'.repeat(31), // identity point
      'ec' + 'ff'.repeat(30) + '7f', // order-2 point
      '00'.repeat(31) + '80', // order-4 point
    ];
    for (const pubkey of smallOrderKeys) {
      const res = validateRules({
        ...rules,
        members: [{ ...rules.members[0], pubkey }, ...rules.members.slice(1)],
      });
      expect(res.ok, pubkey).toBe(false);
      if (!res.ok) expect(res.errors.join('\n')).toContain('invalid ed25519 public key');
    }
    // y = p is non-canonical (ZIP215 would reduce it to the identity point).
    const nonCanonical = 'ed' + 'ff'.repeat(30) + '7f';
    const nonCanonicalRes = validateRules({
      ...rules,
      members: [{ ...rules.members[0], pubkey: nonCanonical }, ...rules.members.slice(1)],
    });
    expect(nonCanonicalRes.ok).toBe(false);
    if (!nonCanonicalRes.ok) {
      expect(nonCanonicalRes.errors.join('\n')).toContain('invalid ed25519 public key');
    }
    // Normal demo keys remain valid.
    expect(validateRules(rules)).toEqual({ ok: true, value: rules });
  });
  it('requires a testnet unified address with an Orchard receiver', () => {
    expect(isOrchardTestnetUA(decision.recipient)).toBe(true);
    expect(validateDecision({ ...decision, recipient: SAPLING_TEST }).ok).toBe(false);
    expect(validateDecision({ ...decision, recipient: decision.recipient.slice(0, -1) + 'q' }).ok).toBe(false);
  });
  it('requires canonical positive zatoshi amounts', () => {
    for (const bad of ['0', '01', '-1', '1.5', '', '2100000000000001', 1000000]) {
      expect(validateDecision({ ...decision, amountZat: bad }).ok, String(bad)).toBe(false);
    }
    expect(validateDecision({ ...decision, amountZat: '2100000000000000' }).ok).toBe(true);
    expect(validateDecision({ ...decision, amountZat: '1' }).ok).toBe(true);
  });
  it('limits the final memo (with ZGG2 64-hex header) to 511 UTF-8 bytes, multibyte-aware (K2)', () => {
    const header = formatPaymentMemo(decision.grantId, decision.milestoneId, '0'.repeat(64), '');
    expect(header.startsWith('ZGG2;')).toBe(true);
    const room = MAX_MEMO_BYTES - new TextEncoder().encode(header).length;
    expect(validateDecision({ ...decision, memo: 'a'.repeat(room) }).ok).toBe(true);
    expect(validateDecision({ ...decision, memo: 'a'.repeat(room + 1) }).ok).toBe(false);
    // 'ж' is 2 bytes in UTF-8
    expect(validateDecision({ ...decision, memo: 'ж'.repeat(Math.floor(room / 2)) }).ok).toBe(true);
    expect(validateDecision({ ...decision, memo: 'a' + 'ж'.repeat(Math.floor(room / 2)) }).ok).toBe(room % 2 === 1);
  });
  it('checks network, grant binding and schema', () => {
    expect(validateDecision({ ...decision, network: 'main' }).ok).toBe(false);
    expect(validateDecision({ ...decision, grantId: 'other' }, rules).ok).toBe(false);
    expect(validateDecision({ ...decision, milestoneId: 'M;1' }).ok).toBe(false);
    expect(validateDecision({ ...decision, extra: 'x' }).ok).toBe(false);
  });
});
