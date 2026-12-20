// Schema and limit checks shared by quorum (T1), payment (T2), journal/bundle (T3) and web (T4).
import { ed25519 } from '@noble/curves/ed25519.js';
import { classifyAddress, getUnifiedReceivers } from '@zgg/zip321';
import { bytesToHexLower, hexToBytes, isHex } from './canon.ts';
import type { Decision, Hex, Rules, ValidationResult } from './types.ts';

export const ID_RE = /^[a-z0-9-]{1,32}$/;
/** Final payment memo limit in UTF-8 bytes. ZIP-321 allows 512; Zingo caps at 511 JS units (D-09). */
export const MAX_MEMO_BYTES = 511;
export const MAX_MEMBERS = 16;
export const MAX_ZAT = 21_000_000n * 100_000_000n;
/** Contract v2 (K2): full-hash memo header. ZGG1 memos are treated as malformed. */
export const MEMO_PREFIX = 'ZGG2';
// Contract v2 (K2): the fingerprint is the full 64-hex decisionHash, so the pre-hash byte
// budget is computed with a 64-hex placeholder.
const FINGERPRINT_PLACEHOLDER: Hex = '0'.repeat(64);
const AMOUNT_RE = /^[1-9][0-9]{0,15}$/;

const utf8Length = (s: string): number => new TextEncoder().encode(s).length;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function exactKeys(obj: Record<string, unknown>, keys: string[], where: string, errors: string[]): void {
  const actual = Object.keys(obj);
  for (const k of keys) if (!(k in obj)) errors.push(`${where}: missing "${k}"`);
  for (const k of actual) if (!keys.includes(k)) errors.push(`${where}: unexpected "${k.slice(0, 32)}"`);
}

/** Contract v2 (K2): the full 64-hex decisionHash (was the first 32 hex chars in contract v1). */
export function fingerprintOf(decisionHash: Hex): Hex {
  return decisionHash.slice(0, 64);
}

/** The exact text that goes into the ZIP-321 memo (D-09). */
export function formatPaymentMemo(grantId: string, milestoneId: string, fingerprint: Hex, text: string): string {
  return `${MEMO_PREFIX};g=${grantId};m=${milestoneId};d=${fingerprint}\n${text}`;
}

export function isValidPublicKey(hex: unknown): hex is Hex {
  if (!isHex(hex, 32)) return false;
  try {
    // Strict (non-ZIP215) decoding: rejects non-canonical encodings; then
    // re-encode to be explicit and reject small-order points (identity, order 2/4/8).
    const point = ed25519.Point.fromHex(hex, false);
    if (point.isSmallOrder()) return false;
    return bytesToHexLower(point.toBytes()) === hex;
  } catch {
    return false;
  }
}

/** Testnet unified address with an Orchard receiver (D-14). */
export function isOrchardTestnetUA(addr: unknown): addr is string {
  if (typeof addr !== 'string') return false;
  const c = classifyAddress(addr);
  if (c.kind !== 'unified' || c.network !== 'test') return false;
  const receivers = getUnifiedReceivers(addr);
  return Array.isArray(receivers) && receivers.includes('orchard');
}

export function validateRules(value: unknown): ValidationResult<Rules> {
  const errors: string[] = [];
  if (!isPlainObject(value)) return { ok: false, errors: ['rules: not an object'] };
  exactKeys(value, ['version', 'grantId', 'members', 'threshold', 'recusals'], 'rules', errors);
  if (value.version !== 1) errors.push('rules: version must be 1');
  if (typeof value.grantId !== 'string' || !ID_RE.test(value.grantId)) errors.push('rules: invalid grantId');

  const ids = new Set<string>();
  const keys = new Set<string>();
  if (!Array.isArray(value.members) || value.members.length < 1 || value.members.length > MAX_MEMBERS) {
    errors.push(`rules: members must be an array of 1..${MAX_MEMBERS}`);
  } else {
    value.members.forEach((m: unknown, i: number) => {
      const where = `rules.members[${i}]`;
      if (!isPlainObject(m)) {
        errors.push(`${where}: not an object`);
        return;
      }
      exactKeys(m, ['id', 'name', 'pubkey'], where, errors);
      if (typeof m.id !== 'string' || !ID_RE.test(m.id)) errors.push(`${where}: invalid id`);
      else if (ids.has(m.id)) errors.push(`${where}: duplicate id`);
      else ids.add(m.id);
      if (typeof m.name !== 'string' || m.name.trim() === '' || m.name.length > 64 || !m.name.isWellFormed())
        errors.push(`${where}: invalid name`);
      if (!isValidPublicKey(m.pubkey)) errors.push(`${where}: invalid ed25519 public key`);
      else if (keys.has(m.pubkey)) errors.push(`${where}: duplicate public key`);
      else keys.add(m.pubkey);
    });
  }
  const n = Array.isArray(value.members) ? value.members.length : 0;
  if (!Number.isSafeInteger(value.threshold) || (value.threshold as number) < 1 || (value.threshold as number) > n)
    errors.push('rules: threshold must be an integer in 1..members.length');

  if (!Array.isArray(value.recusals)) errors.push('rules: recusals must be an array');
  else {
    const seen = new Set<string>();
    value.recusals.forEach((r: unknown, i: number) => {
      const where = `rules.recusals[${i}]`;
      if (!isPlainObject(r)) {
        errors.push(`${where}: not an object`);
        return;
      }
      exactKeys(r, ['milestoneId', 'memberId'], where, errors);
      if (typeof r.milestoneId !== 'string' || !ID_RE.test(r.milestoneId)) errors.push(`${where}: invalid milestoneId`);
      if (typeof r.memberId !== 'string' || !ids.has(r.memberId)) errors.push(`${where}: unknown memberId`);
      const k = `${String(r.milestoneId)}/${String(r.memberId)}`;
      if (seen.has(k)) errors.push(`${where}: duplicate recusal`);
      seen.add(k);
    });
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: value as unknown as Rules };
}

export function validateDecision(value: unknown, rules?: Rules): ValidationResult<Decision> {
  const errors: string[] = [];
  if (!isPlainObject(value)) return { ok: false, errors: ['decision: not an object'] };
  exactKeys(value, ['v', 'grantId', 'milestoneId', 'rulesHash', 'network', 'recipient', 'amountZat', 'memo'], 'decision', errors);
  if (value.v !== 1) errors.push('decision: v must be 1');
  if (typeof value.grantId !== 'string' || !ID_RE.test(value.grantId)) errors.push('decision: invalid grantId');
  if (typeof value.milestoneId !== 'string' || !ID_RE.test(value.milestoneId)) errors.push('decision: invalid milestoneId');
  if (!isHex(value.rulesHash, 32)) errors.push('decision: rulesHash must be 64 lowercase hex');
  if (value.network !== 'test') errors.push('decision: network must be "test"');
  if (!isOrchardTestnetUA(value.recipient))
    errors.push('decision: recipient must be a testnet unified address with an Orchard receiver');
  if (typeof value.amountZat !== 'string' || !AMOUNT_RE.test(value.amountZat) || BigInt(value.amountZat) > MAX_ZAT)
    errors.push('decision: amountZat must be a canonical positive integer string <= 21M ZEC');
  if (typeof value.memo !== 'string' || !value.memo.isWellFormed()) errors.push('decision: memo must be a well-formed string');
  else if (typeof value.grantId === 'string' && typeof value.milestoneId === 'string') {
    const full = formatPaymentMemo(value.grantId, value.milestoneId, FINGERPRINT_PLACEHOLDER, value.memo);
    if (utf8Length(full) > MAX_MEMO_BYTES) errors.push(`decision: payment memo exceeds ${MAX_MEMO_BYTES} UTF-8 bytes`);
  }
  if (rules && value.grantId !== rules.grantId) errors.push('decision: grantId does not match rules');
  return errors.length ? { ok: false, errors } : { ok: true, value: value as unknown as Decision };
}
