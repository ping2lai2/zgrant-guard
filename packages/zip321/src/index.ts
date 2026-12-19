// @zpi/zip321 — strict ZIP-321 parser/validator/builder.
//
// Pure, zero-dependency ESM TypeScript (Node >=22.18 type stripping; .ts
// import extensions only). Sapling/Unified address checksum and receiver
// decoding is delegated to the vendored Mgarpy/shielded-zec-checkout helper
// (MIT, see vendor/mgarpy/NOTICE) imported via the generated ESM wrapper. Every call into
// it is wrapped in try/catch and its error messages (which contain addresses)
// are never surfaced.

import mgarpyEsm from '../vendor/mgarpy/zip321.esm.mjs';

export type Zip321Code =
  | 'scheme-case' | 'scheme-invalid' | 'address-missing' | 'address-duplicate'
  | 'index-invalid' | 'param-duplicate' | 'amount-invalid' | 'amount-range'
  | 'memo-not-base64url' | 'memo-noncanonical' | 'memo-too-long' | 'memo-transparent'
  | 'percent-invalid' | 'req-unsupported' | 'address-unrecognized' | 'address-checksum';
export interface Zip321Issue { code: Zip321Code; level: 'error' | 'warning' | 'unsupported'; paymentIndex?: number }
export interface Zip321Payment {
  index: number; address: string; addressKind: AddressKind;
  amountZat?: bigint; memoBytes?: Uint8Array; label?: string; message?: string;
  other: Record<string, string>;
}
export type AddressKind = 'transparent' | 'sapling' | 'unified' | 'tex' | 'unknown';
export interface Zip321Result { payments: Zip321Payment[]; issues: Zip321Issue[] } // never throws, never echoes input

const ZATOSHI_PER_ZEC = 100000000n;
const MAX_ZATOSHI = 21000000n * ZATOSHI_PER_ZEC;

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_VALUES: Record<string, number> = {};
for (let i = 0; i < B64URL_ALPHABET.length; i++) B64URL_VALUES[B64URL_ALPHABET[i]] = i;

const PARAM_NAME_RE = /^[A-Za-z][A-Za-z0-9+-]*$/;
const PARAM_INDEX_RE = /^[1-9][0-9]{0,3}$/;
const AMOUNT_RE = /^[0-9]+(?:\.[0-9]{1,8})?$/;
const ADDRESS_RE = /^[A-Za-z0-9]+$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;

// RFC 3986 qchar literals (plus ":" and "@"): unreserved / allowed-delims / ":" / "@".
const QCHAR_LITERALS = new Set(
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~!$'()*+,;:@"
);

// ---------------------------------------------------------------------------
// Vendored Mgarpy helper (CJS), loaded defensively so parse never throws.
// ---------------------------------------------------------------------------
interface MgarpyModule {
  classifyAddress?: (addr: string) => string | null;
  decodeUnifiedAddress?: (addr: string) => {
    receivers?: Array<{ typecode?: number; kind?: string }>;
  };
}
// ZGrant Guard: static ESM import of the generated wrapper (see vendor NOTICE)
// instead of createRequire, so the decoder also runs in browser bundles.
const mgarpy: MgarpyModule | null = (mgarpyEsm as MgarpyModule) ?? null;

// ---------------------------------------------------------------------------
// Address classification
// ---------------------------------------------------------------------------
interface DetailedClassification {
  kind: AddressKind;
  network: 'main' | 'test' | 'unknown';
  issue?: 'address-unrecognized' | 'address-checksum';
}

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const MAX_TRANSPARENT_ADDRESS_LENGTH = 64;
const MAX_SAPLING_ADDRESS_LENGTH = 128;
const MAX_TEX_ADDRESS_LENGTH = 64;
const MAX_UNIFIED_ADDRESS_LENGTH = 1024;

function bech32Polymod(values: number[]): number {
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) chk ^= BECH32_GENERATORS[i];
    }
  }
  return chk;
}

function bech32HrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (const ch of hrp) out.push(ch.charCodeAt(0) >>> 5);
  out.push(0);
  for (const ch of hrp) out.push(ch.charCodeAt(0) & 31);
  return out;
}

interface Bech32Decoded {
  hrp: string;
  bytes: Uint8Array;
}

function decodeBech32(addr: string, encoding: 'bech32' | 'bech32m'): Bech32Decoded | null {
  if (addr.length < 8 || addr.length > 2048) return null;
  if (addr.toLowerCase() !== addr && addr.toUpperCase() !== addr) return null;
  const lower = addr.toLowerCase();
  const separator = lower.lastIndexOf('1');
  if (separator < 1 || separator + 7 > lower.length) return null;
  const hrp = lower.slice(0, separator);
  const data: number[] = [];
  for (const ch of lower.slice(separator + 1)) {
    const value = BECH32_CHARSET.indexOf(ch);
    if (value === -1) return null;
    data.push(value);
  }
  const constant = encoding === 'bech32m' ? 0x2bc830a3 : 1;
  if (bech32Polymod([...bech32HrpExpand(hrp), ...data]) !== constant) return null;
  const payload = data.slice(0, -6);
  const bytes: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const value of payload) {
    acc = ((acc << 5) | value) & 0xffff;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      bytes.push((acc >>> bits) & 0xff);
    }
  }
  if (bits > 4) return null;
  if (bits > 0 && (acc & ((1 << bits) - 1)) !== 0) return null;
  return { hrp, bytes: new Uint8Array(bytes) };
}

function checksumFailure(): DetailedClassification {
  return { kind: 'unknown', network: 'unknown', issue: 'address-checksum' };
}

function validateTransparent(addr: string, network: 'main' | 'test'): DetailedClassification {
  if (addr.length > MAX_TRANSPARENT_ADDRESS_LENGTH) return checksumFailure();
  if (!mgarpy || typeof mgarpy.classifyAddress !== 'function') return checksumFailure();
  let verdict: string | null = null;
  try {
    verdict = mgarpy.classifyAddress(addr);
  } catch {
    return checksumFailure();
  }
  if (verdict !== 'transparent') return checksumFailure();
  return { kind: 'transparent', network };
}

function validateSapling(addr: string, hrp: 'zs' | 'ztestsapling', network: 'main' | 'test'): DetailedClassification {
  if (addr.length > MAX_SAPLING_ADDRESS_LENGTH) return checksumFailure();
  const decoded = decodeBech32(addr, 'bech32');
  if (!decoded || decoded.hrp !== hrp || decoded.bytes.length !== 43) return checksumFailure();
  // Bech32 checksum + 43-byte payload + HRP are fully validated above, so this
  // also works in browser bundles where the vendored CJS decoder is absent.
  return { kind: 'sapling', network };
}

function validateUnified(addr: string, hrp: 'u' | 'utest', network: 'main' | 'test'): DetailedClassification {
  if (addr.length > MAX_UNIFIED_ADDRESS_LENGTH) return checksumFailure();
  // Prevalidate Bech32m encoding/checksum before calling the vendored decoder
  // (one of its errors includes the address, so never let it see bad encoding).
  const decoded = decodeBech32(addr, 'bech32m');
  if (!decoded || decoded.hrp !== hrp) return checksumFailure();
  if (!mgarpy || typeof mgarpy.classifyAddress !== 'function') return checksumFailure();
  let verdict: string | null = null;
  try {
    verdict = mgarpy.classifyAddress(addr);
  } catch {
    return checksumFailure();
  }
  if (verdict !== 'unified') return checksumFailure();
  return { kind: 'unified', network };
}

function validateTex(addr: string, hrp: 'tex' | 'textest', network: 'main' | 'test'): DetailedClassification {
  if (addr.length > MAX_TEX_ADDRESS_LENGTH) return checksumFailure();
  const decoded = decodeBech32(addr, 'bech32m');
  if (!decoded || decoded.hrp !== hrp || decoded.bytes.length !== 20) return checksumFailure();
  return { kind: 'tex', network };
}

function classifyDetailed(addr: string): DetailedClassification {
  if (typeof addr !== 'string' || addr.length === 0 || !ADDRESS_RE.test(addr)) {
    return { kind: 'unknown', network: 'unknown', issue: 'address-unrecognized' };
  }
  const lower = addr.toLowerCase();
  // Transparent addresses: Base58Check checksum and version/length via vendored decoder.
  if (addr.startsWith('t1') || addr.startsWith('t3')) return validateTransparent(addr, 'main');
  if (addr.startsWith('tm') || addr.startsWith('t2')) return validateTransparent(addr, 'test');
  // ZIP-320 transparent-source addresses: Bech32m with a 20-byte payload.
  if (lower.startsWith('tex1')) return validateTex(addr, 'tex', 'main');
  if (lower.startsWith('textest1')) return validateTex(addr, 'textest', 'test');
  // Sapling Bech32 addresses: Bech32 checksum and 43-byte payload.
  if (lower.startsWith('zs1')) return validateSapling(addr, 'zs', 'main');
  if (lower.startsWith('ztestsapling1')) return validateSapling(addr, 'ztestsapling', 'test');
  // Unified Bech32m addresses: prevalidated encoding + receiver decoding via vendored decoder.
  if (lower.startsWith('utest1')) return validateUnified(addr, 'utest', 'test');
  if (lower.startsWith('u1')) return validateUnified(addr, 'u', 'main');

  return { kind: 'unknown', network: 'unknown', issue: 'address-unrecognized' };
}

export function classifyAddress(addr: string): { kind: AddressKind; network: 'main' | 'test' | 'unknown' } {
  try {
    const { kind, network } = classifyDetailed(addr);
    return { kind, network };
  } catch {
    return { kind: 'unknown', network: 'unknown' };
  }
}

export type UnifiedReceiverKind = 'transparent' | 'sapling' | 'orchard' | 'unknown';

/**
 * Returns the decoded receiver kinds of a valid Unified Address, or null when
 * the address is not a valid Unified Address or the vendored decoder is
 * unavailable. Prefix-only fallback never claims receiver kinds.
 */
export function getUnifiedReceivers(addr: string): UnifiedReceiverKind[] | null {
  try {
    if (typeof addr !== 'string') return null;
    const decoded = decodeBech32(addr, 'bech32m');
    if (!decoded || (decoded.hrp !== 'u' && decoded.hrp !== 'utest')) return null;
    if (!mgarpy || typeof mgarpy.decodeUnifiedAddress !== 'function') return null;
    let result: { receivers?: Array<{ typecode?: number; kind?: string }> };
    try {
      result = mgarpy.decodeUnifiedAddress(addr);
    } catch {
      return null;
    }
    const receivers = result.receivers;
    if (!Array.isArray(receivers)) return null;
    const present = new Set<UnifiedReceiverKind>();
    for (const receiver of receivers) {
      if (
        receiver.typecode === 0x00 ||
        receiver.typecode === 0x01 ||
        receiver.kind === 'transparent-p2pkh' ||
        receiver.kind === 'transparent-p2sh'
      ) {
        present.add('transparent');
      } else if (receiver.typecode === 0x02 || receiver.kind === 'sapling') {
        present.add('sapling');
      } else if (receiver.typecode === 0x03 || receiver.kind === 'orchard') {
        present.add('orchard');
      } else {
        present.add('unknown');
      }
    }
    const order: UnifiedReceiverKind[] = ['transparent', 'sapling', 'orchard', 'unknown'];
    return order.filter((kind) => present.has(kind));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Memo encoding (base64url, no padding)
// ---------------------------------------------------------------------------
export function encodeMemo(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  const len = bytes.length;
  for (; i + 3 <= len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64URL_ALPHABET[(n >>> 18) & 63] +
      B64URL_ALPHABET[(n >>> 12) & 63] +
      B64URL_ALPHABET[(n >>> 6) & 63] +
      B64URL_ALPHABET[n & 63];
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += B64URL_ALPHABET[(n >>> 18) & 63] + B64URL_ALPHABET[(n >>> 12) & 63];
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      B64URL_ALPHABET[(n >>> 18) & 63] +
      B64URL_ALPHABET[(n >>> 12) & 63] +
      B64URL_ALPHABET[(n >>> 6) & 63];
  }
  return out;
}

function decodeBase64UrlUnchecked(value: string): Uint8Array {
  const out = new Uint8Array(Math.floor((value.length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < value.length; i++) {
    const v = B64URL_VALUES[value[i]];
    acc = ((acc << 6) | v) & 0xffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  return o === out.length ? out : out.slice(0, o);
}

type MemoDecode =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; code: 'memo-not-base64url' | 'memo-noncanonical' | 'memo-too-long' };

function decodeMemoValue(value: string): MemoDecode {
  if (!BASE64URL_RE.test(value)) return { ok: false, code: 'memo-not-base64url' };
  // A base64url string cannot have length 1 modulo 4.
  if (value.length % 4 === 1) return { ok: false, code: 'memo-not-base64url' };
  const bytes = decodeBase64UrlUnchecked(value);
  if (encodeMemo(bytes) !== value) return { ok: false, code: 'memo-noncanonical' };
  if (bytes.length > 512) return { ok: false, code: 'memo-too-long' };
  return { ok: true, bytes };
}

// ---------------------------------------------------------------------------
// Amounts (BigInt zatoshi)
// ---------------------------------------------------------------------------
type AmountParse =
  | { ok: true; value: bigint }
  | { ok: false; code: 'amount-invalid' | 'amount-range' };

function parseAmountValue(value: string): AmountParse {
  if (!AMOUNT_RE.test(value)) return { ok: false, code: 'amount-invalid' };
  const dot = value.indexOf('.');
  const wholeRaw = dot === -1 ? value : value.slice(0, dot);
  const fracRaw = dot === -1 ? '' : value.slice(dot + 1);
  const wholeTrim = wholeRaw.replace(/^0+/, '') || '0';
  // Any value with more than 8 significant whole digits is > 21,000,000 ZEC.
  if (wholeTrim.length > 8) return { ok: false, code: 'amount-range' };
  const whole = BigInt(wholeTrim);
  const fracPadded = (fracRaw + '00000000').slice(0, 8);
  const frac = BigInt(fracPadded);
  const zatoshi = whole * ZATOSHI_PER_ZEC + frac;
  if (zatoshi > MAX_ZATOSHI) return { ok: false, code: 'amount-range' };
  return { ok: true, value: zatoshi };
}

function formatAmount(zatoshi: bigint): string {
  const whole = zatoshi / ZATOSHI_PER_ZEC;
  const frac = (zatoshi % ZATOSHI_PER_ZEC).toString().padStart(8, '0').replace(/0+$/, '');
  return frac.length > 0 ? `${whole.toString()}.${frac}` : whole.toString();
}

// ---------------------------------------------------------------------------
// qchar percent-decoding / encoding
// ---------------------------------------------------------------------------
function isHexDigit(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 70) ||
    (code >= 97 && code <= 102)
  );
}

function decodeQcharOnce(value: string): { ok: true; value: string } | { ok: false } {
  // Enforce the ABNF qchar production before decoding: only allowed literals and
  // valid pct-encoded triplets; raw spaces, "#", "/", "=", non-ASCII, etc. fail.
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 37) {
      if (i + 2 >= value.length) return { ok: false };
      if (!isHexDigit(value.charCodeAt(i + 1)) || !isHexDigit(value.charCodeAt(i + 2))) {
        return { ok: false };
      }
      i += 2;
      continue;
    }
    if (code >= 0x80) return { ok: false };
    if (!QCHAR_LITERALS.has(value[i])) return { ok: false };
  }
  try {
    // decodeURIComponent percent-decodes once and keeps literal "+" untouched.
    return { ok: true, value: decodeURIComponent(value) };
  } catch {
    return { ok: false };
  }
}

function encodeQchar(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let out = '';
  for (const b of bytes) {
    if (b < 0x80) {
      const ch = String.fromCharCode(b);
      if (QCHAR_LITERALS.has(ch)) {
        out += ch;
        continue;
      }
    }
    out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------
function levelFor(code: Zip321Code): Zip321Issue['level'] {
  if (code === 'scheme-case') return 'warning';
  if (code === 'req-unsupported') return 'unsupported';
  return 'error';
}

function addIssue(issues: Zip321Issue[], code: Zip321Code, paymentIndex?: number): void {
  const issue: Zip321Issue = { code, level: levelFor(code) };
  if (paymentIndex !== undefined) issue.paymentIndex = paymentIndex;
  issues.push(issue);
}

function addIssueWithLevel(
  issues: Zip321Issue[],
  code: Zip321Code,
  level: Zip321Issue['level'],
  paymentIndex?: number
): void {
  const issue: Zip321Issue = { code, level };
  if (paymentIndex !== undefined) issue.paymentIndex = paymentIndex;
  issues.push(issue);
}

function decodeStrictBase64Url(value: string): Uint8Array | null {
  if (!BASE64URL_RE.test(value)) return null;
  if (value.length % 4 === 1) return null;
  const bytes = decodeBase64UrlUnchecked(value);
  if (encodeMemo(bytes) !== value) return null;
  return bytes;
}

// Version 0x00 payload: version + 8-byte little-endian amount + 66-byte EncodeAssetId.
function isValidReqAsset(value: string): boolean {
  const bytes = decodeStrictBase64Url(value);
  if (!bytes) return false;
  if (bytes.length !== 75) return false;
  return bytes[0] === 0x00;
}

interface MutablePayment {
  index: number;
  address: string;
  addressSet: boolean;
  addressKind: AddressKind;
  amountZat?: bigint;
  memoBytes?: Uint8Array;
  label?: string;
  message?: string;
  other: Record<string, string>;
  hasMemoParam: boolean;
  hasAmountParam: boolean;
  hasReqAssetParam: boolean;
}

function parseInto(uri: unknown, result: Zip321Result): void {
  const issues = result.issues;
  if (typeof uri !== 'string') {
    addIssue(issues, 'scheme-invalid');
    return;
  }
  if (!/^zcash:/i.test(uri)) {
    addIssue(issues, 'scheme-invalid');
    return;
  }
  if (uri.slice(0, 6) !== 'zcash:') addIssue(issues, 'scheme-case');

  const rest = uri.slice(6);
  const qPos = rest.indexOf('?');
  const hier = qPos === -1 ? rest : rest.slice(0, qPos);
  const query = qPos === -1 ? '' : rest.slice(qPos + 1);

  const payments = new Map<number, MutablePayment>();
  const seenKeys = new Set<string>();

  const getPayment = (index: number): MutablePayment => {
    let p = payments.get(index);
    if (!p) {
      p = {
        index,
        address: '',
        addressSet: false,
        addressKind: 'unknown',
        other: {},
        hasMemoParam: false,
        hasAmountParam: false,
        hasReqAssetParam: false,
      };
      payments.set(index, p);
    }
    return p;
  };

  const assignAddress = (p: MutablePayment, value: string): void => {
    if (p.addressSet) {
      addIssue(issues, 'address-duplicate', p.index);
      return;
    }
    p.addressSet = true;
    p.address = value;
    const c = classifyDetailed(value);
    p.addressKind = c.kind;
    if (c.issue) addIssue(issues, c.issue, p.index);
  };

  if (hier !== '') {
    assignAddress(getPayment(0), hier);
  }

  if (query !== '') {
    for (const pair of query.split('&')) {
      if (pair === '') continue;
      const eq = pair.indexOf('=');
      if (eq === -1) {
        // ZIP-321 ABNF requires every parameter to carry "=" ("name=value").
        // Reject a bare parameter token without echoing it.
        addIssue(issues, 'index-invalid');
        continue;
      }
      const rawName = pair.slice(0, eq);
      const rawValue = pair.slice(eq + 1);

      // paramname [ "." paramindex ]
      const dot = rawName.indexOf('.');
      const baseName = dot === -1 ? rawName : rawName.slice(0, dot);
      let index = 0;
      if (dot !== -1) {
        const idxStr = rawName.slice(dot + 1);
        if (!PARAM_INDEX_RE.test(idxStr)) {
          addIssue(issues, 'index-invalid');
          continue;
        }
        index = Number(idxStr);
      }
      if (!PARAM_NAME_RE.test(baseName)) {
        // Lexically invalid parameter token: reject without echoing it.
        addIssue(issues, 'index-invalid');
        continue;
      }
      // ABNF literals are case-insensitive: dispatch on the lowercased name.
      const lowerName = baseName.toLowerCase();

      const key = `${lowerName}:${index}`;
      if (seenKeys.has(key)) {
        addIssue(issues, 'param-duplicate', index);
        if (lowerName === 'address') addIssue(issues, 'address-duplicate', index);
        continue;
      }
      seenKeys.add(key);

      const p = getPayment(index);

      if (lowerName.startsWith('req-')) {
        // Required parameter not supported by this profile (still unsupported overall).
        addIssue(issues, 'req-unsupported', index);
        if (lowerName === 'req-asset') {
          p.hasReqAssetParam = true;
          if (!isValidReqAsset(rawValue)) {
            // Malformed custom-asset payload: rejected as an error as well.
            addIssueWithLevel(issues, 'req-unsupported', 'error', index);
          }
          continue;
        }
        const dec = decodeQcharOnce(rawValue);
        if (!dec.ok) addIssue(issues, 'percent-invalid', index);
        else p.other[baseName] = dec.value;
        continue;
      }

      switch (lowerName) {
        case 'address': {
          assignAddress(p, rawValue);
          break;
        }
        case 'amount': {
          p.hasAmountParam = true;
          const parsed = parseAmountValue(rawValue);
          if (!parsed.ok) addIssue(issues, parsed.code, index);
          else p.amountZat = parsed.value;
          break;
        }
        case 'memo': {
          p.hasMemoParam = true;
          const parsed = decodeMemoValue(rawValue);
          if (!parsed.ok) addIssue(issues, parsed.code, index);
          else p.memoBytes = parsed.bytes;
          break;
        }
        case 'label': {
          const dec = decodeQcharOnce(rawValue);
          if (!dec.ok) addIssue(issues, 'percent-invalid', index);
          else p.label = dec.value;
          break;
        }
        case 'message': {
          const dec = decodeQcharOnce(rawValue);
          if (!dec.ok) addIssue(issues, 'percent-invalid', index);
          else p.message = dec.value;
          break;
        }
        default: {
          // Unknown non-required parameter: keep percent-decoded value.
          const dec = decodeQcharOnce(rawValue);
          if (!dec.ok) addIssue(issues, 'percent-invalid', index);
          else p.other[baseName] = dec.value;
          break;
        }
      }
    }
  }

  const list = [...payments.values()].sort((a, b) => a.index - b.index);
  for (const p of list) {
    if (!p.addressSet) addIssue(issues, 'address-missing', p.index);
    if (p.hasMemoParam && (p.addressKind === 'transparent' || p.addressKind === 'tex')) {
      addIssue(issues, 'memo-transparent', p.index);
    }
    if (p.hasAmountParam && p.hasReqAssetParam) {
      // amount and req-asset are mutually exclusive at the same paramindex.
      addIssueWithLevel(issues, 'req-unsupported', 'error', p.index);
    }
  }

  result.payments = list.map((p): Zip321Payment => {
    const out: Zip321Payment = {
      index: p.index,
      address: p.address,
      addressKind: p.addressKind,
      other: p.other,
    };
    if (p.amountZat !== undefined) out.amountZat = p.amountZat;
    if (p.memoBytes !== undefined) out.memoBytes = p.memoBytes;
    if (p.label !== undefined) out.label = p.label;
    if (p.message !== undefined) out.message = p.message;
    return out;
  });

  // Every valid ZIP-321 URI contains at least one payment, even if only warnings
  // (such as scheme-case) were emitted so far.
  if (
    result.payments.length === 0 &&
    !issues.some((issue) => issue.level === 'error' || issue.level === 'unsupported')
  ) {
    addIssue(issues, 'address-missing');
  }
}

export function parseZip321(uri: string): Zip321Result {
  const result: Zip321Result = { payments: [], issues: [] };
  try {
    parseInto(uri, result);
  } catch {
    // parseZip321 never throws and never includes the input or any value in issues.
    if (!result.issues.some((i) => i.level === 'error' || i.level === 'unsupported')) {
      addIssue(result.issues, 'scheme-invalid');
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------
const RESERVED_PARAM_NAMES = new Set(['address', 'amount', 'memo', 'label', 'message']);

function validateExtensionName(key: string): void {
  if (typeof key !== 'string' || key.length === 0) {
    throw new TypeError('invalid extension parameter name');
  }
  const dot = key.indexOf('.');
  const baseName = (dot === -1 ? key : key.slice(0, dot)).toLowerCase();
  if (RESERVED_PARAM_NAMES.has(baseName) || baseName.startsWith('req-')) {
    throw new TypeError('reserved parameter name in other');
  }
  // Extension keys must be bare paramnames; the payment index is emitted from
  // payment.index, and reserved names with an index are rejected above.
  if (!PARAM_NAME_RE.test(key)) {
    throw new TypeError('invalid extension parameter name');
  }
}

export function buildZip321(
  p: Array<Omit<Zip321Payment, 'addressKind' | 'other'> & { other?: Record<string, string> }>
): string {
  if (!Array.isArray(p) || p.length === 0) {
    throw new TypeError('at least one payment is required');
  }
  const sorted = [...p].sort((a, b) => a.index - b.index);
  const seen = new Set<number>();
  for (const payment of sorted) {
    if (
      typeof payment.address !== 'string' ||
      payment.address.length === 0 ||
      !ADDRESS_RE.test(payment.address)
    ) {
      throw new TypeError('invalid payment address');
    }
    const addressKind = classifyAddress(payment.address).kind;
    if (addressKind === 'unknown') {
      throw new TypeError('invalid payment address');
    }
    if (!Number.isInteger(payment.index) || payment.index < 0 || payment.index > 9999) {
      throw new RangeError('payment index out of range');
    }
    if (seen.has(payment.index)) {
      throw new RangeError('duplicate payment index');
    }
    seen.add(payment.index);
    if (payment.amountZat !== undefined) {
      if (
        typeof payment.amountZat !== 'bigint' ||
        payment.amountZat < 0n ||
        payment.amountZat > MAX_ZATOSHI
      ) {
        throw new RangeError('amountZat out of range');
      }
    }
    if (payment.memoBytes !== undefined) {
      if (!(payment.memoBytes instanceof Uint8Array)) {
        throw new TypeError('memoBytes must be a Uint8Array');
      }
      if (payment.memoBytes.length > 512) {
        throw new RangeError('memo exceeds 512 bytes');
      }
      if (addressKind === 'transparent' || addressKind === 'tex') {
        throw new TypeError('memo not allowed for transparent recipient');
      }
    }
    if (payment.other !== undefined) {
      if (typeof payment.other !== 'object' || payment.other === null) {
        throw new TypeError('other must be an object');
      }
      const seenOtherNames = new Set<string>();
      for (const key of Object.keys(payment.other)) {
        validateExtensionName(key);
        const normalized = key.toLowerCase();
        if (seenOtherNames.has(normalized)) {
          throw new TypeError('duplicate extension parameter name');
        }
        seenOtherNames.add(normalized);
        if (typeof payment.other[key] !== 'string') {
          throw new TypeError('extension parameter value must be a string');
        }
      }
    }
  }

  const singlePath = sorted.length === 1 && sorted[0].index === 0;
  const parts: string[] = [];
  const suffix = (index: number): string => (index === 0 ? '' : `.${index}`);
  const emit = (index: number, key: string, value: string): void => {
    parts.push(`${key}${suffix(index)}=${value}`);
  };

  for (const payment of sorted) {
    if (!singlePath) {
      parts.push(`address${suffix(payment.index)}=${payment.address}`);
    }
    if (payment.amountZat !== undefined) {
      emit(payment.index, 'amount', formatAmount(payment.amountZat));
    }
    if (payment.memoBytes !== undefined) {
      emit(payment.index, 'memo', encodeMemo(payment.memoBytes));
    }
    if (payment.label !== undefined) {
      emit(payment.index, 'label', encodeQchar(payment.label));
    }
    if (payment.message !== undefined) {
      emit(payment.index, 'message', encodeQchar(payment.message));
    }
    if (payment.other !== undefined) {
      for (const key of Object.keys(payment.other).sort()) {
        emit(payment.index, key, encodeQchar(payment.other[key]));
      }
    }
  }

  if (singlePath) {
    const base = `zcash:${sorted[0].address}`;
    return parts.length > 0 ? `${base}?${parts.join('&')}` : base;
  }
  return `zcash:?${parts.join('&')}`;
}
