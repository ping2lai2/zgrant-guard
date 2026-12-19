// T3 (dsh): bundle export and verification (ARCHITECTURE.md §6).
import type { Bundle, BundleVerifyResult, Decision, Hex, JournalEntry } from './types.ts';

export function exportBundle(journal: JournalEntry[], decisions: Decision[]): Bundle {
  throw new Error('not implemented: exportBundle');
}

/** input is the raw bundle.json text (parsed with parseStrictJson). */
export function verifyBundle(input: string, opts?: { expectRules?: Hex }): BundleVerifyResult {
  throw new Error('not implemented: verifyBundle');
}
