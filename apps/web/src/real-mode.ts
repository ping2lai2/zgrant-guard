import {
  ID_RE,
  appendEntry,
  decisionHash,
  isHex,
  parseStrictJson,
  rulesHash,
  validateRules,
  verifyApproval,
  verifyJournal,
} from './core.ts';
import type {
  Approval,
  Decision,
  Hex,
  JournalEntry,
  JournalVerifyResult,
  Member,
  PayoutAction,
  PayoutStatus,
  Rules,
  Verdict,
} from './core.ts';
import { computeJournalHead } from './storage.ts';
import type { StoredData } from './storage.ts';

export const REAL_TXID_RE = /^[0-9a-f]{64}$/;
export const MAX_DEMO_TXID_LENGTH = 128;

export const MEMO_PII_WARNING =
  'Memo is visible to the recipient and anyone with the viewing key; avoid personal data.';

export type ExternalApprovalErrorCode =
  | 'not-allowed'
  | 'empty'
  | 'invalid-json'
  | 'invalid-shape'
  | 'unknown-member'
  | 'unknown-decision'
  | 'stale-rules'
  | 'invalid-signature'
  | 'duplicate'
  | 'journal-error';

export type PrepareExternalApprovalResult =
  | {
      ok: true;
      approval: Approval;
      member: Member;
      decision: Decision;
      isRecused: boolean;
    }
  | {
      ok: false;
      code: ExternalApprovalErrorCode;
      reason: string;
    };

export type ApplyExternalApprovalResult =
  | {
      ok: true;
      nextData: StoredData;
      verify: JournalVerifyResult;
      approval: Approval;
      member: Member;
      decision: Decision;
      isRecused: boolean;
    }
  | {
      ok: false;
      code: ExternalApprovalErrorCode;
      reason: string;
    };

export type CanDeclareRecusalResult =
  | {
      ok: true;
      eligibleForRecusal: Member[];
    }
  | {
      ok: false;
      reason: string;
    };

export type BuildRulesWithRecusalResult =
  | {
      ok: true;
      rules: Rules;
      rulesHash: Hex;
    }
  | {
      ok: false;
      reason: string;
    };

export type ApplyDeclareRecusalResult =
  | {
      ok: true;
      nextData: StoredData;
      verify: JournalVerifyResult;
      rules: Rules;
      rulesHash: Hex;
    }
  | {
      ok: false;
      reason: string;
    };

export type TxidValidationResult =
  | { ok: true; txid: string; demo: boolean }
  | { ok: false; error: string };

export type MemoPiiKind = 'email' | 'phone' | 'url-query';

export interface MemoPiiResult {
  hasWarning: boolean;
  kinds: MemoPiiKind[];
  message: string | null;
}

function shortHex(hex: string): string {
  if (hex.length <= 18) return hex;
  return `${hex.slice(0, 10)}…${hex.slice(-8)}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function hasExactKeys(obj: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(obj);
  if (actual.length !== expected.length) return false;
  return expected.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
}

/** Return approvals recorded after the latest rules-fixed entry in the journal. */
export function getCurrentPeriodApprovals(journal: JournalEntry[]): Approval[] {
  let latestRulesIndex = -1;
  for (let i = journal.length - 1; i >= 0; i--) {
    const entry = journal[i];
    if (entry && entry.type === 'rules-fixed') {
      latestRulesIndex = i;
      break;
    }
  }
  const out: Approval[] = [];
  for (let i = latestRulesIndex + 1; i < journal.length; i++) {
    const entry = journal[i];
    if (entry && entry.type === 'approval') {
      out.push(entry.payload);
    }
  }
  return out;
}

/**
 * Parse and validate an external Approval JSON produced by `zgg sign`.
 * Uses the member's registered public key from currentRules (never DEMO keys).
 */
export function prepareExternalApproval(params: {
  rawText: string;
  journalOk: boolean;
  allowed?: readonly PayoutAction[];
  currentRules: Rules;
  currentRulesHash: Hex;
  journal: JournalEntry[];
  decisions: Decision[];
}): PrepareExternalApprovalResult {
  if (!params.journalOk) {
    return { ok: false, code: 'not-allowed', reason: 'Journal is invalid.' };
  }
  if (!params.allowed?.includes('approve')) {
    return {
      ok: false,
      code: 'not-allowed',
      reason: 'External approvals are not allowed in the current payout status.',
    };
  }
  if (!params.currentRulesHash) {
    return { ok: false, code: 'not-allowed', reason: 'Current rulesHash is unavailable.' };
  }

  const trimmed = params.rawText.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      code: 'empty',
      reason: 'Paste an Approval JSON produced by `zgg sign` ({ memberId, decisionHash, sig }).',
    };
  }

  let parsed: unknown;
  try {
    parsed = parseStrictJson(trimmed);
  } catch (err) {
    return {
      ok: false,
      code: 'invalid-json',
      reason: `Invalid Approval JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!isPlainObject(parsed) || !hasExactKeys(parsed, ['memberId', 'decisionHash', 'sig'])) {
    return {
      ok: false,
      code: 'invalid-shape',
      reason: 'Approval JSON must be an object with exact keys: memberId, decisionHash, sig.',
    };
  }

  const { memberId, decisionHash: dHash, sig } = parsed;
  if (typeof memberId !== 'string' || !ID_RE.test(memberId)) {
    return {
      ok: false,
      code: 'invalid-shape',
      reason: 'Approval memberId must match [a-z0-9-]{1,32}.',
    };
  }
  if (!isHex(dHash, 32)) {
    return {
      ok: false,
      code: 'invalid-shape',
      reason: 'Approval decisionHash must be 64 lowercase hexadecimal characters.',
    };
  }
  if (!isHex(sig, 64)) {
    return {
      ok: false,
      code: 'invalid-shape',
      reason: 'Approval sig must be 128 lowercase hexadecimal characters.',
    };
  }

  const approval: Approval = { memberId, decisionHash: dHash, sig };

  const member = params.currentRules.members.find((m) => m.id === approval.memberId);
  if (!member) {
    return {
      ok: false,
      code: 'unknown-member',
      reason: `Unknown memberId "${approval.memberId}": not registered in the current rules.`,
    };
  }

  let matchedDecision: Decision | undefined;
  for (const decision of params.decisions) {
    if (typeof decision !== 'object' || decision === null) continue;
    try {
      if (decisionHash(decision) === approval.decisionHash) {
        matchedDecision = decision;
        break;
      }
    } catch {
      // ignore non-hashable entries
    }
  }
  if (!matchedDecision) {
    return {
      ok: false,
      code: 'unknown-decision',
      reason: `Unknown decisionHash ${shortHex(approval.decisionHash)}: not present in the current bundle.`,
    };
  }

  if (matchedDecision.rulesHash !== params.currentRulesHash) {
    return {
      ok: false,
      code: 'stale-rules',
      reason: `Decision ${shortHex(approval.decisionHash)} is bound to old rules (${shortHex(matchedDecision.rulesHash)}), not current rules (${shortHex(params.currentRulesHash)}). Use "Edit a copy" to create a decision bound to current rules first.`,
    };
  }

  if (!verifyApproval(approval, params.currentRules)) {
    return {
      ok: false,
      code: 'invalid-signature',
      reason: `Signature verification failed for "${member.id}" against registered public key ${shortHex(member.pubkey)}.`,
    };
  }

  const currentApprovals = getCurrentPeriodApprovals(params.journal);
  const isDuplicate = currentApprovals.some(
    (a) => a.memberId === approval.memberId && a.decisionHash === approval.decisionHash
  );
  if (isDuplicate) {
    return {
      ok: false,
      code: 'duplicate',
      reason: `Duplicate approval refused: "${member.id}" has already approved decision ${shortHex(approval.decisionHash)} in the current rules period.`,
    };
  }

  const isRecused = params.currentRules.recusals.some(
    (r) => r.milestoneId === matchedDecision.milestoneId && r.memberId === member.id
  );

  return {
    ok: true,
    approval,
    member,
    decision: matchedDecision,
    isRecused,
  };
}

/**
 * Validate an external approval and construct the next StoredData (journal + head).
 * Caller must persist nextData through the single CAS persist path.
 */
export function applyExternalApproval(params: {
  rawText: string;
  journalOk: boolean;
  allowed?: readonly PayoutAction[];
  currentRules: Rules;
  currentRulesHash: Hex;
  data: StoredData;
  at: string;
}): ApplyExternalApprovalResult {
  const prepared = prepareExternalApproval({
    rawText: params.rawText,
    journalOk: params.journalOk,
    allowed: params.allowed,
    currentRules: params.currentRules,
    currentRulesHash: params.currentRulesHash,
    journal: params.data.journal,
    decisions: params.data.decisions,
  });
  if (!prepared.ok) return prepared;

  try {
    const nextJournal = appendEntry(params.data.journal, 'approval', prepared.approval, params.at);
    const check = verifyJournal(nextJournal, params.data.decisions);
    if (!check.ok) {
      return {
        ok: false,
        code: 'journal-error',
        reason: `Approval rejected by journal verification: ${check.errors.join('; ')}`,
      };
    }
    const head = computeJournalHead(nextJournal);
    return {
      ok: true,
      nextData: {
        journal: nextJournal,
        decisions: params.data.decisions,
        head,
      },
      verify: check,
      approval: prepared.approval,
      member: prepared.member,
      decision: prepared.decision,
      isRecused: prepared.isRecused,
    };
  } catch (err) {
    return {
      ok: false,
      code: 'journal-error',
      reason: `Failed to append approval: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Check whether declaring a recusal is permitted:
 * only before any request-opened for the milestone and not when closed.
 */
export function canDeclareRecusal(params: {
  journalOk: boolean;
  status?: PayoutStatus;
  journal: JournalEntry[];
  currentRules: Rules;
  milestoneId: string;
}): CanDeclareRecusalResult {
  if (!params.journalOk) {
    return { ok: false, reason: 'Journal is invalid.' };
  }
  if (
    params.status === 'closed' ||
    params.journal.some((entry) => entry && entry.type === 'closed')
  ) {
    return { ok: false, reason: 'Cannot declare recusal when the milestone is closed.' };
  }
  if (
    params.status === 'request-open' ||
    params.status === 'sent-claimed' ||
    params.journal.some((entry) => entry && entry.type === 'request-opened')
  ) {
    return {
      ok: false,
      reason: 'Cannot declare recusal after a payment request has been opened for this milestone.',
    };
  }
  if (!ID_RE.test(params.milestoneId)) {
    return { ok: false, reason: 'Invalid milestoneId.' };
  }

  const recusedIds = new Set(
    params.currentRules.recusals
      .filter((r) => r.milestoneId === params.milestoneId)
      .map((r) => r.memberId)
  );
  const eligibleForRecusal = params.currentRules.members.filter((m) => !recusedIds.has(m.id));
  if (eligibleForRecusal.length === 0) {
    return {
      ok: false,
      reason: `All committee members are already recused on milestone "${params.milestoneId}".`,
    };
  }
  return { ok: true, eligibleForRecusal };
}

/** Build and validate a new Rules object with an added recusal. */
export function buildRulesWithRecusal(
  rules: Rules,
  memberId: string,
  milestoneId: string
): BuildRulesWithRecusalResult {
  const member = rules.members.find((m) => m.id === memberId);
  if (!member) {
    return { ok: false, reason: `Member "${memberId}" is not in the current rules.` };
  }
  if (!ID_RE.test(milestoneId)) {
    return { ok: false, reason: `Invalid milestoneId "${milestoneId}".` };
  }
  const alreadyRecused = rules.recusals.some(
    (r) => r.milestoneId === milestoneId && r.memberId === memberId
  );
  if (alreadyRecused) {
    return {
      ok: false,
      reason: `"${member.name}" (${member.id}) is already recused on milestone "${milestoneId}".`,
    };
  }

  const candidate: Rules = {
    version: rules.version,
    grantId: rules.grantId,
    members: rules.members.map((m) => ({ id: m.id, name: m.name, pubkey: m.pubkey })),
    threshold: rules.threshold,
    recusals: [
      ...rules.recusals.map((r) => ({ milestoneId: r.milestoneId, memberId: r.memberId })),
      { milestoneId, memberId },
    ],
  };

  const checked = validateRules(candidate);
  if (!checked.ok) {
    return { ok: false, reason: `Invalid rules: ${checked.errors.join('; ')}` };
  }
  return {
    ok: true,
    rules: checked.value,
    rulesHash: rulesHash(checked.value),
  };
}

/**
 * Append a `rules-fixed` entry adding a recusal for (memberId, milestoneId).
 * Caller must persist nextData through the single CAS persist path.
 */
export function applyDeclareRecusal(params: {
  journalOk: boolean;
  status?: PayoutStatus;
  currentRules: Rules;
  memberId: string;
  milestoneId: string;
  data: StoredData;
  at: string;
}): ApplyDeclareRecusalResult {
  const gate = canDeclareRecusal({
    journalOk: params.journalOk,
    status: params.status,
    journal: params.data.journal,
    currentRules: params.currentRules,
    milestoneId: params.milestoneId,
  });
  if (!gate.ok) return gate;

  const built = buildRulesWithRecusal(params.currentRules, params.memberId, params.milestoneId);
  if (!built.ok) return built;

  try {
    const nextJournal = appendEntry(
      params.data.journal,
      'rules-fixed',
      { rules: built.rules },
      params.at
    );
    const check = verifyJournal(nextJournal, params.data.decisions);
    // Note: check.ok === true even when verdict is 'unreachable' (semantic block).
    if (!check.ok) {
      return {
        ok: false,
        reason: `Recusal rejected by journal verification: ${check.errors.join('; ')}`,
      };
    }
    const head = computeJournalHead(nextJournal);
    return {
      ok: true,
      nextData: {
        journal: nextJournal,
        decisions: params.data.decisions,
        head,
      },
      verify: check,
      rules: built.rules,
      rulesHash: built.rulesHash,
    };
  } catch (err) {
    return {
      ok: false,
      reason: `Failed to record recusal: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Validate txid input for `paid-claimed`.
 * When demo is false: trim + lowercase and require 64 lowercase hex characters (/^[0-9a-f]{64}$/).
 * When demo is true: trim and require 1..128 characters.
 */
export function validateTxidInput(rawTxid: string, demo: boolean): TxidValidationResult {
  const trimmed = rawTxid.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: 'Enter a txid (or check "demo txid" for a demo identifier) before recording payment.',
    };
  }
  if (demo) {
    if (trimmed.length > MAX_DEMO_TXID_LENGTH) {
      return {
        ok: false,
        error: `Demo txid must be at most ${MAX_DEMO_TXID_LENGTH} characters.`,
      };
    }
    return { ok: true, txid: trimmed, demo: true };
  }

  const normalized = trimmed.toLowerCase();
  if (!REAL_TXID_RE.test(normalized)) {
    return {
      ok: false,
      error:
        'Real txid must be exactly 64 hexadecimal characters (0–9, a–f). Check "demo txid" if no real payment was sent.',
    };
  }
  return { ok: true, txid: normalized, demo: false };
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const URL_QUERY_RE = /(?:https?:\/\/|www\.)[^\s/?#]+[^\s?#]*\?[^\s#]+/i;
const PHONE_CANDIDATE_RE =
  /(?:^|[^\p{L}\p{N}_])(\+?(?:\(\d{1,4}\)|\d{1,4})(?:[\s.-]?(?:\(\d{1,4}\)|\d+)){0,8})(?=$|[^\p{L}\p{N}_])/gu;
const ISO_DATE_RE = /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

function containsPhoneNumber(text: string): boolean {
  PHONE_CANDIDATE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PHONE_CANDIDATE_RE.exec(text)) !== null) {
    const candidate = (match[1] ?? '').trim();
    if (ISO_DATE_RE.test(candidate)) continue;
    const digitCount = candidate.replace(/\D/g, '').length;
    if (digitCount >= 7) return true;
  }
  return false;
}

/**
 * Non-blocking PII heuristic for the memo field in "Edit a copy":
 * warns on email addresses, phone numbers of 7+ digits, or URLs with query strings.
 */
export function detectMemoPii(memo: string): MemoPiiResult {
  if (typeof memo !== 'string' || memo.trim().length === 0) {
    return { hasWarning: false, kinds: [], message: null };
  }
  const kinds: MemoPiiKind[] = [];
  if (EMAIL_RE.test(memo)) kinds.push('email');
  if (containsPhoneNumber(memo)) kinds.push('phone');
  if (URL_QUERY_RE.test(memo)) kinds.push('url-query');
  if (kinds.length === 0) {
    return { hasWarning: false, kinds: [], message: null };
  }
  return {
    hasWarning: true,
    kinds,
    message: MEMO_PII_WARNING,
  };
}

/** Map core Verdict to the Committee UI verdict display text and tone. */
export function formatVerdictDisplay(
  verdict: Verdict | undefined
): { text: string; tone: 'success' | 'warn' | 'danger' } {
  if (!verdict) {
    return { text: 'Journal invalid — verdict unavailable', tone: 'danger' };
  }
  if (verdict.status === 'approved') {
    return { text: 'Quorum reached', tone: 'success' };
  }
  if (verdict.status === 'conflict') {
    return { text: 'Conflict of decisions — payout stopped', tone: 'danger' };
  }
  if (verdict.status === 'unreachable') {
    return { text: 'Quorum unreachable — threshold is never lowered', tone: 'danger' };
  }
  const maxCounted = verdict.tallies.reduce((acc, t) => Math.max(acc, t.counted), 0);
  return {
    text: `${maxCounted} of ${verdict.threshold} — payout stopped`,
    tone: 'warn',
  };
}
