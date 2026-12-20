// T3 (dsh): bundle export and verification (ARCHITECTURE.md §6).
import { isHex, parseStrictJson, rulesHash as computeRulesHash } from './canon.ts';
import { endorsementSummary, entryHash, verifyJournal } from './journal.ts';
import { validateRules } from './validate.ts';
import type {
  Bundle,
  BundleVerifyKind,
  BundleVerifyResult,
  Decision,
  Hex,
  JournalEntry,
  JournalVerifyResult,
  Rules,
} from './types.ts';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function extractReadableRulesHash(journal: unknown): Hex | undefined {
  if (!Array.isArray(journal)) return undefined;
  let rules: Rules | undefined;
  for (const entry of journal) {
    try {
      if (
        !isPlainObject(entry) ||
        entry.type !== 'rules-fixed' ||
        !isPlainObject(entry.payload) ||
        !Object.prototype.hasOwnProperty.call(entry.payload, 'rules')
      ) {
        continue;
      }
      const checked = validateRules(entry.payload.rules);
      if (checked.ok) rules = checked.value;
    } catch {
      // Malformed rules are reported structurally by verifyJournal; extraction must not throw.
      continue;
    }
  }
  if (rules === undefined) return undefined;
  try {
    return computeRulesHash(rules);
  } catch {
    return undefined;
  }
}

export function exportBundle(journal: JournalEntry[], decisions: Decision[]): Bundle {
  if (!Array.isArray(journal) || journal.length === 0) {
    throw new TypeError('cannot export an empty journal');
  }
  if (!Array.isArray(decisions)) throw new TypeError('decisions must be an array');
  const last = journal[journal.length - 1]!;
  return {
    v: 1,
    decisions: [...decisions],
    journal: [...journal],
    head: { seq: last.seq, hash: entryHash(last) },
  };
}

/** input is the raw bundle.json text (parsed with parseStrictJson). */
export function verifyBundle(input: string, opts?: { expectRules?: Hex }): BundleVerifyResult {
  const expectRules: string | undefined =
    typeof opts === 'object' && opts !== null && typeof opts.expectRules === 'string'
      ? opts.expectRules
      : undefined;

  let parsed: unknown;
  try {
    parsed = parseStrictJson(input);
  } catch (error) {
    return {
      code: 2,
      kind: 'corrupt',
      pinned: false,
      reasons: [`invalid JSON: ${errorMessage(error)}`],
    };
  }

  let readableRulesHash: Hex | undefined;
  try {
    readableRulesHash = isPlainObject(parsed) ? extractReadableRulesHash(parsed.journal) : undefined;
  } catch {
    readableRulesHash = undefined;
  }
  const corrupt = (reasons: string[]): BundleVerifyResult => {
    const result: BundleVerifyResult = {
      code: 2,
      kind: 'corrupt',
      pinned: expectRules !== undefined && readableRulesHash !== undefined && readableRulesHash === expectRules,
      reasons,
    };
    if (readableRulesHash !== undefined) result.rulesHash = readableRulesHash;
    return result;
  };

  try {
    if (!isPlainObject(parsed)) return corrupt(['bundle must be a JSON object']);
    const topKeys = Object.keys(parsed);
    const requiredTop = ['v', 'decisions', 'journal', 'head'];
    if (
      topKeys.length !== requiredTop.length ||
      !requiredTop.every((key) => Object.prototype.hasOwnProperty.call(parsed, key))
    ) {
      return corrupt(['bundle must have exactly v, decisions, journal and head']);
    }
    if (parsed.v !== 1) return corrupt(['bundle v must be 1']);
    if (!Array.isArray(parsed.decisions)) return corrupt(['bundle decisions must be an array']);
    if (!Array.isArray(parsed.journal)) return corrupt(['bundle journal must be an array']);
    if (!isPlainObject(parsed.head)) return corrupt(['bundle head must be an object']);
    const headKeys = Object.keys(parsed.head);
    if (
      headKeys.length !== 2 ||
      !Object.prototype.hasOwnProperty.call(parsed.head, 'seq') ||
      !Object.prototype.hasOwnProperty.call(parsed.head, 'hash')
    ) {
      return corrupt(['bundle head must have exactly seq and hash']);
    }
    if (typeof parsed.head.seq !== 'number' || !Number.isSafeInteger(parsed.head.seq)) {
      return corrupt(['bundle head.seq must be a safe integer']);
    }
    if (!isHex(parsed.head.hash, 32)) return corrupt(['bundle head.hash must be 64 lowercase hex']);
    if (parsed.journal.length === 0) return corrupt(['bundle journal is empty']);

    const journal = parsed.journal as JournalEntry[];
    const decisions = parsed.decisions as Decision[];
    const last = journal[journal.length - 1]!;
    let lastHash: Hex;
    try {
      lastHash = entryHash(last);
    } catch (error) {
      return corrupt([`bundle last journal entry cannot be hashed: ${errorMessage(error)}`]);
    }
    if (parsed.head.seq !== last.seq || parsed.head.hash !== lastHash) {
      return corrupt(['bundle head does not match the last journal entry']);
    }

    let journalResult: JournalVerifyResult;
    try {
      journalResult = verifyJournal(journal, decisions);
    } catch (error) {
      return corrupt([`journal verification failed: ${errorMessage(error)}`]);
    }
    if (!journalResult.ok || journalResult.state === undefined) {
      return corrupt(
        journalResult.errors.length > 0 ? journalResult.errors : ['journal is structurally invalid']
      );
    }

    const state = journalResult.state;
    const rulesHash = state.verdict.rulesHash;
    const pinned = expectRules !== undefined && rulesHash === expectRules;
    const reasons: string[] = [];
    let failed = false;
    if (expectRules !== undefined && rulesHash !== expectRules) {
      failed = true;
      reasons.push('rulesHash does not match --expect-rules');
    }
    if (journalResult.errors.length > 0) {
      failed = true;
      reasons.push(...journalResult.errors);
    }
    if (state.status === 'rules-pending') {
      // Contract v2 (K1): fewer than threshold members endorsed the current rules.
      failed = true;
      const summary = endorsementSummary(journal);
      const endorsed = summary?.endorsed ?? 0;
      const threshold = summary?.threshold ?? state.verdict.threshold;
      reasons.push(`rules not endorsed: ${endorsed} of ${threshold}`);
    } else if (state.verdict.status !== 'approved') {
      failed = true;
      reasons.push(`quorum verdict is ${state.verdict.status}`);
    }
    if (state.status === 'blocked' && reasons.length === 0) {
      failed = true;
      reasons.push('journal state is blocked');
    }
    if (failed) {
      return { code: 1, kind: 'failed', rulesHash, pinned, reasons };
    }

    const kind: BundleVerifyKind =
      state.status === 'request-open' ||
      state.status === 'sent-claimed' ||
      state.status === 'closed'
        ? 'payment-request-checked'
        : 'approval-only';
    const hadRequestOpened = journal.some((entry) => entry.type === 'request-opened');
    const reasonsOk: string[] =
      kind === 'payment-request-checked'
        ? ['journal chain intact', 'quorum approved', 'payment request matches the approved decision']
        : [
            'journal chain intact',
            'quorum approved',
            hadRequestOpened ? 'no active payment request' : 'no payment request recorded',
          ];
    return { code: 0, kind, rulesHash, pinned, reasons: reasonsOk };
  } catch (error) {
    return corrupt([`bundle verification failed: ${errorMessage(error)}`]);
  }
}
