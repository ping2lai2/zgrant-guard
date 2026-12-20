// ZIP-321 payment request builder, strict reconciliation, and wallet memo verification.
import { buildZip321, classifyAddress, getUnifiedReceivers, parseZip321 } from '@zgg/zip321';
import { decisionHash } from './canon.ts';
import type { Decision, ReconcileProblem, ReconcileResult, WalletMemoResult } from './types.ts';
import { fingerprintOf, formatPaymentMemo, MAX_MEMO_BYTES, validateDecision } from './validate.ts';

const UTF8_ENCODER = new TextEncoder();
const AMOUNT_ZAT_RE = /^[1-9][0-9]{0,15}$/;
// Contract v2 (K2): full 64-hex decisionHash fingerprint; ZGG1 memos do not parse (malformed).
const HEADER_RE = /^ZGG2;g=([a-z0-9-]{1,32});m=([a-z0-9-]{1,32});d=([0-9a-f]{64})$/;

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Normalize wallet and decision memo text identically: CRLF->LF, strip trailing NUL and whitespace. */
function normalizeMemoText(value: string): string {
  return value.replace(/\r\n/g, '\n').replace(/[\u0000\s]+$/, '');
}

/** Exact payment memo text bound to the decision hash fingerprint (D-09, K2 full hash). */
export function paymentMemo(decision: Decision): string {
  return formatPaymentMemo(
    decision.grantId,
    decision.milestoneId,
    fingerprintOf(decisionHash(decision)),
    decision.memo
  );
}

/** Build a single-payment path-form ZIP-321 request URI for a validated decision. */
export function buildRequest(decision: Decision): string {
  const checked = validateDecision(decision);
  if (!checked.ok) {
    throw new TypeError(`invalid decision: ${checked.errors.join('; ')}`);
  }
  const memoBytes = UTF8_ENCODER.encode(paymentMemo(decision));
  if (memoBytes.length > MAX_MEMO_BYTES) {
    throw new TypeError(`payment memo exceeds ${MAX_MEMO_BYTES} UTF-8 bytes`);
  }
  return buildZip321([
    {
      index: 0,
      address: decision.recipient,
      amountZat: BigInt(decision.amountZat),
      memoBytes,
    },
  ]);
}

/** Strictly reconcile a ZIP-321 URI against a decision (D-14, D-15, D-22). Never throws. */
export function reconcile(uri: string, decision: Decision): ReconcileResult {
  const seen = new Set<ReconcileProblem>();
  const add = (problem: ReconcileProblem): void => {
    seen.add(problem);
  };

  try {
    if (typeof uri !== 'string') {
      add('uri-invalid');
      return { ok: false, problems: [...seen] };
    }

    // Raw pre-scan: stricter than parseZip321 (rejects empty segments, duplicate keys,
    // query-form address, empty label/message, req-*, and any indexed or unknown key).
    const startsLower = uri.startsWith('zcash:');
    if (!startsLower) {
      add('uri-invalid');
    }

    if (startsLower || /^zcash:/i.test(uri)) {
      const rest = uri.slice(6);
      const qPos = rest.indexOf('?');
      const pathAddr = qPos === -1 ? rest : rest.slice(0, qPos);
      if (pathAddr.length === 0) {
        add('uri-invalid');
      }
      if (qPos !== -1) {
        const query = rest.slice(qPos + 1);
        const seenKeys = new Set<string>();
        for (const segment of query.split('&')) {
          if (segment === '') {
            add('uri-invalid');
            continue;
          }
          const eq = segment.indexOf('=');
          if (eq <= 0) {
            add('uri-invalid');
            continue;
          }
          const rawKey = segment.slice(0, eq);
          const lowerKey = rawKey.toLowerCase();
          if (seenKeys.has(lowerKey)) {
            add('uri-invalid');
          } else {
            seenKeys.add(lowerKey);
          }
          if (rawKey !== 'amount' && rawKey !== 'memo') {
            add('extra-param');
          }
        }
      }
    }

    // Independent parse via @zgg/zip321.
    const parsed = parseZip321(uri);
    if (parsed.issues.length > 0) {
      add('uri-invalid');
    }

    for (const payment of parsed.payments) {
      if (
        payment.label !== undefined ||
        payment.message !== undefined ||
        Object.keys(payment.other).length > 0
      ) {
        add('extra-param');
      }
    }

    if (parsed.payments.length !== 1 || parsed.payments[0].index !== 0) {
      add('payment-count');
    }

    if (parsed.payments.length === 1) {
      const payment = parsed.payments[0];

      // Address: testnet + Orchard receiver + exact recipient match (D-14).
      const classified = classifyAddress(payment.address);
      if (classified.network !== 'test') {
        add('network');
      }
      const receivers = getUnifiedReceivers(payment.address);
      if (!receivers || !receivers.includes('orchard')) {
        add('no-orchard');
      }
      if (payment.address !== decision.recipient) {
        add('recipient');
      }

      // Amount: exact zatoshi match.
      let expectedAmountZat: bigint | undefined;
      if (typeof decision?.amountZat === 'string' && AMOUNT_ZAT_RE.test(decision.amountZat)) {
        expectedAmountZat = BigInt(decision.amountZat);
      }
      if (
        payment.amountZat === undefined ||
        expectedAmountZat === undefined ||
        payment.amountZat !== expectedAmountZat
      ) {
        add('amount');
      }

      // Memo: present, <= MAX_MEMO_BYTES, and exact UTF-8 byte match.
      const hasMemoTooLongIssue = parsed.issues.some((i) => i.code === 'memo-too-long');
      const hasMemoDecodeIssue = parsed.issues.some(
        (i) =>
          i.code === 'memo-not-base64url' ||
          i.code === 'memo-noncanonical' ||
          i.code === 'memo-transparent'
      );

      let expectedMemoBytes: Uint8Array | undefined;
      try {
        expectedMemoBytes = UTF8_ENCODER.encode(paymentMemo(decision));
      } catch {
        expectedMemoBytes = undefined;
      }

      if (payment.memoBytes === undefined) {
        if (hasMemoTooLongIssue) {
          add('memo-too-long');
        } else if (hasMemoDecodeIssue) {
          add('memo');
        } else {
          add('memo-missing');
        }
      } else if (payment.memoBytes.length > MAX_MEMO_BYTES) {
        add('memo-too-long');
      } else if (
        expectedMemoBytes === undefined ||
        !bytesEqual(payment.memoBytes, expectedMemoBytes)
      ) {
        add('memo');
      }
    }
  } catch {
    add('uri-invalid');
  }

  const problems = [...seen];
  return { ok: problems.length === 0, problems };
}

/** Verify a memo pasted from a wallet against a decision (D-17). */
export function checkWalletMemo(text: string, decision: Decision): WalletMemoResult {
  if (typeof text !== 'string') {
    return { status: 'malformed' };
  }
  const normalized = normalizeMemoText(text);
  const nl = normalized.indexOf('\n');
  const firstLine = nl === -1 ? normalized : normalized.slice(0, nl);
  const match = HEADER_RE.exec(firstLine);
  if (!match) {
    return { status: 'malformed' };
  }
  const header = {
    grantId: match[1],
    milestoneId: match[2],
    fingerprint: match[3],
  };
  const expectedFingerprint = fingerprintOf(decisionHash(decision));
  if (
    header.grantId !== decision.grantId ||
    header.milestoneId !== decision.milestoneId ||
    header.fingerprint !== expectedFingerprint
  ) {
    return { status: 'fingerprint-mismatch', header };
  }
  const remainder = nl === -1 ? '' : normalized.slice(nl + 1);
  const expectedText = normalizeMemoText(decision.memo);
  if (remainder !== expectedText) {
    return { status: 'text-mismatch', header };
  }
  return { status: 'matches', header };
}
