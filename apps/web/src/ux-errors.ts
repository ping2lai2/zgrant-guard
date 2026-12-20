import { MAX_MEMO_BYTES, fingerprintOf, formatPaymentMemo } from './core.ts';
import type { Hex, WalletMemoResult } from './core.ts';
import type {
  ExternalApprovalErrorCode,
  ExternalRulesSignatureErrorCode,
} from './real-mode.ts';
import type { OwnKeyErrorCode } from './grant-flow.ts';

export interface ReadableError {
  message: string;
  technical: string;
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
  technicalDetail: string
): ReadableError {
  switch (kind) {
    case 'invalid-utf8':
      return {
        message:
          'This file is not valid UTF-8 text — choose a bundle.json exported by ZGrant Guard or re-export it.',
        technical: `code: import.invalid-utf8 · ${technicalDetail}`,
      };
    case 'corrupt-bundle':
      return {
        message:
          'This file is not a valid ZGrant Guard bundle or has been corrupted — export a fresh bundle.json or check it with zgg verify.',
        technical: `code: import.corrupt-bundle (exit 2) · ${technicalDetail}`,
      };
    case 'head-mismatch':
      return {
        message:
          'This bundle appears truncated or edited (its saved head does not match the last journal entry) — import an unmodified bundle.json.',
        technical: `code: import.head-mismatch · ${technicalDetail}`,
      };
    case 'invalid-journal':
      return {
        message:
          'The journal inside this bundle failed structural verification — check the file with zgg verify or export a new bundle.',
        technical: `code: import.invalid-journal · ${technicalDetail}`,
      };
    case 'local-corrupt':
      return {
        message:
          'Cannot import while local browser storage is corrupted — click Reset demo first, then import the file again.',
        technical: `code: import.local-corrupt · ${technicalDetail}`,
      };
    case 'local-closed':
      return {
        message:
          'This milestone is already closed and cannot be overwritten — use Reset demo or Start a new grant to work on another bundle.',
        technical: `code: import.local-closed · ${technicalDetail}`,
      };
    case 'not-extension':
      return {
        message:
          'This file is not an extension of your local journal — import a newer export from this journal, or use Edit a copy or Reset demo.',
        technical: `code: import.not-extension · ${technicalDetail}`,
      };
    case 'requires-confirmation':
      return {
        message:
          'This file does not include your local rules endorsements — export bundle.json first, then confirm replacement if you want to discard them.',
        technical: `code: import.endorsements-discard · ${technicalDetail}`,
      };
    case 'read-failed':
      return {
        message: 'Could not read the selected file — try choosing the bundle.json file again.',
        technical: `code: import.read-failed · ${technicalDetail}`,
      };
    default:
      return {
        message:
          'Could not import this file — make sure it is a valid bundle.json exported by ZGrant Guard.',
        technical: `code: import.unexpected · ${technicalDetail}`,
      };
  }
}

/**
 * UX-4: Map external Approval / RulesSignature paste error codes to human guidance + technical code.
 */
export function formatExternalSignatureError(params: {
  kind: 'rules-signature' | 'approval' | 'unknown';
  code: ExternalRulesSignatureErrorCode | ExternalApprovalErrorCode;
  reason: string;
}): ReadableError {
  const prefix = params.kind === 'rules-signature' ? 'rules-sig' : params.kind === 'approval' ? 'approval' : 'sig';
  const tech = `code: ${prefix}.${params.code} · ${params.reason}`;

  switch (params.code) {
    case 'empty':
      return {
        message:
          'Nothing was pasted — copy the JSON output from zgg sign or zgg sign-rules and paste it here.',
        technical: tech,
      };
    case 'invalid-json':
      return {
        message:
          'That text is not valid JSON — paste only the { ... } block printed by zgg sign or zgg sign-rules.',
        technical: tech,
      };
    case 'invalid-shape':
      return {
        message:
          'Missing or unexpected JSON fields — paste { memberId, decisionHash, sig } from zgg sign or { memberId, rulesHash, sig } from zgg sign-rules.',
        technical: tech,
      };
    case 'not-allowed':
      if (params.kind === 'approval' && /rules await/i.test(params.reason)) {
        return {
          message:
            'Committee rules are not endorsed yet — paste a RulesSignature JSON from zgg sign-rules first.',
          technical: tech,
        };
      }
      if (params.kind === 'rules-signature' && /already endorsed/i.test(params.reason)) {
        return {
          message:
            'Rules are already endorsed — paste a decision Approval JSON from zgg sign instead.',
          technical: tech,
        };
      }
      return {
        message:
          'Signatures cannot be added in the current state — check the Next step line above.',
        technical: tech,
      };
    case 'foreign-rules':
      return {
        message:
          'This rules signature is for a different rules version — ask the member to re-run zgg sign-rules on the current rules.',
        technical: tech,
      };
    case 'unknown-member':
      return {
        message:
          'That member ID is not listed in the current committee — check the member ID in the active rules.',
        technical: tech,
      };
    case 'unknown-decision':
      return {
        message:
          'This approval is for a decision that is not in this bundle — import the matching bundle or create the exact decision first.',
        technical: tech,
      };
    case 'stale-rules':
      return {
        message:
          'This approval targets an older rules version — click Edit a copy to create a decision under the current rules, then re-sign.',
        technical: tech,
      };
    case 'invalid-signature':
      return {
        message:
          'The signature does not verify against this member’s registered public key — check that they signed with the right key and file.',
        technical: tech,
      };
    case 'duplicate':
      return {
        message:
          'This member’s signature is already counted — ask another committee member to sign.',
        technical: tech,
      };
    case 'journal-error':
      return {
        message:
          'Could not record this signature in the journal — check the technical details or reload the page.',
        technical: tech,
      };
  }
}

/**
 * UX-4: Map Sign-with-my-key errors to human guidance + technical code (never echoing secret input).
 */
export function formatOwnKeyError(code: OwnKeyErrorCode, reason: string): ReadableError {
  const tech = `code: own-key.${code} · ${reason}`;
  switch (code) {
    case 'empty':
      return {
        message: 'Paste your key first before signing.',
        technical: tech,
      };
    case 'invalid-key':
      return {
        message:
          'Key format does not match the selected mode — check whether you selected Key JSON or 64-hex secret key.',
        technical: tech,
      };
    case 'missing-member':
      return {
        message: 'Select which committee member owns this 64-hex secret key.',
        technical: tech,
      };
    case 'member-mismatch':
      return {
        message:
          'This key belongs to a different member than the one selected — choose the matching member or clear the key field.',
        technical: tech,
      };
    case 'unknown-member':
      return {
        message: 'This key’s member ID is not registered in the current committee rules.',
        technical: tech,
      };
    case 'pubkey-mismatch':
      return {
        message:
          'This secret key does not match the member’s registered public key — verify you pasted the right key.',
        technical: tech,
      };
    case 'duplicate':
      return {
        message: 'This member has already signed — ask a different committee member to sign.',
        technical: tech,
      };
    case 'not-allowed':
      return {
        message: 'Signing is not available in the current state — check the Next step line above.',
        technical: tech,
      };
    case 'invalid-signature':
    case 'journal-error':
      return {
        message: 'Could not save the signature to the journal — check the technical details below.',
        technical: tech,
      };
  }
}

/** UX-4: Map txid validation errors to human guidance + technical code. */
export function formatTxidError(rawError: string): ReadableError {
  if (/Enter a txid/i.test(rawError)) {
    return {
      message:
        'Enter a transaction ID before marking as sent — paste a 64-character testnet txid, or tick "demo txid" if no real payment was made.',
      technical: `code: txid.empty · ${rawError}`,
    };
  }
  if (/at most \d+ characters/i.test(rawError)) {
    return {
      message: 'Demo txid is too long — use a shorter identifier (up to 128 characters).',
      technical: `code: txid.demo-too-long · ${rawError}`,
    };
  }
  if (/64 hexadecimal/i.test(rawError)) {
    return {
      message:
        'Not a valid 64-character Zcash txid — paste 64 hex characters (0–9, a–f), or tick "demo txid" for a simulated demo payment.',
      technical: `code: txid.invalid-format · ${rawError}`,
    };
  }
  return {
    message: 'Could not record this transaction ID — check the value and try again.',
    technical: `code: txid.rejected · ${rawError}`,
  };
}

/** UX-4: Map WalletMemoResult (non-match states) to human guidance + technical code. */
export function formatMemoCheckFeedback(
  result: WalletMemoResult,
  expectedDecisionHash?: Hex
): { title: string; guidance: string; technical: string } {
  switch (result.status) {
    case 'matches':
      return {
        title: 'Memo matches the approved decision',
        guidance:
          'Note: this does not prove that funds were received. Confirm the txid, amount, and confirmations directly in the recipient’s wallet.',
        technical: `code: memo.matches · d=${result.header?.fingerprint ?? expectedDecisionHash ?? '—'}`,
      };
    case 'fingerprint-mismatch':
      return {
        title: 'This memo belongs to a different decision',
        guidance:
          'Check that the wallet paid the approved payment request for this milestone and did not use an edited copy or another grant.',
        technical: `code: memo.fingerprint-mismatch · expected=${expectedDecisionHash ? fingerprintOf(expectedDecisionHash) : '—'} · got=${result.header?.fingerprint ?? '—'}`,
      };
    case 'text-mismatch':
      return {
        title: 'Decision ID matches, but the memo text was changed',
        guidance:
          'The ZGG2 fingerprint matches this decision, but the text below line 1 differs. Confirm the discrepancy with the treasurer.',
        technical: `code: memo.text-mismatch · d=${result.header?.fingerprint ?? '—'}`,
      };
    case 'malformed':
      return {
        title: 'No valid ZGrant Guard header found in this memo',
        guidance:
          'Copy the entire memo from the recipient’s wallet, including line 1 starting with ZGG2;g=… (older ZGG1 memos are not accepted).',
        technical: `code: memo.malformed · expected=${formatPaymentMemo('<grant>', '<milestone>', '<64-hex-decisionHash>', '').trimEnd()}`,
      };
  }
}

/** UX-4: Map validateDecision / edit-copy validation errors to human guidance + technical code. */
export function formatDecisionValidationError(rawError: string): ReadableError {
  if (/recipient must be a testnet unified address/i.test(rawError)) {
    return {
      message:
        'Recipient must be a Zcash testnet Unified Address (utest1…) with an Orchard receiver — mainnet, Sapling-only, transparent, and TEX addresses are refused.',
      technical: `code: decision.invalid-recipient · ${rawError}`,
    };
  }
  if (/amountZat/i.test(rawError) || /Invalid TAZ amount/i.test(rawError) || /decimal places/i.test(rawError) || /greater than 0/i.test(rawError) || /21,000,000/i.test(rawError)) {
    return {
      message:
        'Amount is invalid — enter a positive zatoshi/TAZ amount within the 21,000,000 TAZ limit (no leading zeros or symbols).',
      technical: `code: decision.invalid-amount · ${rawError}`,
    };
  }
  if (/payment memo exceeds/i.test(rawError)) {
    return {
      message: `Memo is too long — shorten the text so the full ZGG2 header + memo stays within ${MAX_MEMO_BYTES} UTF-8 bytes.`,
      technical: `code: decision.memo-too-long · ${rawError}`,
    };
  }
  if (/invalid milestoneId/i.test(rawError)) {
    return {
      message: 'Milestone ID must use only lowercase letters, numbers, and hyphens (1–32 chars, e.g. m1).',
      technical: `code: decision.invalid-milestone · ${rawError}`,
    };
  }
  if (/grantId/i.test(rawError)) {
    return {
      message: 'Grant ID does not match the active rules — reset the form or start a new grant.',
      technical: `code: decision.invalid-grant · ${rawError}`,
    };
  }
  if (/rulesHash/i.test(rawError)) {
    return {
      message: 'Rules reference is invalid — cancel and click Edit a copy again to bind to the current rules.',
      technical: `code: decision.invalid-rules-hash · ${rawError}`,
    };
  }
  return {
    message: 'Could not validate this decision — check recipient, amount, and memo.',
    technical: `code: decision.invalid · ${rawError}`,
  };
}
