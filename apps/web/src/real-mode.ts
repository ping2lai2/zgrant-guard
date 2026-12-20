import {
  ID_RE,
  appendEntry,
  decisionHash,
  hexToBytes,
  isHex,
  parseStrictJson,
  rulesHash,
  signRules,
  validateRules,
  verifyApproval,
  verifyJournal,
  verifyRulesSignature,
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
  RulesSignature,
  Verdict,
  VoteResult,
} from './core.ts';
import {
  canEndorseCurrentRules,
  checkMemberDemoKeyMatch,
  computeJournalHead,
} from './storage.ts';
import type { DemoKeyCandidate, StoredData } from './storage.ts';
import { en } from './i18n/en.ts';
import type { Dictionary } from './i18n/en.ts';
import { translate } from './i18n/index.ts';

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

export type ExternalRulesSignatureErrorCode =
  | 'not-allowed'
  | 'empty'
  | 'invalid-json'
  | 'invalid-shape'
  | 'foreign-rules'
  | 'unknown-member'
  | 'invalid-signature'
  | 'duplicate'
  | 'journal-error';

export interface EndorsementMemberState {
  member: Member;
  endorsed: boolean;
}

export interface CurrentPeriodEndorsements {
  rulesHash: Hex;
  endorsedCount: number;
  threshold: number;
  isEndorsed: boolean;
  endorsedMemberIds: string[];
  perMember: EndorsementMemberState[];
  signatures: RulesSignature[];
}

export type PrepareExternalRulesSignatureResult =
  | {
      ok: true;
      signature: RulesSignature;
      member: Member;
    }
  | {
      ok: false;
      code: ExternalRulesSignatureErrorCode;
      reason: string;
    };

export type ApplyExternalRulesSignatureResult =
  | {
      ok: true;
      nextData: StoredData;
      verify: JournalVerifyResult;
      signature: RulesSignature;
      member: Member;
    }
  | {
      ok: false;
      code: ExternalRulesSignatureErrorCode;
      reason: string;
    };

export type ApplyExternalSignatureResult =
  | ({ ok: true; kind: 'rules-signature' } & Extract<ApplyExternalRulesSignatureResult, { ok: true }>)
  | ({ ok: true; kind: 'approval' } & Extract<ApplyExternalApprovalResult, { ok: true }>)
  | {
      ok: false;
      kind: 'rules-signature' | 'approval' | 'unknown';
      code: ExternalRulesSignatureErrorCode | ExternalApprovalErrorCode;
      reason: string;
    };

export type DemoKeyWithSecret = DemoKeyCandidate & { secretKey: Hex };

export type ApplyDemoRulesEndorsementResult =
  | {
      ok: true;
      nextData: StoredData;
      verify: JournalVerifyResult;
      signature: RulesSignature;
      member: Member;
    }
  | {
      ok: false;
      code:
        | 'demo-disabled'
        | 'not-allowed'
        | 'unknown-member'
        | 'key-mismatch'
        | 'duplicate'
        | 'invalid-signature'
        | 'journal-error';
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

export type ExcludedApprovalKind =
  | 'premature'
  | 'rejected'
  | 'duplicate'
  | 'rules-mismatch'
  | 'unknown-decision';

export interface ExcludedApprovalRecord {
  seq: number;
  at: string;
  memberId: string;
  decisionHash: Hex;
  kind: ExcludedApprovalKind;
  reason: string;
}

export interface ClassifiedCurrentPeriodApprovals {
  activeVotes: VoteResult[];
  excludedRecords: ExcludedApprovalRecord[];
}

/**
 * R6-1 & R6-14: Check whether `memberId` already has a COUNTED vote in core `verdict.perVote`
 * for `decisionHash` in the latest rules period.
 * Premature (pre-endorsement), rejected, rules-mismatch, or recused approvals do NOT block
 * submitting a valid vote.
 */
export function hasCountedVoteInCurrentPeriod(params: {
  journal: JournalEntry[];
  decisions: Decision[];
  currentRules: Rules;
  memberId: string;
  decisionHash: Hex;
  verdict?: Verdict;
}): boolean {
  // R7-9: core verifyJournal's verdict.perVote is the sole source of truth.
  // Premature (pre-endorsement), rejected, rules-mismatch, or recused approvals are
  // never counted, so they never block submitting a valid vote. No synthetic
  // evaluate fallback: a journal without a properly endorsed rules period simply
  // has no counted votes.
  const verdict = params.verdict ?? verifyJournal(params.journal, params.decisions).state?.verdict;
  return Boolean(
    verdict?.perVote.some(
      (v) =>
        v.memberId === params.memberId &&
        v.decisionHash === params.decisionHash &&
        v.status === 'counted'
    )
  );
}

/**
 * M5: Detect whether `memberId` already has ANY recorded approval for
 * `decisionHash` in the current rules period — counted OR recused (a recused
 * member's own approval is recorded but excluded from the count). Both kinds
 * block appending another identical approval. Returns the recorded kind, or
 * null when no approval is recorded.
 */
export function hasRecordedApprovalInCurrentPeriod(params: {
  journal: JournalEntry[];
  decisions: Decision[];
  currentRules: Rules;
  memberId: string;
  decisionHash: Hex;
  verdict?: Verdict;
}): 'counted' | 'recused' | null {
  const verdict = params.verdict ?? verifyJournal(params.journal, params.decisions).state?.verdict;
  const recorded = verdict?.perVote.find(
    (v) => v.memberId === params.memberId && v.decisionHash === params.decisionHash
  );
  if (recorded?.status === 'counted') return 'counted';
  if (recorded?.status === 'recused') return 'recused';
  return null;
}

/**
 * M2: Human notice for a valid but incomplete imported bundle (share link or
 * file): describe what is still pending (rules signatures or decision votes)
 * and the next action, instead of pointing at a banner that does not exist.
 * Returns null when the imported state is not a pending state.
 */
export function formatPendingImportNotice(params: {
  status?: PayoutStatus;
  endorsedCount?: number;
  threshold?: number;
  verdict?: Verdict;
  dict?: Dictionary;
}): string | null {
  const dict = params.dict ?? en;
  if (params.status === 'rules-pending') {
    return translate(dict, 'notice.pendingImportRules', {
      count: params.endorsedCount ?? 0,
      threshold: params.threshold ?? 2,
    });
  }
  if (params.status === 'voting') {
    const counted = params.verdict
      ? params.verdict.tallies.reduce((acc, t) => Math.max(acc, t.counted), 0)
      : 0;
    return translate(dict, 'notice.pendingImportVotes', {
      count: counted,
      threshold: params.verdict?.threshold ?? params.threshold ?? 2,
    });
  }
  return null;
}

/**
 * R6-1: Classify approvals in the latest rules period into:
 * - `activeVotes`: counted and recused votes evaluated by core after rules endorsement.
 * - `excludedRecords`: premature (recorded before rules reached endorsement threshold),
 *   rejected, duplicate, rules-mismatch, or unknown-decision approvals, each with a clear reason.
 */
export function classifyCurrentPeriodApprovals(
  params: {
    journal: JournalEntry[];
    currentRules: Rules;
    verdict?: Verdict;
  },
  dict: Dictionary = en
): ClassifiedCurrentPeriodApprovals {
  let latestRulesIndex = -1;
  for (let i = params.journal.length - 1; i >= 0; i--) {
    if (params.journal[i]?.type === 'rules-fixed') {
      latestRulesIndex = i;
      break;
    }
  }
  const rh = rulesHash(params.currentRules);
  const endorsedSet = new Set<string>();
  const activeVotes: VoteResult[] = [];
  const excludedRecords: ExcludedApprovalRecord[] = [];
  let verdictIdx = 0;

  for (let i = latestRulesIndex + 1; i < params.journal.length; i++) {
    const entry = params.journal[i];
    if (!entry) continue;
    if (entry.type === 'rules-signature') {
      if (
        entry.payload.rulesHash === rh &&
        verifyRulesSignature(entry.payload, params.currentRules)
      ) {
        endorsedSet.add(entry.payload.memberId);
      }
    } else if (entry.type === 'approval') {
      if (endorsedSet.size < params.currentRules.threshold) {
        excludedRecords.push({
          seq: entry.seq,
          at: entry.at,
          memberId: entry.payload.memberId,
          decisionHash: entry.payload.decisionHash,
          kind: 'premature',
          reason: translate(dict, 'excluded.premature'),
        });
      } else {
        const vote = params.verdict?.perVote[verdictIdx];
        verdictIdx++;
        if (!vote) continue;
        if (vote.status === 'counted' || vote.status === 'recused') {
          activeVotes.push(vote);
        } else {
          const reasonByKind: Record<Exclude<ExcludedApprovalKind, 'premature'>, string> = {
            rejected: translate(dict, 'excluded.rejected'),
            duplicate: translate(dict, 'excluded.duplicate'),
            'rules-mismatch': translate(dict, 'excluded.rulesMismatch'),
            'unknown-decision': translate(dict, 'excluded.unknownDecision'),
          };
          excludedRecords.push({
            seq: entry.seq,
            at: entry.at,
            memberId: vote.memberId,
            decisionHash: vote.decisionHash,
            kind: vote.status,
            reason: reasonByKind[vote.status],
          });
        }
      }
    }
  }

  return { activeVotes, excludedRecords };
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
 * Inspect valid rules-signature endorsements in the current rules period (K1).
 * Recused members may endorse because recusal is per milestone.
 */
export function getCurrentPeriodEndorsements(
  journal: JournalEntry[],
  currentRules: Rules
): CurrentPeriodEndorsements {
  let latestRulesIndex = -1;
  for (let i = journal.length - 1; i >= 0; i--) {
    const entry = journal[i];
    if (entry && entry.type === 'rules-fixed') {
      latestRulesIndex = i;
      break;
    }
  }
  const rh = rulesHash(currentRules);
  const endorsedSet = new Set<string>();
  const signatures: RulesSignature[] = [];
  for (let i = latestRulesIndex + 1; i < journal.length; i++) {
    const entry = journal[i];
    if (!entry || entry.type !== 'rules-signature') continue;
    const sig = entry.payload;
    if (sig.rulesHash === rh && verifyRulesSignature(sig, currentRules)) {
      endorsedSet.add(sig.memberId);
      signatures.push(sig);
    }
  }
  const perMember: EndorsementMemberState[] = currentRules.members.map((member) => ({
    member,
    endorsed: endorsedSet.has(member.id),
  }));
  return {
    rulesHash: rh,
    endorsedCount: endorsedSet.size,
    threshold: currentRules.threshold,
    isEndorsed: endorsedSet.size >= currentRules.threshold,
    endorsedMemberIds: [...endorsedSet],
    perMember,
    signatures,
  };
}

/** Exact status banner text while status is rules-pending. */
export function formatRulesPendingText(
  endorsedCount: number,
  threshold: number,
  dict: Dictionary = en
): string {
  return translate(dict, 'status.rulesPendingFull', { count: endorsedCount, threshold });
}

/** User-facing notice after declaring a recusal (which fixes new rules and requires re-endorsement + re-approval). */
export function formatRecusalNotice(
  params: {
    memberLabel: string;
    milestoneId: string;
    rulesHash: Hex;
    threshold: number;
    unreachable: boolean;
  },
  dict: Dictionary = en
): string {
  if (params.unreachable) {
    return translate(dict, 'recusalNotice.unreachable', {
      name: params.memberLabel,
      milestone: params.milestoneId,
      hash: shortHex(params.rulesHash),
    });
  }
  return translate(dict, 'recusalNotice.normal', {
    name: params.memberLabel,
    milestone: params.milestoneId,
    hash: shortHex(params.rulesHash),
    count: params.threshold,
    word: translate(dict, 'common.signatureWord', { count: params.threshold }),
  });
}

/**
 * Parse and validate an external RulesSignature JSON produced by `zgg sign-rules`.
 * Verifies against the member's registered public key in currentRules.
 */
export function prepareExternalRulesSignature(params: {
  rawText: string;
  journalOk: boolean;
  allowed?: readonly PayoutAction[];
  currentRules: Rules;
  currentRulesHash: Hex;
  journal: JournalEntry[];
}): PrepareExternalRulesSignatureResult {
  if (!params.journalOk) {
    return { ok: false, code: 'not-allowed', reason: 'Journal is invalid.' };
  }
  const endorseGate = canEndorseCurrentRules({
    journalOk: params.journalOk,
    allowed: params.allowed,
    currentRulesHash: params.currentRulesHash,
  });
  if (!endorseGate.ok) {
    if (params.allowed?.includes('approve')) {
      return {
        ok: false,
        code: 'not-allowed',
        reason: 'Rules are already endorsed in the current period; paste an Approval JSON instead.',
      };
    }
    return { ok: false, code: 'not-allowed', reason: endorseGate.reason };
  }

  const trimmed = params.rawText.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      code: 'empty',
      reason: 'Paste a RulesSignature JSON produced by `zgg sign-rules` ({ memberId, rulesHash, sig }).',
    };
  }

  let parsed: unknown;
  try {
    parsed = parseStrictJson(trimmed);
  } catch (err) {
    return {
      ok: false,
      code: 'invalid-json',
      reason: `Invalid RulesSignature JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!isPlainObject(parsed) || !hasExactKeys(parsed, ['memberId', 'rulesHash', 'sig'])) {
    return {
      ok: false,
      code: 'invalid-shape',
      reason: 'RulesSignature JSON must be an object with exact keys: memberId, rulesHash, sig.',
    };
  }

  const { memberId, rulesHash: rHash, sig } = parsed;
  if (typeof memberId !== 'string' || !ID_RE.test(memberId)) {
    return {
      ok: false,
      code: 'invalid-shape',
      reason: 'RulesSignature memberId must match [a-z0-9-]{1,32}.',
    };
  }
  if (!isHex(rHash, 32)) {
    return {
      ok: false,
      code: 'invalid-shape',
      reason: 'RulesSignature rulesHash must be 64 lowercase hexadecimal characters.',
    };
  }
  if (!isHex(sig, 64)) {
    return {
      ok: false,
      code: 'invalid-shape',
      reason: 'RulesSignature sig must be 128 lowercase hexadecimal characters.',
    };
  }

  const signature: RulesSignature = { memberId, rulesHash: rHash, sig };

  if (signature.rulesHash !== params.currentRulesHash) {
    return {
      ok: false,
      code: 'foreign-rules',
      reason: `Foreign rulesHash ${shortHex(signature.rulesHash)}: does not match current rules (${shortHex(params.currentRulesHash)}).`,
    };
  }

  const member = params.currentRules.members.find((m) => m.id === signature.memberId);
  if (!member) {
    return {
      ok: false,
      code: 'unknown-member',
      reason: `Unknown memberId "${signature.memberId}": not registered in the current rules.`,
    };
  }

  if (!verifyRulesSignature(signature, params.currentRules)) {
    return {
      ok: false,
      code: 'invalid-signature',
      reason: `Rules signature verification failed for "${member.id}" against registered public key ${shortHex(member.pubkey)}.`,
    };
  }

  const currentEndorsements = getCurrentPeriodEndorsements(params.journal, params.currentRules);
  if (currentEndorsements.endorsedMemberIds.includes(member.id)) {
    return {
      ok: false,
      code: 'duplicate',
      reason: `Duplicate rules endorsement refused: "${member.id}" has already endorsed rules ${shortHex(params.currentRulesHash)} in the current period.`,
    };
  }

  return { ok: true, signature, member };
}

/**
 * Validate an external RulesSignature and construct the next StoredData (journal + head).
 * Verifies with verifyRulesSignature + verifyJournal before returning; caller persists via CAS.
 */
export function applyExternalRulesSignature(params: {
  rawText: string;
  journalOk: boolean;
  allowed?: readonly PayoutAction[];
  currentRules: Rules;
  currentRulesHash: Hex;
  data: StoredData;
  at: string;
}): ApplyExternalRulesSignatureResult {
  const prepared = prepareExternalRulesSignature({
    rawText: params.rawText,
    journalOk: params.journalOk,
    allowed: params.allowed,
    currentRules: params.currentRules,
    currentRulesHash: params.currentRulesHash,
    journal: params.data.journal,
  });
  if (!prepared.ok) return prepared;

  try {
    const nextJournal = appendEntry(
      params.data.journal,
      'rules-signature',
      prepared.signature,
      params.at
    );
    const check = verifyJournal(nextJournal, params.data.decisions);
    if (!check.ok || check.errors.length > 0) {
      return {
        ok: false,
        code: 'journal-error',
        reason: `Rules endorsement rejected by journal verification: ${check.errors.join('; ')}`,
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
      signature: prepared.signature,
      member: prepared.member,
    };
  } catch (err) {
    return {
      ok: false,
      code: 'journal-error',
      reason: `Failed to append rules-signature: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Endorse current rules using a DEMO key fixture (only in explicit demo mode).
 * Verifies with verifyRulesSignature + verifyJournal before returning; caller persists via CAS.
 */
export function applyDemoRulesEndorsement(params: {
  memberId: string;
  isDemoMode: boolean;
  keyFixture: DemoKeyWithSecret | undefined;
  journalOk: boolean;
  allowed?: readonly PayoutAction[];
  currentRules: Rules;
  currentRulesHash: Hex;
  data: StoredData;
  at: string;
}): ApplyDemoRulesEndorsementResult {
  if (!params.isDemoMode) {
    return {
      ok: false,
      code: 'demo-disabled',
      reason:
        'DEMO rules endorsement is disabled outside demo mode. Use "Sign with my key" or paste a RulesSignature JSON from `zgg sign-rules`.',
    };
  }
  const endorseGate = canEndorseCurrentRules({
    journalOk: params.journalOk,
    allowed: params.allowed,
    currentRulesHash: params.currentRulesHash,
  });
  if (!endorseGate.ok) {
    return { ok: false, code: 'not-allowed', reason: endorseGate.reason };
  }
  const member = params.currentRules.members.find((m) => m.id === params.memberId);
  if (!member) {
    return {
      ok: false,
      code: 'unknown-member',
      reason: `Member "${params.memberId}" is not registered in the current rules.`,
    };
  }
  const keyCheck = checkMemberDemoKeyMatch(member, params.keyFixture);
  if (!keyCheck.ok || !params.keyFixture) {
    return {
      ok: false,
      code: 'key-mismatch',
      reason: keyCheck.ok ? `No DEMO key loaded for member "${params.memberId}".` : keyCheck.reason,
    };
  }
  const currentEndorsements = getCurrentPeriodEndorsements(params.data.journal, params.currentRules);
  if (currentEndorsements.endorsedMemberIds.includes(member.id)) {
    return {
      ok: false,
      code: 'duplicate',
      reason: `Duplicate rules endorsement refused: "${member.id}" has already endorsed the current rules.`,
    };
  }
  try {
    const signature = signRules(
      params.currentRulesHash,
      member.id,
      hexToBytes(params.keyFixture.secretKey)
    );
    if (!verifyRulesSignature(signature, params.currentRules)) {
      return {
        ok: false,
        code: 'invalid-signature',
        reason: `Refused to endorse rules: generated signature did not verify against registered key for "${member.id}".`,
      };
    }
    const nextJournal = appendEntry(params.data.journal, 'rules-signature', signature, params.at);
    const verify = verifyJournal(nextJournal, params.data.decisions);
    if (!verify.ok || verify.errors.length > 0) {
      return {
        ok: false,
        code: 'journal-error',
        reason: `Rules endorsement rejected by journal verification: ${verify.errors.join('; ')}`,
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
      verify,
      signature,
      member,
    };
  } catch (err) {
    return {
      ok: false,
      code: 'journal-error',
      reason: `Failed to endorse rules: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Unified external signature handler for the pasted JSON panel:
 * auto-detects RulesSignature ({ memberId, rulesHash, sig }) vs Approval ({ memberId, decisionHash, sig }).
 */
export function applyExternalSignature(params: {
  rawText: string;
  journalOk: boolean;
  allowed?: readonly PayoutAction[];
  currentRules: Rules;
  currentRulesHash: Hex;
  data: StoredData;
  at: string;
}): ApplyExternalSignatureResult {
  const trimmed = params.rawText.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      kind: 'unknown',
      code: 'empty',
      reason:
        'Paste a RulesSignature JSON from `zgg sign-rules` ({ memberId, rulesHash, sig }) or an Approval JSON from `zgg sign` ({ memberId, decisionHash, sig }).',
    };
  }

  let parsed: unknown;
  try {
    parsed = parseStrictJson(trimmed);
  } catch (err) {
    return {
      ok: false,
      kind: 'unknown',
      code: 'invalid-json',
      reason: `Invalid signature JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      kind: 'unknown',
      code: 'invalid-shape',
      reason:
        'Signature JSON must be an object: { memberId, rulesHash, sig } (zgg sign-rules) or { memberId, decisionHash, sig } (zgg sign).',
    };
  }

  const hasRulesHash = Object.prototype.hasOwnProperty.call(parsed, 'rulesHash');
  const hasDecisionHash = Object.prototype.hasOwnProperty.call(parsed, 'decisionHash');

  if (hasRulesHash && !hasDecisionHash) {
    const res = applyExternalRulesSignature(params);
    if (!res.ok) return { ...res, kind: 'rules-signature' };
    return { ...res, kind: 'rules-signature' };
  }

  if (hasDecisionHash && !hasRulesHash) {
    const res = applyExternalApproval(params);
    if (!res.ok) return { ...res, kind: 'approval' };
    return { ...res, kind: 'approval' };
  }

  return {
    ok: false,
    kind: 'unknown',
    code: 'invalid-shape',
    reason:
      'Signature JSON must have exact keys { memberId, rulesHash, sig } (zgg sign-rules) or { memberId, decisionHash, sig } (zgg sign).',
  };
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
      reason: params.allowed?.includes('endorse-rules')
        ? 'External approvals are not allowed while rules await committee signatures. Endorse the rules first.'
        : 'External approvals are not allowed in the current payout status.',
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

  // M5: refuse another identical approval when the member already has a recorded
  // (counted OR recused) vote for this decision in the current rules period.
  const recorded = hasRecordedApprovalInCurrentPeriod({
    journal: params.journal,
    decisions: params.decisions,
    currentRules: params.currentRules,
    memberId: approval.memberId,
    decisionHash: approval.decisionHash,
  });
  if (recorded) {
    return {
      ok: false,
      code: 'duplicate',
      reason: `Duplicate approval refused: "${member.id}" already has a ${recorded} vote for decision ${shortHex(approval.decisionHash)} in the current rules period.`,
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
export function canDeclareRecusal(
  params: {
    journalOk: boolean;
    status?: PayoutStatus;
    journal: JournalEntry[];
    currentRules: Rules;
    milestoneId: string;
    hasDecisions?: boolean;
  },
  dict: Dictionary = en
): CanDeclareRecusalResult {
  if (!params.journalOk) {
    return { ok: false, reason: translate(dict, 'common.journalInvalid') };
  }
  if (params.hasDecisions === false) {
    return {
      ok: false,
      reason: translate(dict, 'recusalGate.needDecision'),
    };
  }
  if (
    params.status === 'closed' ||
    params.journal.some((entry) => entry && entry.type === 'closed')
  ) {
    return { ok: false, reason: translate(dict, 'recusalGate.closed') };
  }
  if (
    params.status === 'request-open' ||
    params.status === 'sent-claimed' ||
    params.journal.some((entry) => entry && entry.type === 'request-opened')
  ) {
    return {
      ok: false,
      reason: translate(dict, 'recusalGate.requestOpen'),
    };
  }
  if (!ID_RE.test(params.milestoneId)) {
    return { ok: false, reason: translate(dict, 'recusalGate.invalidMilestone') };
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
      reason: translate(dict, 'recusalGate.allRecused', { milestone: params.milestoneId }),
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
    // R6-11: refuse with zero decisions so the milestone cannot diverge before
    // the first decision locks it.
    hasDecisions: params.data.decisions.length > 0,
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
export function detectMemoPii(memo: string, dict: Dictionary = en): MemoPiiResult {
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
    message: translate(dict, 'pii.warning'),
  };
}

/** Map core Verdict (and optional rules-pending status) to the Committee UI verdict display text and tone. */
export function formatVerdictDisplay(
  verdict: Verdict | undefined,
  options?: {
    status?: PayoutStatus;
    endorsedCount?: number;
    threshold?: number;
    /** R7-2: while pending, report votes for the selected (active) decision hash. */
    activeDecisionHash?: Hex;
  },
  dict: Dictionary = en
): { text: string; tone: 'success' | 'warn' | 'danger' } {
  if (!verdict) {
    return { text: translate(dict, 'verdict.invalid'), tone: 'danger' };
  }
  if (options?.status === 'rules-pending') {
    return {
      text: formatRulesPendingText(
        options.endorsedCount ?? 0,
        options.threshold ?? verdict.threshold,
        dict
      ),
      tone: 'warn',
    };
  }
  if (verdict.status === 'approved') {
    // M6: when the selected decision version is NOT the approved one, the badge
    // must reflect the selected version's tally instead of claiming quorum.
    if (
      options?.activeDecisionHash &&
      verdict.approvedHash &&
      options.activeDecisionHash !== verdict.approvedHash
    ) {
      const activeTally = verdict.tallies.find(
        (t) => t.decisionHash === options.activeDecisionHash
      );
      return {
        text: translate(dict, 'verdict.selectedNotApproved', {
          count: activeTally?.counted ?? 0,
          threshold: verdict.threshold,
        }),
        tone: 'warn',
      };
    }
    return { text: translate(dict, 'verdict.quorumReached'), tone: 'success' };
  }
  if (verdict.status === 'conflict') {
    return { text: translate(dict, 'verdict.conflict'), tone: 'danger' };
  }
  if (verdict.status === 'unreachable') {
    return { text: translate(dict, 'verdict.unreachable'), tone: 'danger' };
  }
  const counted = options?.activeDecisionHash
    ? (verdict.tallies.find((t) => t.decisionHash === options.activeDecisionHash)?.counted ?? 0)
    : verdict.tallies.reduce((acc, t) => Math.max(acc, t.counted), 0);
  return {
    text: translate(dict, 'verdict.stopped', { count: counted, threshold: verdict.threshold }),
    tone: 'warn',
  };
}
