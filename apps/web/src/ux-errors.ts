import { MAX_MEMO_BYTES, fingerprintOf, formatPaymentMemo } from './core.ts';
import type { Hex, PayoutStatus, WalletMemoResult } from './core.ts';
import type {
  ExternalApprovalErrorCode,
  ExternalRulesSignatureErrorCode,
} from './real-mode.ts';
import type { OwnKeyErrorCode } from './grant-flow.ts';
import { en } from './i18n/en.ts';
import type { Dictionary, Key } from './i18n/en.ts';
import { translate } from './i18n/index.ts';
import type { I18nArgs } from './i18n/index.ts';

export interface ReadableError {
  message: string;
  technical: string;
}

/**
 * R8-4: Language-independent error descriptor stored in React state and
 * resolved against the active dictionary at render time so visible errors
 * immediately re-translate when the user switches languages.
 */
export type ErrorDescriptor =
  | {
      kind: 'external-sig';
      sigKind: 'rules-signature' | 'approval' | 'unknown';
      code: ExternalRulesSignatureErrorCode | ExternalApprovalErrorCode;
      reason: string;
    }
  | { kind: 'own-key'; code: OwnKeyErrorCode; reason: string }
  | { kind: 'import'; importKind: ImportErrorKind; detail: string; localStatus?: PayoutStatus }
  | {
      kind: 'demo-endorse';
      code:
        | 'demo-disabled'
        | 'not-allowed'
        | 'unknown-member'
        | 'key-mismatch'
        | 'duplicate'
        | 'invalid-signature'
        | 'journal-error';
      reason: string;
    }
  | { kind: 'txid'; rawError: string }
  | { kind: 'taz'; rawError: string }
  | { kind: 'decision'; rawError: string }
  | { kind: 'rules'; rawError: string }
  | { kind: 'i18n'; key: Key; args?: I18nArgs; technical?: string }
  | { kind: 'raw'; message: string; technical?: string };

export function resolveErrorDescriptor(
  desc: ErrorDescriptor,
  dict: Dictionary = en
): ReadableError {
  switch (desc.kind) {
    case 'external-sig':
      return formatExternalSignatureError(
        { kind: desc.sigKind, code: desc.code, reason: desc.reason },
        dict
      );
    case 'own-key':
      return formatOwnKeyError(desc.code, desc.reason, dict);
    case 'import':
      return formatImportError(desc.importKind, desc.detail, dict, {
        localStatus: desc.localStatus,
      });
    case 'demo-endorse':
      return formatDemoEndorsementError(desc.code, desc.reason, dict);
    case 'txid':
      return formatTxidError(desc.rawError, dict);
    case 'taz':
      return formatTazError(desc.rawError, dict);
    case 'decision':
      return formatDecisionValidationError(desc.rawError, dict);
    case 'rules':
      return formatRulesValidationError(desc.rawError, dict);
    case 'i18n':
      return {
        message: translate(dict, desc.key, desc.args),
        technical: desc.technical ?? '',
      };
    case 'raw':
      return {
        message: desc.message,
        technical: desc.technical ?? '',
      };
  }
}

export type ImportErrorKind =
  | 'read-failed'
  | 'invalid-utf8'
  | 'corrupt-bundle'
  | 'head-mismatch'
  | 'invalid-journal'
  | 'local-corrupt'
  | 'local-closed'
  | 'not-extension'
  | 'requires-confirmation'
  | 'unexpected';

/**
 * UX-4: Map bundle import errors to a short human message + clear next step,
 * keeping the technical code/detail in a small secondary line.
 */
export function formatImportError(
  kind: ImportErrorKind,
  technicalDetail: string,
  dict: Dictionary = en,
  options?: { localStatus?: PayoutStatus }
): ReadableError {
  switch (kind) {
    case 'invalid-utf8':
      return {
        message: translate(dict, 'importErr.invalidUtf8'),
        technical: `code: import.invalid-utf8 · ${technicalDetail}`,
      };
    case 'corrupt-bundle':
      return {
        message: translate(dict, 'importErr.corruptBundle'),
        technical: `code: import.corrupt-bundle (exit 2) · ${technicalDetail}`,
      };
    case 'head-mismatch':
      return {
        message: translate(dict, 'importErr.headMismatch'),
        technical: `code: import.head-mismatch · ${technicalDetail}`,
      };
    case 'invalid-journal':
      return {
        message: translate(dict, 'importErr.invalidJournal'),
        technical: `code: import.invalid-journal · ${technicalDetail}`,
      };
    case 'local-corrupt':
      return {
        message: translate(dict, 'importErr.localCorrupt'),
        technical: `code: import.local-corrupt · ${technicalDetail}`,
      };
    case 'local-closed':
      return {
        message: translate(dict, 'importErr.localClosed'),
        technical: `code: import.local-closed · ${technicalDetail}`,
      };
    case 'not-extension':
      // R7-6 / R8-2: while a payment request is open or sent-claimed, only a strict extension
      // can be imported — never recommend the disabled "Edit a copy" or cancel-request after claim.
      if (options?.localStatus === 'sent-claimed') {
        return {
          message: translate(dict, 'importErr.notExtensionSentClaimed'),
          technical: `code: import.not-extension · ${technicalDetail}`,
        };
      }
      if (options?.localStatus === 'request-open') {
        return {
          message: translate(dict, 'importErr.notExtensionRequest'),
          technical: `code: import.not-extension · ${technicalDetail}`,
        };
      }
      return {
        message: translate(dict, 'importErr.notExtension'),
        technical: `code: import.not-extension · ${technicalDetail}`,
      };
    case 'requires-confirmation':
      return {
        message: translate(dict, 'importErr.requiresConfirmation'),
        technical: `code: import.endorsements-discard · ${technicalDetail}`,
      };
    case 'read-failed':
      return {
        message: translate(dict, 'importErr.readFailed'),
        technical: `code: import.read-failed · ${technicalDetail}`,
      };
    default:
      return {
        message: translate(dict, 'importErr.unexpected'),
        technical: `code: import.unexpected · ${technicalDetail}`,
      };
  }
}

/**
 * UX-4: Map external Approval / RulesSignature paste error codes to human guidance + technical code.
 */
export function formatExternalSignatureError(
  params: {
    kind: 'rules-signature' | 'approval' | 'unknown';
    code: ExternalRulesSignatureErrorCode | ExternalApprovalErrorCode;
    reason: string;
  },
  dict: Dictionary = en
): ReadableError {
  const prefix = params.kind === 'rules-signature' ? 'rules-sig' : params.kind === 'approval' ? 'approval' : 'sig';
  const tech = `code: ${prefix}.${params.code} · ${params.reason}`;

  switch (params.code) {
    case 'empty':
      return {
        message: translate(dict, 'extSigErr.empty'),
        technical: tech,
      };
    case 'invalid-json':
      return {
        message: translate(dict, 'extSigErr.invalidJson'),
        technical: tech,
      };
    case 'invalid-shape':
      return {
        message: translate(dict, 'extSigErr.invalidShape'),
        technical: tech,
      };
    case 'not-allowed':
      if (params.kind === 'approval' && /rules await/i.test(params.reason)) {
        return {
          message: translate(dict, 'extSigErr.rulesNotEndorsed'),
          technical: tech,
        };
      }
      if (params.kind === 'rules-signature' && /already endorsed/i.test(params.reason)) {
        return {
          message: translate(dict, 'extSigErr.alreadyEndorsed'),
          technical: tech,
        };
      }
      return {
        message: translate(dict, 'extSigErr.notAllowed'),
        technical: tech,
      };
    case 'foreign-rules':
      return {
        message: translate(dict, 'extSigErr.foreignRules'),
        technical: tech,
      };
    case 'unknown-member':
      return {
        message: translate(dict, 'extSigErr.unknownMember'),
        technical: tech,
      };
    case 'unknown-decision':
      return {
        message: translate(dict, 'extSigErr.unknownDecision'),
        technical: tech,
      };
    case 'stale-rules':
      return {
        message: translate(dict, 'extSigErr.staleRules'),
        technical: tech,
      };
    case 'invalid-signature':
      return {
        message: translate(dict, 'extSigErr.invalidSignature'),
        technical: tech,
      };
    case 'duplicate':
      return {
        message: translate(dict, 'extSigErr.duplicate'),
        technical: tech,
      };
    case 'journal-error':
      return {
        message: translate(dict, 'extSigErr.journalError'),
        technical: tech,
      };
  }
}

/**
 * UX-4: Map Sign-with-my-key errors to human guidance + technical code (never echoing secret input).
 */
export function formatOwnKeyError(
  code: OwnKeyErrorCode,
  reason: string,
  dict: Dictionary = en
): ReadableError {
  const tech = `code: own-key.${code} · ${reason}`;
  switch (code) {
    case 'empty':
      return {
        message: translate(dict, 'ownKeyErr.empty'),
        technical: tech,
      };
    case 'invalid-key':
      return {
        message: translate(dict, 'ownKeyErr.invalidKey'),
        technical: tech,
      };
    case 'missing-member':
      return {
        message: translate(dict, 'ownKeyErr.missingMember'),
        technical: tech,
      };
    case 'member-mismatch':
      return {
        message: translate(dict, 'ownKeyErr.memberMismatch'),
        technical: tech,
      };
    case 'unknown-member':
      return {
        message: translate(dict, 'ownKeyErr.unknownMember'),
        technical: tech,
      };
    case 'pubkey-mismatch':
      return {
        message: translate(dict, 'ownKeyErr.pubkeyMismatch'),
        technical: tech,
      };
    case 'duplicate':
      return {
        message: translate(dict, 'ownKeyErr.duplicate'),
        technical: tech,
      };
    case 'not-allowed':
      return {
        message: translate(dict, 'ownKeyErr.notAllowed'),
        technical: tech,
      };
    case 'invalid-signature':
    case 'journal-error':
      return {
        message: translate(dict, 'ownKeyErr.saveFailed'),
        technical: tech,
      };
  }
}

/**
 * Map the in-memory key inspection reason (shown directly in the key status bar)
 * to a translated message; the technical reason stays as-is.
 */
export function formatOwnKeyInspectionError(
  code: OwnKeyErrorCode,
  reason: string,
  dict: Dictionary = en
): ReadableError {
  const tech = `code: own-key-inspect.${code} · ${reason}`;
  switch (code) {
    case 'empty':
      return { message: translate(dict, 'ownKeyErr.empty'), technical: tech };
    case 'invalid-key':
      return { message: translate(dict, 'ownKeyErr.invalidKey'), technical: tech };
    case 'missing-member':
      return { message: translate(dict, 'ownKeyErr.missingMember'), technical: tech };
    case 'member-mismatch':
      return { message: translate(dict, 'ownKeyErr.memberMismatch'), technical: tech };
    case 'unknown-member':
      return { message: translate(dict, 'ownKeyErr.unknownMember'), technical: tech };
    case 'pubkey-mismatch':
      return { message: translate(dict, 'ownKeyErr.pubkeyMismatch'), technical: tech };
    default:
      return { message: translate(dict, 'ownKeyInspect.generic'), technical: tech };
  }
}

/**
 * Map DEMO rules-endorsement failures (applyDemoRulesEndorsement codes) to a
 * translated notice; the technical reason stays as-is in the code line.
 */
export function formatDemoEndorsementError(
  code:
    | 'demo-disabled'
    | 'not-allowed'
    | 'unknown-member'
    | 'key-mismatch'
    | 'duplicate'
    | 'invalid-signature'
    | 'journal-error',
  reason: string,
  dict: Dictionary = en
): ReadableError {
  const tech = `code: demo-endorse.${code} · ${reason}`;
  switch (code) {
    case 'demo-disabled':
      return { message: translate(dict, 'demoEndorseErr.demoDisabled'), technical: tech };
    case 'key-mismatch':
    case 'unknown-member':
      return { message: translate(dict, 'demoEndorseErr.keyMismatch'), technical: tech };
    case 'duplicate':
      return { message: translate(dict, 'demoEndorseErr.duplicate'), technical: tech };
    case 'not-allowed':
      return { message: translate(dict, 'demoEndorseErr.notAllowed'), technical: tech };
    default:
      return { message: translate(dict, 'demoEndorseErr.generic'), technical: tech };
  }
}

/** UX-4: Map txid validation errors to human guidance + technical code. */
export function formatTxidError(rawError: string, dict: Dictionary = en): ReadableError {
  if (/Enter a txid/i.test(rawError)) {
    return {
      message: translate(dict, 'txidErr.empty'),
      technical: `code: txid.empty · ${rawError}`,
    };
  }
  if (/at most \d+ characters/i.test(rawError)) {
    return {
      message: translate(dict, 'txidErr.demoTooLong'),
      technical: `code: txid.demo-too-long · ${rawError}`,
    };
  }
  if (/64 hexadecimal/i.test(rawError)) {
    return {
      message: translate(dict, 'txidErr.invalid'),
      technical: `code: txid.invalid-format · ${rawError}`,
    };
  }
  return {
    message: translate(dict, 'txidErr.rejected'),
    technical: `code: txid.rejected · ${rawError}`,
  };
}

/** Map tazToZat conversion errors (shown under the Amount field) to a translated message. */
export function formatTazError(rawError: string, dict: Dictionary = en): ReadableError {
  const tech = `code: amount.invalid · ${rawError}`;
  if (/decimal places/i.test(rawError)) {
    return { message: translate(dict, 'tazErr.decimals'), technical: tech };
  }
  if (/greater than 0/i.test(rawError)) {
    return { message: translate(dict, 'tazErr.zero'), technical: tech };
  }
  if (/21,000,000/i.test(rawError)) {
    return { message: translate(dict, 'tazErr.max'), technical: tech };
  }
  if (/Invalid TAZ amount/i.test(rawError)) {
    return { message: translate(dict, 'tazErr.invalid'), technical: tech };
  }
  return { message: translate(dict, 'tazErr.empty'), technical: tech };
}

/**
 * Map core validateRules / buildNewGrantRules errors (shown in the new-grant
 * wizard) to translated human messages; unmapped technical errors stay as-is.
 */
export function formatRulesValidationError(rawError: string, dict: Dictionary = en): ReadableError {
  const tech = `code: rules.invalid · ${rawError}`;
  if (/secretKey|secret key/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.secretKeyRefused'), technical: tech };
  }
  if (/recusals must be an array|not an object/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.generic'), technical: tech };
  }
  if (/recusal.*milestoneId|milestoneId.*invalid|recusals.*milestoneId/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.recusalMilestone'), technical: tech };
  }
  if (/unknown memberId/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.recusalMember'), technical: tech };
  }
  if (/duplicate recusal/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.duplicateRecusal'), technical: tech };
  }
  if (/invalid milestoneId|Milestone ID must match/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.milestoneId'), technical: tech };
  }
  if (/invalid grantId/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.grantId'), technical: tech };
  }
  // R8-3: map duplicate member ID to the localized member ID explanation, retaining the 1-based row number.
  if (/duplicate id/i.test(rawError)) {
    const rowMatch = rawError.match(/members\[(\d+)\]/);
    const detail = translate(dict, 'rulesErr.memberId');
    const message = rowMatch
      ? translate(dict, 'rulesErr.memberRowPrefix', {
          row: Number(rowMatch[1]) + 1,
          detail,
        })
      : detail;
    return { message, technical: tech };
  }
  if (/invalid id/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.memberId'), technical: tech };
  }
  if (/invalid name/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.memberName'), technical: tech };
  }
  if (/duplicate public key/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.duplicatePubkey'), technical: tech };
  }
  if (/invalid ed25519 public key/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.pubkey'), technical: tech };
  }
  if (/threshold must be an integer/i.test(rawError)) {
    return { message: translate(dict, 'rulesErr.threshold'), technical: tech };
  }
  if (/members must be an array|must have between/i.test(rawError)) {
    return {
      message: translate(dict, 'rulesErr.memberCount', { min: 1, max: 7 }),
      technical: tech,
    };
  }
  return { message: rawError, technical: tech };
}

/** UX-4: Map WalletMemoResult (non-match states) to human guidance + technical code. */
export function formatMemoCheckFeedback(
  result: WalletMemoResult,
  expectedDecisionHash?: Hex,
  dict: Dictionary = en
): { title: string; guidance: string; technical: string } {
  switch (result.status) {
    case 'matches':
      return {
        title: translate(dict, 'verify.matchesTitle'),
        guidance: translate(dict, 'verify.matchesGuidance'),
        technical: `code: memo.matches · d=${result.header?.fingerprint ?? expectedDecisionHash ?? '—'}`,
      };
    case 'fingerprint-mismatch':
      return {
        title: translate(dict, 'verify.fingerprintMismatchTitle'),
        guidance: translate(dict, 'verify.fingerprintMismatchGuidance'),
        technical: `code: memo.fingerprint-mismatch · expected=${expectedDecisionHash ? fingerprintOf(expectedDecisionHash) : '—'} · got=${result.header?.fingerprint ?? '—'}`,
      };
    case 'text-mismatch':
      return {
        title: translate(dict, 'verify.textMismatchTitle'),
        guidance: translate(dict, 'verify.textMismatchGuidance'),
        technical: `code: memo.text-mismatch · d=${result.header?.fingerprint ?? '—'}`,
      };
    case 'malformed':
      return {
        title: translate(dict, 'verify.malformedTitle'),
        guidance: translate(dict, 'verify.malformedGuidance'),
        technical: `code: memo.malformed · expected=${formatPaymentMemo('<grant>', '<milestone>', '<64-hex-decisionHash>', '').trimEnd()}`,
      };
  }
}

/** UX-4: Map validateDecision / edit-copy validation errors to human guidance + technical code. */
export function formatDecisionValidationError(rawError: string, dict: Dictionary = en): ReadableError {
  if (/recipient must be a testnet unified address/i.test(rawError)) {
    return {
      message: translate(dict, 'decisionErr.invalidRecipient'),
      technical: `code: decision.invalid-recipient · ${rawError}`,
    };
  }
  if (/amountZat/i.test(rawError) || /Invalid TAZ amount/i.test(rawError) || /decimal places/i.test(rawError) || /greater than 0/i.test(rawError) || /21,000,000/i.test(rawError)) {
    return {
      message: translate(dict, 'decisionErr.invalidAmount'),
      technical: `code: decision.invalid-amount · ${rawError}`,
    };
  }
  if (/payment memo exceeds/i.test(rawError)) {
    return {
      message: translate(dict, 'decisionErr.memoTooLong', { max: MAX_MEMO_BYTES }),
      technical: `code: decision.memo-too-long · ${rawError}`,
    };
  }
  if (/invalid milestoneId/i.test(rawError)) {
    return {
      message: translate(dict, 'decisionErr.invalidMilestone'),
      technical: `code: decision.invalid-milestone · ${rawError}`,
    };
  }
  if (/grantId/i.test(rawError)) {
    return {
      message: translate(dict, 'decisionErr.invalidGrant'),
      technical: `code: decision.invalid-grant · ${rawError}`,
    };
  }
  if (/rulesHash/i.test(rawError)) {
    return {
      message: translate(dict, 'decisionErr.invalidRulesHash'),
      technical: `code: decision.invalid-rules-hash · ${rawError}`,
    };
  }
  return {
    message: translate(dict, 'decisionErr.generic'),
    technical: `code: decision.invalid · ${rawError}`,
  };
}
