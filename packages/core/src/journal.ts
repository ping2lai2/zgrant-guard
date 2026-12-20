// T3 (dsh): hash-chained journal, invariants and payout state (ARCHITECTURE.md §5).
import { decisionHash, hashObject, isHex, ZERO_HASH } from './canon.ts';
import { buildRequest, reconcile } from './payment.ts';
import { evaluate } from './quorum.ts';
import { validateDecision, validateRules } from './validate.ts';
import type {
  Approval,
  Decision,
  Hex,
  JournalEntry,
  JournalEntryType,
  JournalPayloads,
  JournalVerifyResult,
  PayoutAction,
  PayoutState,
  PayoutStatus,
  Rules,
  Verdict,
} from './types.ts';

const ENTRY_TYPES: readonly JournalEntryType[] = [
  'rules-fixed',
  'approval',
  'request-opened',
  'paid-claimed',
  'cancelled',
  'closed',
];

// Journal timestamps are UTC ISO-8601 with optional milliseconds (exactly what
// Date.prototype.toISOString produces). The captured fields are also checked
// against a real calendar date, so e.g. 2026-02-30 is rejected.
const AT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const AT_ERROR = 'at must be an ISO-8601 UTC timestamp (YYYY-MM-DDTHH:MM:SS[.mmm]Z) with a valid date';
// Zcash txid: 32 bytes, lowercase hex.
const TXID_RE = /^[0-9a-f]{64}$/;

function isValidAtTimestamp(value: string): boolean {
  const match = AT_RE.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  ];
  // setUTCFullYear avoids the 1900-offset quirk of Date.UTC for years below 100.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function hasExactKeys(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(obj);
  if (actual.length !== keys.length) return false;
  return keys.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validateEntryPayload(type: JournalEntryType, payload: unknown): string | null {
  if (!isPlainObject(payload)) return 'payload must be an object';
  switch (type) {
    case 'rules-fixed': {
      if (!hasExactKeys(payload, ['rules'])) return 'rules-fixed payload must have only "rules"';
      let checked: ReturnType<typeof validateRules>;
      try {
        checked = validateRules(payload.rules);
      } catch (error) {
        return `invalid rules: ${errorMessage(error)}`;
      }
      if (!checked.ok) return `invalid rules: ${checked.errors.join('; ')}`;
      return null;
    }
    case 'approval': {
      if (!hasExactKeys(payload, ['memberId', 'decisionHash', 'sig'])) {
        return 'approval payload must have only memberId, decisionHash and sig';
      }
      if (typeof payload.memberId !== 'string') return 'approval.memberId must be a string';
      if (!isHex(payload.decisionHash, 32)) return 'approval.decisionHash must be 64 lowercase hex';
      if (!isHex(payload.sig, 64)) return 'approval.sig must be 128 lowercase hex';
      return null;
    }
    case 'request-opened': {
      if (!hasExactKeys(payload, ['decisionHash', 'uri'])) {
        return 'request-opened payload must have only decisionHash and uri';
      }
      if (!isHex(payload.decisionHash, 32)) return 'request-opened.decisionHash must be 64 lowercase hex';
      if (typeof payload.uri !== 'string' || payload.uri.length === 0) {
        return 'request-opened.uri must be a non-empty string';
      }
      return null;
    }
    case 'paid-claimed': {
      if (!hasExactKeys(payload, ['txid', 'demo'])) {
        return 'paid-claimed payload must have only txid and demo';
      }
      if (typeof payload.txid !== 'string') return 'paid-claimed.txid must be a string';
      if (typeof payload.demo !== 'boolean') return 'paid-claimed.demo must be a boolean';
      if (payload.demo === true) {
        if (payload.txid.length === 0 || payload.txid.length > 128) {
          return 'paid-claimed.txid must be a non-empty string of at most 128 characters';
        }
        return null;
      }
      if (!TXID_RE.test(payload.txid)) {
        return 'paid-claimed.txid must be a 64-character lowercase hex Zcash txid when demo is false';
      }
      return null;
    }
    case 'cancelled': {
      if (!hasExactKeys(payload, ['reason'])) return 'cancelled payload must have only reason';
      if (typeof payload.reason !== 'string' || payload.reason.length === 0 || payload.reason.length > 200) {
        return 'cancelled.reason must be a non-empty string of at most 200 characters';
      }
      return null;
    }
    case 'closed': {
      if (!hasExactKeys(payload, [])) return 'closed payload must be an empty object';
      return null;
    }
  }
}

function validateEntryShape(entry: unknown): string | null {
  if (!isPlainObject(entry)) return 'entry must be an object';
  if (!hasExactKeys(entry, ['seq', 'prevHash', 'type', 'payload', 'at'])) {
    return 'entry must have exactly seq, prevHash, type, payload and at';
  }
  if (typeof entry.seq !== 'number' || !Number.isSafeInteger(entry.seq)) {
    return 'seq must be a safe integer';
  }
  if (!isHex(entry.prevHash, 32)) return 'prevHash must be 64 lowercase hex';
  if (typeof entry.type !== 'string' || !ENTRY_TYPES.includes(entry.type as JournalEntryType)) {
    return 'unknown entry type';
  }
  if (typeof entry.at !== 'string' || !isValidAtTimestamp(entry.at)) return AT_ERROR;
  const payloadError = validateEntryPayload(entry.type as JournalEntryType, entry.payload);
  if (payloadError) return payloadError;
  return null;
}

interface TransitionState {
  requestOpen: boolean;
  everRequested: boolean;
  paidClaimed: boolean;
  closed: boolean;
}

function checkTransition(state: TransitionState, type: JournalEntryType, index: number): string | null {
  if (index === 0 && type !== 'rules-fixed') return 'first entry must be rules-fixed';
  if (state.closed) return 'nothing is allowed after closed';
  switch (type) {
    case 'rules-fixed':
      if (state.requestOpen) return 'rules-fixed is not allowed while a request is open';
      if (state.everRequested) return 'rules-fixed is not allowed after request-opened';
      return null;
    case 'approval':
      if (state.requestOpen) return 'approval is not allowed while a request is open';
      return null;
    case 'request-opened':
      if (state.requestOpen) return 'request-opened is not allowed while a request is already open';
      return null;
    case 'paid-claimed':
      if (!state.requestOpen) return 'paid-claimed requires an open request';
      if (state.paidClaimed) return 'paid-claimed was already recorded';
      return null;
    case 'cancelled':
      if (!state.requestOpen) return 'cancelled requires an open request';
      if (state.paidClaimed) return 'cancelled is not allowed after paid-claimed';
      return null;
    case 'closed':
      if (!state.paidClaimed) return 'closed requires paid-claimed';
      return null;
  }
}

function applyTransition(state: TransitionState, type: JournalEntryType): void {
  switch (type) {
    case 'request-opened':
      state.requestOpen = true;
      state.everRequested = true;
      break;
    case 'cancelled':
      state.requestOpen = false;
      state.paidClaimed = false;
      break;
    case 'paid-claimed':
      state.paidClaimed = true;
      break;
    case 'closed':
      state.closed = true;
      state.requestOpen = false;
      break;
    default:
      break;
  }
}

interface ReplayResult {
  errors: string[];
  state: TransitionState;
  rules?: Rules;
  approvals: Approval[];
  currentRequest?: { decisionHash: Hex; uri: string };
  claim?: { txid: string; demo: boolean };
  head?: { seq: number; hash: Hex };
}

function replayStructure(journal: unknown): ReplayResult {
  const errors: string[] = [];
  const state: TransitionState = {
    requestOpen: false,
    everRequested: false,
    paidClaimed: false,
    closed: false,
  };
  const result: ReplayResult = { errors, state, approvals: [] };
  if (!Array.isArray(journal)) {
    errors.push('journal must be an array');
    return result;
  }
  if (journal.length === 0) {
    errors.push('journal is empty; the first entry must be rules-fixed');
    return result;
  }
  let prevHash: Hex = ZERO_HASH;
  for (let i = 0; i < journal.length; i++) {
    const raw = journal[i];
    const shapeError = validateEntryShape(raw);
    if (shapeError) {
      errors.push(`entry ${i}: ${shapeError}`);
      return result;
    }
    const entry = raw as JournalEntry;
    if (entry.seq !== i) {
      errors.push(`entry ${i}: seq must be ${i}`);
      return result;
    }
    if (entry.prevHash !== prevHash) {
      errors.push(`entry ${i}: prevHash does not match the previous entry`);
      return result;
    }
    const transitionError = checkTransition(state, entry.type, i);
    if (transitionError) {
      errors.push(`entry ${i} (${entry.type}): ${transitionError}`);
      return result;
    }
    applyTransition(state, entry.type);
    switch (entry.type) {
      case 'rules-fixed':
        result.rules = entry.payload.rules;
        // Approvals belong to the rules period they were cast in: a new
        // rules-fixed entry resets the vote set (ARCHITECTURE.md §4.2).
        result.approvals = [];
        break;
      case 'approval':
        result.approvals.push(entry.payload);
        break;
      case 'request-opened':
        result.currentRequest = { decisionHash: entry.payload.decisionHash, uri: entry.payload.uri };
        break;
      case 'cancelled':
        result.currentRequest = undefined;
        break;
      case 'paid-claimed':
        result.claim = { txid: entry.payload.txid, demo: entry.payload.demo };
        break;
      default:
        break;
    }
    try {
      prevHash = entryHash(entry);
    } catch (error) {
      errors.push(`entry ${i}: cannot hash entry: ${errorMessage(error)}`);
      return result;
    }
  }
  result.head = { seq: journal.length - 1, hash: prevHash };
  return result;
}

/** Returns a new array; throws if the transition is illegal. */
export function appendEntry<K extends JournalEntryType>(
  journal: JournalEntry[],
  type: K,
  payload: JournalPayloads[K],
  at: string
): JournalEntry[] {
  if (!Array.isArray(journal)) throw new TypeError('journal must be an array');
  if (typeof at !== 'string' || !isValidAtTimestamp(at)) throw new TypeError(AT_ERROR);
  if (typeof type !== 'string' || !ENTRY_TYPES.includes(type as JournalEntryType)) {
    throw new TypeError(`unknown journal entry type: ${String(type)}`);
  }
  const payloadError = validateEntryPayload(type as JournalEntryType, payload);
  if (payloadError) throw new TypeError(payloadError);

  let replayState: TransitionState = {
    requestOpen: false,
    everRequested: false,
    paidClaimed: false,
    closed: false,
  };
  if (journal.length > 0) {
    const replay = replayStructure(journal);
    if (replay.errors.length > 0) throw new Error(`invalid journal: ${replay.errors[0]}`);
    replayState = replay.state;
  }
  const transitionError = checkTransition(replayState, type as JournalEntryType, journal.length);
  if (transitionError) throw new Error(`illegal transition ${String(type)}: ${transitionError}`);

  const prevHash: Hex = journal.length === 0 ? ZERO_HASH : entryHash(journal[journal.length - 1]!);
  const entry = {
    seq: journal.length,
    prevHash,
    type,
    payload,
    at,
  } as unknown as JournalEntry;
  return [...journal, entry];
}

export function entryHash(entry: JournalEntry): Hex {
  return hashObject({
    seq: entry.seq,
    prevHash: entry.prevHash,
    type: entry.type,
    payload: entry.payload,
    at: entry.at,
  });
}

export function verifyJournal(journal: JournalEntry[], decisions: Decision[]): JournalVerifyResult {
  try {
    const replay = replayStructure(journal);
    if (replay.errors.length > 0) return { ok: false, errors: replay.errors };
    const rules = replay.rules;
    if (rules === undefined) return { ok: false, errors: ['journal has no rules-fixed entry'] };
    if (!Array.isArray(decisions)) return { ok: false, errors: ['decisions must be an array'] };

    const decisionErrors: string[] = [];
    decisions.forEach((decision, index) => {
      try {
        const checked = validateDecision(decision, rules);
        if (!checked.ok) decisionErrors.push(`decisions[${index}]: ${checked.errors.join('; ')}`);
      } catch (error) {
        decisionErrors.push(`decisions[${index}]: ${errorMessage(error)}`);
      }
    });
    if (decisionErrors.length > 0) return { ok: false, errors: decisionErrors };

    const milestones = new Set(decisions.map((decision) => decision.milestoneId));
    if (milestones.size > 1) {
      return { ok: false, errors: ['decisions must all share the same milestoneId'] };
    }

    const decisionByHash = new Map<Hex, Decision>();
    for (const decision of decisions) {
      try {
        const hash = decisionHash(decision);
        if (!decisionByHash.has(hash)) decisionByHash.set(hash, decision);
      } catch (error) {
        return { ok: false, errors: [`cannot hash decision: ${errorMessage(error)}`] };
      }
    }

    // Semantic pass: every approval in the whole journal must reference a decision present in the
    // bundle (independent of the rules period it was cast in), and every request-opened must have
    // a quorum approved decision and matching URI.
    const semanticErrors: string[] = [];
    for (let i = 0; i < journal.length; i++) {
      const entry = journal[i]!;
      if (entry.type === 'approval' && !decisionByHash.has(entry.payload.decisionHash)) {
        semanticErrors.push(
          `entry ${i} (approval): references unknown decisionHash ${entry.payload.decisionHash}`
        );
      }
    }
    const approvalsSoFar: Approval[] = [];
    for (let i = 0; i < journal.length; i++) {
      const entry = journal[i]!;
      if (entry.type === 'rules-fixed') {
        approvalsSoFar.length = 0;
      } else if (entry.type === 'approval') {
        approvalsSoFar.push(entry.payload);
      } else if (entry.type === 'request-opened') {
        const payload = entry.payload;
        let verdictAt: Verdict;
        try {
          verdictAt = evaluate(rules, decisions, approvalsSoFar.slice());
        } catch (error) {
          semanticErrors.push(
            `entry ${i} (request-opened): quorum evaluation failed: ${errorMessage(error)}`
          );
          continue;
        }
        if (verdictAt.status !== 'approved') {
          semanticErrors.push(
            `entry ${i} (request-opened): quorum is not approved (verdict ${verdictAt.status})`
          );
        } else if (verdictAt.approvedHash !== payload.decisionHash) {
          semanticErrors.push(
            `entry ${i} (request-opened): decisionHash does not match the approved hash`
          );
        }
        const decision = decisionByHash.get(payload.decisionHash);
        if (decision === undefined) {
          semanticErrors.push(
            `entry ${i} (request-opened): decision ${payload.decisionHash} is not present in the bundle`
          );
        } else {
          try {
            const expectedUri = buildRequest(decision);
            if (payload.uri !== expectedUri) {
              semanticErrors.push(
                `entry ${i} (request-opened): uri does not match buildRequest(decision)`
              );
            }
          } catch (error) {
            semanticErrors.push(
              `entry ${i} (request-opened): cannot build request: ${errorMessage(error)}`
            );
          }
          const reconciled = reconcile(payload.uri, decision);
          if (!reconciled.ok) {
            semanticErrors.push(
              `entry ${i} (request-opened): uri fails reconciliation (${reconciled.problems.join(', ')})`
            );
          }
        }
      }
    }

    let verdict: Verdict;
    try {
      verdict = evaluate(rules, decisions, replay.approvals.slice());
    } catch (error) {
      return { ok: false, errors: [`quorum evaluation failed: ${errorMessage(error)}`] };
    }
    if (verdict.status === 'conflict' || verdict.status === 'unreachable') {
      semanticErrors.push(`quorum verdict is ${verdict.status}`);
    }
    const state = replay.state;
    const semanticBlocked =
      semanticErrors.length > 0 || verdict.status === 'conflict' || verdict.status === 'unreachable';
    let status: PayoutStatus;
    if (semanticBlocked) status = 'blocked';
    else if (state.closed) status = 'closed';
    else if (state.requestOpen && state.paidClaimed) status = 'sent-claimed';
    else if (state.requestOpen) status = 'request-open';
    else if (verdict.status === 'approved') status = 'approved';
    else status = 'voting';

    let allowed: PayoutAction[];
    switch (status) {
      case 'voting':
        allowed = ['approve'];
        break;
      case 'approved':
        allowed = ['approve', 'open-request'];
        break;
      case 'request-open':
        allowed = ['claim-paid', 'cancel'];
        break;
      case 'sent-claimed':
        allowed = ['close'];
        break;
      default:
        allowed = [];
        break;
    }

    const payoutState: PayoutState = { status, verdict, allowed };
    if (replay.currentRequest !== undefined) {
      payoutState.openRequest = { ...replay.currentRequest };
    }
    if (replay.claim !== undefined) {
      payoutState.claim = { ...replay.claim };
    }

    return {
      ok: true,
      errors: semanticErrors,
      head: replay.head,
      state: payoutState,
    };
  } catch (error) {
    return { ok: false, errors: [`journal verification failed: ${errorMessage(error)}`] };
  }
}
