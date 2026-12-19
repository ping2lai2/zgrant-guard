// T3 (dsh): hash-chained journal, invariants and payout state (ARCHITECTURE.md §5).
import type { Decision, Hex, JournalEntry, JournalEntryType, JournalPayloads, JournalVerifyResult } from './types.ts';

/** Returns a new array; throws if the transition is illegal. */
export function appendEntry<K extends JournalEntryType>(
  journal: JournalEntry[],
  type: K,
  payload: JournalPayloads[K],
  at: string
): JournalEntry[] {
  throw new Error('not implemented: appendEntry');
}

export function entryHash(entry: JournalEntry): Hex {
  throw new Error('not implemented: entryHash');
}

export function verifyJournal(journal: JournalEntry[], decisions: Decision[]): JournalVerifyResult {
  throw new Error('not implemented: verifyJournal');
}
