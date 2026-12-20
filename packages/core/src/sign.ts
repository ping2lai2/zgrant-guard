// T1 (dsh): ed25519 over the 32 raw bytes of the recomputed decision hash.
// Contract v2 (K1): committee endorsement of rules — ed25519 over the domain-separated
// message UTF-8("zgg:rules:v1:") || 32 raw rulesHash bytes (see signRules/verifyRulesSignature).
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHexLower, hexToBytes, isHex, rulesHash } from './canon.ts';
import { isValidPublicKey } from './validate.ts';
import type { Approval, Hex, Rules, RulesSignature } from './types.ts';

const RULES_SIG_DOMAIN = 'zgg:rules:v1:';
const RULES_SIG_DOMAIN_BYTES = new TextEncoder().encode(RULES_SIG_DOMAIN);

export function signDecision(decisionHash: Hex, memberId: string, secretKey: Uint8Array): Approval {
  if (!isHex(decisionHash, 32)) throw new TypeError('decisionHash must be 64 lowercase hex characters');
  const sig = ed25519.sign(hexToBytes(decisionHash), secretKey);
  return { memberId, decisionHash, sig: bytesToHexLower(sig) };
}

/** Signs the committee endorsement of a rules version: domain prefix + 32 raw rulesHash bytes (K1). */
export function signRules(rulesHash: Hex, memberId: string, secretKey: Uint8Array): RulesSignature {
  if (!isHex(rulesHash, 32)) throw new TypeError('rulesHash must be 64 lowercase hex characters');
  const message = new Uint8Array(RULES_SIG_DOMAIN_BYTES.length + 32);
  message.set(RULES_SIG_DOMAIN_BYTES, 0);
  message.set(hexToBytes(rulesHash), RULES_SIG_DOMAIN_BYTES.length);
  const sig = ed25519.sign(message, secretKey);
  return { memberId, rulesHash, sig: bytesToHexLower(sig) };
}

/** Verifies an endorsement with the public key registered for signature.memberId in `rules`;
 *  requires signature.rulesHash to equal the recomputed rulesHash(rules). False on any error. */
export function verifyRulesSignature(signature: RulesSignature, rules: Rules): boolean {
  try {
    if (typeof signature !== 'object' || signature === null || Array.isArray(signature)) return false;
    if (typeof rules !== 'object' || rules === null || !Array.isArray(rules.members)) return false;
    const { memberId, rulesHash: hash, sig } = signature;
    if (typeof memberId !== 'string' || typeof hash !== 'string' || typeof sig !== 'string') return false;
    if (!isHex(hash, 32) || !isHex(sig, 64)) return false;
    const member = rules.members.find((m) => m !== null && typeof m === 'object' && m.id === memberId);
    if (!member || !isValidPublicKey(member.pubkey)) return false;
    if (hash !== rulesHash(rules)) return false;
    const message = new Uint8Array(RULES_SIG_DOMAIN_BYTES.length + 32);
    message.set(RULES_SIG_DOMAIN_BYTES, 0);
    message.set(hexToBytes(hash), RULES_SIG_DOMAIN_BYTES.length);
    return ed25519.verify(hexToBytes(sig), message, hexToBytes(member.pubkey), {
      zip215: false,
    });
  } catch {
    return false;
  }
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
