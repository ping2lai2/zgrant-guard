// T1 (dsh): ed25519 over the 32 raw bytes of the recomputed decision hash.
import type { Approval, Hex, Rules } from './types.ts';

export function signDecision(decisionHash: Hex, memberId: string, secretKey: Uint8Array): Approval {
  throw new Error('not implemented: signDecision');
}

/** Verifies with the public key registered for approval.memberId in rules; false on any error. */
export function verifyApproval(approval: Approval, rules: Rules): boolean {
  throw new Error('not implemented: verifyApproval');
}
