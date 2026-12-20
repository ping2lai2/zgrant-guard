import { ed25519 } from '@noble/curves/ed25519.js';
import {
  ID_RE,
  MAX_ZAT,
  appendEntry,
  bytesToHexLower,
  decisionHash,
  fingerprintOf,
  formatPaymentMemo,
  hexToBytes,
  isHex,
  parseStrictJson,
  paymentMemo,
  rulesHash,
  signDecision,
  signRules,
  validateDecision,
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
  PayoutState,
  PayoutStatus,
  Rules,
  RulesSignature,
} from './core.ts';
import { DEMO_KEYS } from './demo-fixtures.ts';
import {
  canEndorseCurrentRules,
  canSignSelectedDecision,
  computeJournalHead,
  hasUnclaimedOpenRequest,
} from './storage.ts';
import type { StoredData } from './storage.ts';
import {
  getCurrentPeriodEndorsements,
  hasRecordedApprovalInCurrentPeriod,
} from './real-mode.ts';
import {
  containsSecretKeyPayload,
  parseCoordinatorPubkeyInput,
} from './committee-keys.ts';
import { en } from './i18n/en.ts';
import type { Dictionary } from './i18n/en.ts';
import { translate } from './i18n/index.ts';

export const MIN_GRANT_MEMBERS = 1;
export const MAX_GRANT_MEMBERS = 7;
export const ZAT_PER_TAZ = 100_000_000n;

export const DEMO_MODE_BANNER_TEXT = 'DEMO mode — public test keys, testnet only';
export const OWN_KEY_VAULT_WARNING =
  'A browser is not a key vault. Signing offline with the CLI (`zgg sign` / `zgg sign-rules`) and pasting the signature JSON is preferred. Any key entered here stays only in React memory and is never written to storage or the URL.';

const UTF8_ENCODER = new TextEncoder();
const TAZ_AMOUNT_RE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const DEMO_PUBKEY_SET: ReadonlySet<Hex> = new Set(Object.values(DEMO_KEYS).map((k) => k.pubkey));
const PLACEHOLDER_DECISION_HASH: Hex = '0'.repeat(64);

export interface NewGrantMemberInput {
  id: string;
  name: string;
  pubkey: string;
}

export interface NewGrantRecusalInput {
  milestoneId: string;
  memberId: string;
}

export interface NewGrantInput {
  grantId: string;
  milestoneId: string;
  members: NewGrantMemberInput[];
  threshold: number;
  recusals: NewGrantRecusalInput[];
}

export type TazToZatResult =
  | { ok: true; amountZat: string }
  | { ok: false; error: string };

export type CanStartNewGrantResult =
  | { ok: true }
  | { ok: false; reason: string };

export type BuildNewGrantRulesResult =
  | { ok: true; rules: Rules; rulesHash: Hex; milestoneId: string }
  | { ok: false; errors: string[] };

export type CreateNewGrantDataResult =
  | {
      ok: true;
      data: StoredData;
      rules: Rules;
      rulesHash: Hex;
      milestoneId: string;
      verify: JournalVerifyResult;
    }
  | { ok: false; errors: string[] };

export type BuildFirstDecisionResult =
  | { ok: true; decision: Decision; decisionHash: Hex }
  | { ok: false; errors: string[] };

export type ApplyAddFirstDecisionResult =
  | {
      ok: true;
      nextData: StoredData;
      decision: Decision;
      decisionHash: Hex;
      verify: JournalVerifyResult;
    }
  | { ok: false; errors: string[] };

export type OwnKeyErrorCode =
  | 'not-allowed'
  | 'empty'
  | 'invalid-key'
  | 'missing-member'
  | 'member-mismatch'
  | 'unknown-member'
  | 'pubkey-mismatch'
  | 'duplicate'
  | 'invalid-signature'
  | 'journal-error';

export type ParseOwnKeyResult =
  | {
      ok: true;
      mode: 'json' | 'hex';
      memberId: string;
      secretKeyBytes: Uint8Array;
      derivedPubkey: Hex;
    }
  | {
      ok: false;
      code: Extract<OwnKeyErrorCode, 'empty' | 'invalid-key' | 'missing-member' | 'member-mismatch'>;
      reason: string;
    };

export type VerifyOwnKeyMemberResult =
  | { ok: true; member: Member }
  | {
      ok: false;
      code: Extract<OwnKeyErrorCode, 'unknown-member' | 'pubkey-mismatch'>;
      reason: string;
    };

export type InspectOwnKeyResult =
  | {
      ok: true;
      mode: 'json' | 'hex';
      member: Member;
      derivedPubkey: Hex;
    }
  | {
      ok: false;
      code: Extract<
        OwnKeyErrorCode,
        'empty' | 'invalid-key' | 'missing-member' | 'member-mismatch' | 'unknown-member' | 'pubkey-mismatch'
      >;
      reason: string;
    };

export type ApplyOwnKeyApprovalResult =
  | {
      ok: true;
      nextData: StoredData;
      verify: JournalVerifyResult;
      approval: Approval;
      member: Member;
      decisionHash: Hex;
      isRecused: boolean;
    }
  | {
      ok: false;
      code: OwnKeyErrorCode;
      reason: string;
    };

export type ApplyOwnKeyRulesEndorsementResult =
  | {
      ok: true;
      nextData: StoredData;
      verify: JournalVerifyResult;
      signature: RulesSignature;
      member: Member;
    }
  | {
      ok: false;
      code: OwnKeyErrorCode;
      reason: string;
    };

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

/**
 * Exact TAZ decimal string -> canonical positive zatoshi decimal string conversion.
 * Uses pure string + BigInt arithmetic (never floating point).
 */
export function tazToZat(raw: string): TazToZatResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Enter an amount in TAZ (e.g. 0.01).' };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'Enter an amount in TAZ (e.g. 0.01).' };
  }
  if (!TAZ_AMOUNT_RE.test(trimmed)) {
    return {
      ok: false,
      error: 'Invalid TAZ amount. Use a positive decimal number with digits only (e.g. 0.01 or 1.5).',
    };
  }
  const dot = trimmed.indexOf('.');
  const wholePart = dot === -1 ? trimmed : trimmed.slice(0, dot);
  const fracPart = dot === -1 ? '' : trimmed.slice(dot + 1);
  if (fracPart.length > 8) {
    return {
      ok: false,
      error: 'Too many decimal places: TAZ supports at most 8 decimal places (1 zat = 0.00000001 TAZ).',
    };
  }
  const fracPadded = fracPart.padEnd(8, '0');
  const zat = BigInt(wholePart) * ZAT_PER_TAZ + BigInt(fracPadded);
  if (zat <= 0n) {
    return { ok: false, error: 'Amount must be greater than 0 TAZ.' };
  }
  if (zat > MAX_ZAT) {
    return { ok: false, error: 'Amount exceeds the 21,000,000 TAZ maximum.' };
  }
  return { ok: true, amountZat: zat.toString() };
}

/**
 * Exact canonical zatoshi integer string -> decimal TAZ string (pure string + BigInt, no floats).
 * Examples: '1000000' -> '0.01', '1' -> '0.00000001', '100000000' -> '1'.
 */
export function zatToTaz(amountZat: string): string {
  const trimmed = amountZat.trim();
  if (!/^\d+$/.test(trimmed)) return '';
  const zat = BigInt(trimmed);
  const whole = zat / ZAT_PER_TAZ;
  const frac = (zat % ZAT_PER_TAZ).toString().padStart(8, '0').replace(/0+$/, '');
  return frac.length > 0 ? `${whole.toString()}.${frac}` : whole.toString();
}

/**
 * Format canonical zatoshi string for primary UI display in TAZ (e.g. '0.01 TAZ').
 * Uses pure string + BigInt arithmetic (never floating point).
 */
export function formatTaz(amountZat: string): string {
  const decimal = zatToTaz(amountZat);
  return decimal.length > 0 ? `${decimal} TAZ` : `${amountZat} zat`;
}

/**
 * Compute payment memo UTF-8 byte length using core's formatPaymentMemo + fingerprintOf
 * so it automatically stays accurate across contract v1 and v2 without hard-coding prefixes.
 */
export function estimatePaymentMemoBytes(
  grantId: string,
  milestoneId: string,
  memoText: string
): number {
  const placeholderFingerprint = fingerprintOf(PLACEHOLDER_DECISION_HASH);
  const sample = formatPaymentMemo(grantId, milestoneId, placeholderFingerprint, memoText);
  return UTF8_ENCODER.encode(sample).length;
}

/**
 * Build the ZGG2 wallet memo placeholder from core (paymentMemo / formatPaymentMemo)
 * with the full 64-hex hash fingerprint (never hard-coded ZGG1 strings).
 */
export function buildMemoPlaceholder(
  params: {
    targetDecision?: Decision;
    grantId: string;
    milestoneId: string;
    fallbackText?: string;
  },
  dict: Dictionary = en
): string {
  if (params.targetDecision) {
    try {
      return paymentMemo(params.targetDecision);
    } catch {
      // fall back to formatPaymentMemo with placeholder full hash
    }
  }
  return formatPaymentMemo(
    params.grantId,
    params.milestoneId,
    fingerprintOf(PLACEHOLDER_DECISION_HASH),
    params.fallbackText ?? translate(dict, 'memo.fallbackText')
  );
}

/**
 * Explicit demo-mode detection: true iff the current rules have at least one member
 * and every member's public key matches one of the public DEMO fixture pubkeys.
 */
export function isDemoModeRules(rules: Rules | null | undefined): boolean {
  if (!rules || !Array.isArray(rules.members) || rules.members.length === 0) {
    return false;
  }
  return rules.members.every((m) => Boolean(m && typeof m.pubkey === 'string' && DEMO_PUBKEY_SET.has(m.pubkey)));
}

/** True if at least one member in rules uses a public DEMO fixture pubkey. */
export function hasAnyDemoPubkey(rules: Rules | null | undefined): boolean {
  if (!rules || !Array.isArray(rules.members)) return false;
  return rules.members.some((m) => Boolean(m && typeof m.pubkey === 'string' && DEMO_PUBKEY_SET.has(m.pubkey)));
}

/**
 * Refuse starting a new grant while the current milestone has an open payment request
 * without a recorded payment claim, including in blocked states (R6-8).
 */
export function canStartNewGrant(
  status: PayoutStatus | undefined,
  options?: {
    openRequest?: PayoutState['openRequest'];
    claim?: PayoutState['claim'];
    journal?: JournalEntry[];
  },
  dict: Dictionary = en
): CanStartNewGrantResult {
  const hasOutstandingRequest =
    status === 'request-open' ||
    Boolean(options?.openRequest && !options?.claim) ||
    Boolean(options?.journal && hasUnclaimedOpenRequest(options.journal));
  if (hasOutstandingRequest) {
    if (status === 'blocked') {
      return {
        ok: false,
        reason: translate(dict, 'startGate.blockedOpen'),
      };
    }
    return {
      ok: false,
      reason: translate(dict, 'startGate.openRequest'),
    };
  }
  return { ok: true };
}

/** Validate a "Start a new grant" form into canonical Rules using core validateRules. */
export function buildNewGrantRules(input: NewGrantInput, dict: Dictionary = en): BuildNewGrantRulesResult {
  const errors: string[] = [];
  const grantId = typeof input.grantId === 'string' ? input.grantId.trim() : '';
  const milestoneId = typeof input.milestoneId === 'string' ? input.milestoneId.trim() : '';

  if (!ID_RE.test(milestoneId)) {
    errors.push(translate(dict, 'rulesErr.milestoneId'));
  }

  const rawMembers = Array.isArray(input.members) ? input.members : [];
  if (rawMembers.length < MIN_GRANT_MEMBERS || rawMembers.length > MAX_GRANT_MEMBERS) {
    errors.push(
      translate(dict, 'rulesErr.memberCount', { min: MIN_GRANT_MEMBERS, max: MAX_GRANT_MEMBERS })
    );
  }

  let secretKeyDetected = false;
  const normalizedMembers = rawMembers.map((m) => {
    const rawPubkey = typeof m.pubkey === 'string' ? m.pubkey : '';
    if (containsSecretKeyPayload(rawPubkey)) {
      secretKeyDetected = true;
      return {
        id: typeof m.id === 'string' ? m.id.trim() : '',
        name: typeof m.name === 'string' ? m.name.trim() : '',
        pubkey: '',
      };
    }
    const parsedPubkey = parseCoordinatorPubkeyInput(rawPubkey);
    return {
      id: typeof m.id === 'string' ? m.id.trim() : '',
      name: typeof m.name === 'string' ? m.name.trim() : '',
      pubkey: parsedPubkey.ok ? parsedPubkey.pubkey : rawPubkey.trim(),
    };
  });

  if (secretKeyDetected) {
    errors.push(translate(dict, 'rulesErr.secretKeyRefused'));
  }

  const candidate: Rules = {
    version: 1,
    grantId,
    members: normalizedMembers,
    threshold: input.threshold,
    recusals: (Array.isArray(input.recusals) ? input.recusals : []).map((r) => ({
      milestoneId: typeof r.milestoneId === 'string' ? r.milestoneId.trim() : '',
      memberId: typeof r.memberId === 'string' ? r.memberId.trim() : '',
    })),
  };

  const checked = validateRules(candidate);
  if (!checked.ok) {
    for (const err of checked.errors) {
      if (secretKeyDetected && /invalid ed25519 public key/i.test(err)) continue;
      errors.push(err);
    }
  }

  if (errors.length > 0 || !checked.ok) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    rules: checked.value,
    rulesHash: rulesHash(checked.value),
    milestoneId,
  };
}

/**
 * Create a fresh StoredData containing only the new grant's first `rules-fixed` entry
 * and an empty decisions list (caller persists via CAS and then creates the first decision).
 */
export function createNewGrantData(
  input: NewGrantInput,
  at: string,
  currentStatus?: PayoutStatus,
  currentContext?: {
    openRequest?: PayoutState['openRequest'];
    claim?: PayoutState['claim'];
    journal?: JournalEntry[];
  },
  dict: Dictionary = en
): CreateNewGrantDataResult {
  const gate = canStartNewGrant(currentStatus, currentContext, dict);
  if (!gate.ok) {
    return { ok: false, errors: [gate.reason] };
  }

  const built = buildNewGrantRules(input, dict);
  if (!built.ok) {
    return { ok: false, errors: built.errors };
  }

  try {
    const journal = appendEntry([], 'rules-fixed', { rules: built.rules }, at);
    const verify = verifyJournal(journal, []);
    if (!verify.ok) {
      return {
        ok: false,
        errors: verify.errors.length > 0 ? verify.errors : ['Journal verification failed.'],
      };
    }
    const head = computeJournalHead(journal);
    return {
      ok: true,
      data: {
        journal,
        decisions: [],
        head,
      },
      rules: built.rules,
      rulesHash: built.rulesHash,
      milestoneId: built.milestoneId,
      verify,
    };
  } catch (err) {
    return {
      ok: false,
      errors: [`Failed to initialize grant journal: ${err instanceof Error ? err.message : String(err)}`],
    };
  }
}

/** Build and validate the first Decision for a grant using TAZ -> zat conversion and core validateDecision. */
export function buildFirstDecision(params: {
  rules: Rules;
  currentRulesHash: Hex;
  milestoneId: string;
  recipient: string;
  amountTaz: string;
  memo: string;
}): BuildFirstDecisionResult {
  const errors: string[] = [];

  const computedRulesHash = rulesHash(params.rules);
  if (params.currentRulesHash !== computedRulesHash) {
    errors.push('Current rulesHash does not match the active rules.');
  }

  const converted = tazToZat(params.amountTaz);
  if (!converted.ok) {
    errors.push(converted.error);
  }

  const candidate: Decision = {
    v: 1,
    grantId: params.rules.grantId,
    milestoneId: typeof params.milestoneId === 'string' ? params.milestoneId.trim() : '',
    rulesHash: params.currentRulesHash,
    network: 'test',
    recipient: typeof params.recipient === 'string' ? params.recipient.trim() : '',
    amountZat: converted.ok ? converted.amountZat : '1',
    memo: params.memo,
  };

  const checked = validateDecision(candidate, params.rules);
  if (!checked.ok) {
    for (const err of checked.errors) {
      if (!converted.ok && err.includes('amountZat')) continue;
      errors.push(err);
    }
  }

  if (errors.length > 0 || !checked.ok || !converted.ok) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    decision: checked.value,
    decisionHash: decisionHash(checked.value),
  };
}

/** Add the first decision to a newly created grant (when decisions is empty). */
export function applyAddFirstDecision(params: {
  journalOk: boolean;
  rules: Rules;
  currentRulesHash: Hex;
  milestoneId: string;
  recipient: string;
  amountTaz: string;
  memo: string;
  data: StoredData;
}): ApplyAddFirstDecisionResult {
  if (!params.journalOk) {
    return { ok: false, errors: ['Journal is invalid.'] };
  }
  if (params.data.decisions.length > 0) {
    return {
      ok: false,
      errors: ['This grant already has an initial decision. Use "Edit a copy" for later versions.'],
    };
  }

  const built = buildFirstDecision({
    rules: params.rules,
    currentRulesHash: params.currentRulesHash,
    milestoneId: params.milestoneId,
    recipient: params.recipient,
    amountTaz: params.amountTaz,
    memo: params.memo,
  });
  if (!built.ok) return built;

  const nextDecisions = [built.decision];
  const verify = verifyJournal(params.data.journal, nextDecisions);
  if (!verify.ok) {
    return {
      ok: false,
      errors: verify.errors.length > 0 ? verify.errors : ['Journal verification failed.'],
    };
  }

  return {
    ok: true,
    nextData: {
      journal: params.data.journal,
      decisions: nextDecisions,
      head: params.data.head,
    },
    decision: built.decision,
    decisionHash: built.decisionHash,
    verify,
  };
}

/**
 * R6-11: Build the post-creation notice for the first decision strictly from actual
 * journal verification status and allowed actions (never claiming members can sign when blocked/unreachable).
 */
export function formatFirstDecisionNotice(
  params: {
    decisionHash: Hex;
    amountZat: string;
    verify: JournalVerifyResult;
  },
  dict: Dictionary = en
): { tone: 'success' | 'warn' | 'info'; text: string } {
  const dShort = shortHex(params.decisionHash);
  const amountLabel = formatTaz(params.amountZat);
  const st = params.verify.state;
  const allowed = st?.allowed ?? [];
  if (!params.verify.ok || !st || st.status === 'blocked' || allowed.length === 0) {
    if (st?.verdict.status === 'unreachable') {
      const eligible = st.verdict.eligibleMembers.length;
      return {
        tone: 'warn',
        text: translate(dict, 'firstDecision.unreachable', {
          hash: dShort,
          amount: amountLabel,
          eligible,
          threshold: st.verdict.threshold,
        }),
      };
    }
    return {
      tone: 'warn',
      text: translate(dict, 'firstDecision.blocked', {
        hash: dShort,
        amount: amountLabel,
      }),
    };
  }
  if (allowed.includes('endorse-rules') || st.status === 'rules-pending') {
    return {
      tone: 'success',
      text: translate(dict, 'firstDecision.endorse', {
        hash: dShort,
        amount: amountLabel,
      }),
    };
  }
  if (allowed.includes('approve')) {
    return {
      tone: 'success',
      text: translate(dict, 'firstDecision.sign', {
        hash: dShort,
        amount: amountLabel,
      }),
    };
  }
  return {
    tone: 'info',
    text: translate(dict, 'firstDecision.status', {
      hash: dShort,
      amount: amountLabel,
      status: st.status,
    }),
  };
}

/**
 * Parse a key JSON from `zgg keygen` ({ memberId, secretKey, pubkey }) OR a raw 64-hex secret key
 * paired with a selected memberId. Never echoes raw secret input in error messages.
 * When `mode` is supplied ('json' | 'hex'), strictly enforces that format (R6-7).
 */
export function parseOwnKeyInput(params: {
  rawInput: string;
  selectedMemberId?: string;
  mode?: 'json' | 'hex';
}): ParseOwnKeyResult {
  const trimmed = typeof params.rawInput === 'string' ? params.rawInput.trim() : '';
  if (trimmed.length === 0) {
    return {
      ok: false,
      code: 'empty',
      reason:
        params.mode === 'hex'
          ? 'Paste a 64-character lowercase hex ed25519 secret key.'
          : params.mode === 'json'
            ? 'Paste key JSON from `zgg keygen` ({ memberId, secretKey, pubkey }).'
            : 'Paste key JSON from `zgg keygen` ({ memberId, secretKey, pubkey }) or a 64-hex secret key.',
    };
  }

  const expectsJson = params.mode === 'json' || (params.mode === undefined && trimmed.startsWith('{'));

  if (expectsJson) {
    if (!trimmed.startsWith('{')) {
      return {
        ok: false,
        code: 'invalid-key',
        reason:
          'Key JSON mode expects { memberId, secretKey, pubkey } from `zgg keygen`. Switch to "64-hex secret key + member" for raw hex keys.',
      };
    }

    let parsed: unknown;
    try {
      parsed = parseStrictJson(trimmed);
    } catch {
      // Never echo raw JSON contents in error messages.
      return {
        ok: false,
        code: 'invalid-key',
        reason: 'Invalid key JSON. Expected { memberId, secretKey, pubkey } from `zgg keygen`.',
      };
    }

    if (!isPlainObject(parsed) || !hasExactKeys(parsed, ['memberId', 'secretKey', 'pubkey'])) {
      return {
        ok: false,
        code: 'invalid-key',
        reason: 'Key JSON must be an object with exact keys: memberId, secretKey, pubkey.',
      };
    }

    const { memberId, secretKey, pubkey } = parsed;
    if (typeof memberId !== 'string' || !ID_RE.test(memberId)) {
      return {
        ok: false,
        code: 'invalid-key',
        reason: 'Key JSON memberId must match [a-z0-9-]{1,32}.',
      };
    }

    const selected = typeof params.selectedMemberId === 'string' ? params.selectedMemberId.trim() : '';
    if (selected.length > 0 && selected !== memberId) {
      return {
        ok: false,
        code: 'member-mismatch',
        reason: `Key JSON belongs to member "${memberId}", which does not match the selected member "${selected}".`,
      };
    }

    if (!isHex(secretKey, 32)) {
      return {
        ok: false,
        code: 'invalid-key',
        reason: 'Key JSON secretKey must be 64 lowercase hexadecimal characters.',
      };
    }
    if (!isHex(pubkey, 32)) {
      return {
        ok: false,
        code: 'invalid-key',
        reason: 'Key JSON pubkey must be 64 lowercase hexadecimal characters.',
      };
    }

    const secretKeyBytes = hexToBytes(secretKey);
    const derivedPubkey = bytesToHexLower(ed25519.getPublicKey(secretKeyBytes));
    if (derivedPubkey !== pubkey) {
      secretKeyBytes.fill(0);
      return {
        ok: false,
        code: 'invalid-key',
        reason: 'Key JSON pubkey does not match the public key derived from secretKey.',
      };
    }

    return {
      ok: true,
      mode: 'json',
      memberId,
      secretKeyBytes,
      derivedPubkey,
    };
  }

  // Raw 64-hex secret key mode (refuses JSON when hex mode is explicitly selected, R6-7)
  if (params.mode === 'hex' && trimmed.startsWith('{')) {
    return {
      ok: false,
      code: 'invalid-key',
      reason:
        'Hex mode expects a 64-character lowercase hex secret key, not JSON. Switch to "Key JSON (zgg keygen)" to paste key JSON.',
    };
  }
  if (!isHex(trimmed, 32)) {
    return {
      ok: false,
      code: 'invalid-key',
      reason:
        params.mode === 'hex'
          ? 'Enter a 64-character lowercase hex ed25519 secret key.'
          : 'Enter either key JSON from `zgg keygen` or a 64-character lowercase hex secret key.',
    };
  }

  const memberId = typeof params.selectedMemberId === 'string' ? params.selectedMemberId.trim() : '';
  if (!memberId || !ID_RE.test(memberId)) {
    return {
      ok: false,
      code: 'missing-member',
      reason: 'Select a committee member for this secret key.',
    };
  }

  const secretKeyBytes = hexToBytes(trimmed);
  const derivedPubkey = bytesToHexLower(ed25519.getPublicKey(secretKeyBytes));
  return {
    ok: true,
    mode: 'hex',
    memberId,
    secretKeyBytes,
    derivedPubkey,
  };
}

/** Verify that the derived public key equals the registered public key of memberId in currentRules. */
export function verifyOwnKeyMatchesMember(params: {
  memberId: string;
  derivedPubkey: Hex;
  currentRules: Rules;
}): VerifyOwnKeyMemberResult {
  const member = params.currentRules.members.find((m) => m.id === params.memberId);
  if (!member) {
    return {
      ok: false,
      code: 'unknown-member',
      reason: `Member "${params.memberId}" is not registered in the current rules.`,
    };
  }
  if (params.derivedPubkey !== member.pubkey) {
    return {
      ok: false,
      code: 'pubkey-mismatch',
      reason: `Derived public key (${shortHex(params.derivedPubkey)}) does not match the registered public key for "${member.id}" (${shortHex(member.pubkey)}).`,
    };
  }
  return { ok: true, member };
}

/** Inspect an in-memory own-key input against currentRules without signing or retaining secret bytes. */
export function inspectOwnKey(params: {
  rawInput: string;
  selectedMemberId?: string;
  mode?: 'json' | 'hex';
  currentRules: Rules;
}): InspectOwnKeyResult {
  const parsed = parseOwnKeyInput({
    rawInput: params.rawInput,
    selectedMemberId: params.selectedMemberId,
    mode: params.mode,
  });
  if (!parsed.ok) return parsed;
  try {
    const matched = verifyOwnKeyMatchesMember({
      memberId: parsed.memberId,
      derivedPubkey: parsed.derivedPubkey,
      currentRules: params.currentRules,
    });
    if (!matched.ok) return matched;
    return {
      ok: true,
      mode: parsed.mode,
      member: matched.member,
      derivedPubkey: parsed.derivedPubkey,
    };
  } finally {
    parsed.secretKeyBytes.fill(0);
  }
}

/**
 * Sign the selected decision using a key held only in memory, applying the same checks
 * as DEMO sign buttons and external approvals, and returning the next StoredData
 * (never touching storage itself).
 */
export function applyOwnKeyApproval(params: {
  rawInput: string;
  selectedMemberId?: string;
  mode?: 'json' | 'hex';
  journalOk: boolean;
  allowed?: readonly PayoutAction[];
  currentRules: Rules;
  currentRulesHash: Hex;
  decision?: Decision;
  data: StoredData;
  at: string;
}): ApplyOwnKeyApprovalResult {
  const signGate = canSignSelectedDecision({
    journalOk: params.journalOk,
    allowed: params.allowed,
    decision: params.decision,
    currentRulesHash: params.currentRulesHash,
  });
  if (!signGate.ok || !params.decision) {
    return {
      ok: false,
      code: 'not-allowed',
      reason: signGate.ok ? 'No decision is selected.' : signGate.reason,
    };
  }

  const parsed = parseOwnKeyInput({
    rawInput: params.rawInput,
    selectedMemberId: params.selectedMemberId,
    mode: params.mode,
  });
  if (!parsed.ok) return parsed;

  try {
    const matched = verifyOwnKeyMatchesMember({
      memberId: parsed.memberId,
      derivedPubkey: parsed.derivedPubkey,
      currentRules: params.currentRules,
    });
    if (!matched.ok) return matched;

    const dHash = decisionHash(params.decision);
    // M5: refuse another identical approval when this member already has a
    // recorded vote (counted OR recused) for the selected decision.
    const recorded = hasRecordedApprovalInCurrentPeriod({
      journal: params.data.journal,
      decisions: params.data.decisions,
      currentRules: params.currentRules,
      memberId: matched.member.id,
      decisionHash: dHash,
    });
    if (recorded) {
      return {
        ok: false,
        code: 'duplicate',
        reason: `Duplicate approval refused: "${matched.member.id}" already has a ${recorded} vote for decision ${shortHex(dHash)} in the current rules period.`,
      };
    }

    const approval = signDecision(dHash, matched.member.id, parsed.secretKeyBytes);
    if (!verifyApproval(approval, params.currentRules)) {
      return {
        ok: false,
        code: 'invalid-signature',
        reason: `Refused to sign: generated signature did not verify against registered public key for "${matched.member.id}".`,
      };
    }

    const nextJournal = appendEntry(params.data.journal, 'approval', approval, params.at);
    const verify = verifyJournal(nextJournal, params.data.decisions);
    if (!verify.ok) {
      return {
        ok: false,
        code: 'journal-error',
        reason: `Approval rejected by journal verification: ${verify.errors.join('; ')}`,
      };
    }

    const head = computeJournalHead(nextJournal);
    const isRecused = params.currentRules.recusals.some(
      (r) => r.milestoneId === params.decision!.milestoneId && r.memberId === matched.member.id
    );

    return {
      ok: true,
      nextData: {
        journal: nextJournal,
        decisions: params.data.decisions,
        head,
      },
      verify,
      approval,
      member: matched.member,
      decisionHash: dHash,
      isRecused,
    };
  } catch (err) {
    return {
      ok: false,
      code: 'journal-error',
      reason: `Failed to sign with key: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    parsed.secretKeyBytes.fill(0);
  }
}

/**
 * Endorse the current rules using an in-memory key (core signRules + verifyRulesSignature +
 * verifyJournal), never touching storage or echoing secret bytes.
 */
export function applyOwnKeyRulesEndorsement(params: {
  rawInput: string;
  selectedMemberId?: string;
  mode?: 'json' | 'hex';
  journalOk: boolean;
  allowed?: readonly PayoutAction[];
  currentRules: Rules;
  currentRulesHash: Hex;
  data: StoredData;
  at: string;
}): ApplyOwnKeyRulesEndorsementResult {
  const endorseGate = canEndorseCurrentRules({
    journalOk: params.journalOk,
    allowed: params.allowed,
    currentRulesHash: params.currentRulesHash,
  });
  if (!endorseGate.ok) {
    return { ok: false, code: 'not-allowed', reason: endorseGate.reason };
  }

  const parsed = parseOwnKeyInput({
    rawInput: params.rawInput,
    selectedMemberId: params.selectedMemberId,
    mode: params.mode,
  });
  if (!parsed.ok) return parsed;

  try {
    const matched = verifyOwnKeyMatchesMember({
      memberId: parsed.memberId,
      derivedPubkey: parsed.derivedPubkey,
      currentRules: params.currentRules,
    });
    if (!matched.ok) return matched;

    const currentEndorsements = getCurrentPeriodEndorsements(
      params.data.journal,
      params.currentRules
    );
    if (currentEndorsements.endorsedMemberIds.includes(matched.member.id)) {
      return {
        ok: false,
        code: 'duplicate',
        reason: `Duplicate rules endorsement refused: "${matched.member.id}" has already endorsed rules ${shortHex(params.currentRulesHash)} in the current period.`,
      };
    }

    const signature = signRules(params.currentRulesHash, matched.member.id, parsed.secretKeyBytes);
    if (!verifyRulesSignature(signature, params.currentRules)) {
      return {
        ok: false,
        code: 'invalid-signature',
        reason: `Refused to endorse rules: generated signature did not verify against registered public key for "${matched.member.id}".`,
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
      member: matched.member,
    };
  } catch (err) {
    return {
      ok: false,
      code: 'journal-error',
      reason: `Failed to endorse rules with key: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    parsed.secretKeyBytes.fill(0);
  }
}
