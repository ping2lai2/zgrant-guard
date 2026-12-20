// T1 (dsh): ed25519 over the 32 raw bytes of the recomputed decision hash.
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHexLower, hexToBytes, isHex } from './canon.ts';
import { isValidPublicKey } from './validate.ts';
import type { Approval, Hex, Rules } from './types.ts';

export function signDecision(decisionHash: Hex, memberId: string, secretKey: Uint8Array): Approval {
  if (!isHex(decisionHash, 32)) throw new TypeError('decisionHash must be 64 lowercase hex characters');
  const sig = ed25519.sign(hexToBytes(decisionHash), secretKey);
  return { memberId, decisionHash, sig: bytesToHexLower(sig) };
}

/** Verifies with the public key registered for approval.memberId in rules; false on any error. */
export function verifyApproval(approval: Approval, rules: Rules): boolean {
  try {
    if (typeof approval !== 'object' || approval === null || Array.isArray(approval)) return false;
    if (typeof rules !== 'object' || rules === null || !Array.isArray(rules.members)) return false;
    const { memberId, decisionHash, sig } = approval;
    if (typeof memberId !== 'string' || typeof decisionHash !== 'string' || typeof sig !== 'string') return false;
    if (!isHex(decisionHash, 32) || !isHex(sig, 64)) return false;
    const member = rules.members.find((m) => m !== null && typeof m === 'object' && m.id === memberId);
    if (!member || !isValidPublicKey(member.pubkey)) return false;
    return ed25519.verify(hexToBytes(sig), hexToBytes(decisionHash), hexToBytes(member.pubkey), {
      zip215: false,
    });
  } catch {
    return false;
  }
}
