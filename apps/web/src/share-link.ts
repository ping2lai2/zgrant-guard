/**
 * Share links: pass a whole grant (bundle.json) between people as a URL fragment.
 *
 * The bundle travels ONLY in the URL fragment — it is never sent to any server.
 * Link shape (after `#`):
 *
 *   zgg=<payload>&for=<member|treasurer|auditor|coordinator>[&member=<id>]
 *
 * `payload` is base64url without padding, with a one-character format marker:
 *   '1.' + base64url(deflate-raw(canonicalBundleJson))  — compressed (default)
 *   '0.' + base64url(canonicalBundleJson)               — uncompressed fallback
 *                     when CompressionStream/DecompressionStream are unavailable
 *
 * `canonicalBundleJson` is plain `JSON.stringify(bundle)`: bundle data contains only
 * strings, arrays, plain objects and safe integers, so key order (insertion order)
 * makes encode(decode(x)) byte-identical after canonicalisation.
 *
 * Decoding is strict: unknown fragment parameters, bad roles, bad member ids,
 * malformed base64/deflate, oversized payloads (>200 KB decoded) and non-strict
 * JSON are all rejected with clear errors. Bundle SHAPE is checked lightly here;
 * the full verification runs in the normal import path (same as Import bundle.json).
 */
import { ID_RE, parseStrictJson } from './core.ts';
import type { Bundle } from './core.ts';
import { decodeUtf8Strict } from './storage.ts';

export type ShareRole = 'member' | 'treasurer' | 'auditor' | 'coordinator';

export const SHARE_ROLES: readonly ShareRole[] = [
  'member',
  'treasurer',
  'auditor',
  'coordinator',
];

/** Fragment parameter that carries the bundle payload (`#zgg=...`). */
export const SHARE_PARAM_KEY = 'zgg';

/** Hard cap on the decoded bundle JSON size (bytes). */
export const MAX_SHARE_BUNDLE_BYTES = 200 * 1024;

/** Hard cap on the encoded payload (chars) — bounds decode memory (decompression bombs). */
export const MAX_SHARE_PAYLOAD_CHARS = 2_000_000;

const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;

export class ShareLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShareLinkError';
  }
}

export function isShareRole(value: unknown): value is ShareRole {
  return (
    value === 'member' ||
    value === 'treasurer' ||
    value === 'auditor' ||
    value === 'coordinator'
  );
}

/** Compact JSON text of a bundle (see module docstring for round-trip guarantee). */
export function canonicalBundleJson(bundle: Bundle): string {
  const text = JSON.stringify(bundle);
  if (typeof text !== 'string') {
    throw new ShareLinkError('bundle cannot be serialized to JSON');
  }
  return text;
}

/** A "Send to next person" menu choice. `kind` is exactly the `for=` role. */
export interface ShareTargetMember {
  kind: 'member';
  memberId: string;
}
export interface ShareTargetRole {
  kind: 'treasurer' | 'auditor' | 'coordinator';
}
export type ShareTarget = ShareTargetMember | ShareTargetRole;

/** True when the runtime provides the Compression Streams APIs used for deflate. */
export function isShareDeflateSupported(): boolean {
  return (
    typeof CompressionStream === 'function' &&
    typeof DecompressionStream === 'function' &&
    typeof Blob === 'function'
  );
}

function bytesToBase64Url(bytes: Uint8Array): string {
  if (typeof btoa !== 'function') {
    throw new ShareLinkError('base64 encoding is unavailable here');
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  if (typeof atob !== 'function') {
    throw new ShareLinkError('base64 decoding is unavailable here');
  }
  if (!BASE64URL_RE.test(input)) {
    throw new ShareLinkError('grant link payload is not valid base64url');
  }
  if (input.length % 4 === 1) {
    throw new ShareLinkError('grant link payload has an invalid base64url length');
  }
  const std = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = std + '='.repeat((4 - (std.length % 4)) % 4);
  let bin: string;
  try {
    bin = atob(padded);
  } catch (err) {
    throw new ShareLinkError(
      `grant link payload is not valid base64url (${err instanceof Error ? err.message : String(err)})`
    );
  }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function readAllStreamBytes(
  stream: ReadableStream<Uint8Array>,
  capBytes: number,
  capError: string
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.length > 0) {
        total += value.length;
        if (total > capBytes) {
          await reader.cancel().catch(() => {});
          throw new ShareLinkError(capError);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function deflateRawText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text])
    .stream()
    .pipeThrough(new CompressionStream('deflate-raw'));
  return readAllStreamBytes(stream, MAX_SHARE_PAYLOAD_CHARS, 'compressed payload is too large');
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  try {
    const stream = new Blob([compressed])
      .stream()
      .pipeThrough(new DecompressionStream('deflate-raw'));
    return await readAllStreamBytes(
      stream,
      MAX_SHARE_BUNDLE_BYTES,
      `bundle is too large for a grant link (limit ${MAX_SHARE_BUNDLE_BYTES} bytes)`
    );
  } catch (err) {
    if (err instanceof ShareLinkError) throw err;
    throw new ShareLinkError(
      `grant link payload is corrupted (${err instanceof Error ? err.message : String(err)})`
    );
  }
}

/** Current page URL without query/hash; used as the link base in the browser. */
function currentPageBaseUrl(): string {
  if (typeof window !== 'undefined' && window.location) {
    const loc = window.location;
    const origin = typeof loc.origin === 'string' && loc.origin !== 'null' ? loc.origin : '';
    const pathname = typeof loc.pathname === 'string' ? loc.pathname : '';
    return `${origin}${pathname}`;
  }
  return '';
}

export interface EncodeBundleLinkOptions {
  /** Committee member id recorded in `&member=` (only for role 'member'). */
  member?: string | null;
  /** Override the link base (`location.origin + location.pathname` in the browser). */
  baseUrl?: string;
}

/**
 * Encode a bundle into a share link URL:
 * `${base}#zgg=<base64url payload>&for=<role>[&member=<id>]`.
 */
export async function encodeBundleLink(
  bundle: Bundle,
  role: ShareRole,
  options: EncodeBundleLinkOptions = {}
): Promise<string> {
  if (!isShareRole(role)) {
    throw new ShareLinkError(`invalid share role "${String(role)}"`);
  }
  const member = options.member ?? null;
  if (member !== null && !ID_RE.test(member)) {
    throw new ShareLinkError(`invalid member id "${member}"`);
  }
  const text = canonicalBundleJson(bundle);
  let payload: string;
  if (isShareDeflateSupported()) {
    let compressed: Uint8Array;
    try {
      compressed = await deflateRawText(text);
    } catch (err) {
      if (err instanceof ShareLinkError) throw err;
      throw new ShareLinkError(
        `could not compress the bundle (${err instanceof Error ? err.message : String(err)})`
      );
    }
    payload = `1.${bytesToBase64Url(compressed)}`;
  } else {
    payload = `0.${bytesToBase64Url(new TextEncoder().encode(text))}`;
  }
  if (payload.length > MAX_SHARE_PAYLOAD_CHARS) {
    throw new ShareLinkError('bundle is too large to send as a link');
  }
  const base = options.baseUrl ?? currentPageBaseUrl();
  const fragment = `${SHARE_PARAM_KEY}=${payload}&for=${role}${
    member !== null ? `&member=${member}` : ''
  }`;
  return `${base}#${fragment}`;
}

export interface ShareLinkDecodeSuccess {
  ok: true;
  bundle: Bundle;
  role: ShareRole;
  member: string | null;
}
export interface ShareLinkDecodeFailure {
  ok: false;
  error: string;
}
export type ShareLinkDecodeResult = ShareLinkDecodeSuccess | ShareLinkDecodeFailure;

interface ParsedShareHash {
  payload: string;
  role: ShareRole;
  member: string | null;
}

function parseShareHash(hash: string): ParsedShareHash {
  if (typeof hash !== 'string') {
    throw new ShareLinkError('grant link fragment is missing');
  }
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const params = new URLSearchParams(raw);
  const keys: string[] = [];
  params.forEach((_value, key) => keys.push(key));
  const unknown = keys.find(
    (key) => key !== SHARE_PARAM_KEY && key !== 'for' && key !== 'member'
  );
  if (unknown !== undefined) {
    throw new ShareLinkError(`unexpected grant link parameter "${unknown}"`);
  }
  const payload = params.get(SHARE_PARAM_KEY);
  if (payload === null || payload.length === 0) {
    throw new ShareLinkError(`grant link is missing its "${SHARE_PARAM_KEY}" payload`);
  }
  const roleRaw = params.get('for');
  if (roleRaw === null) {
    throw new ShareLinkError('grant link is missing the "for" role');
  }
  if (!isShareRole(roleRaw)) {
    throw new ShareLinkError(`grant link has an unknown role "for=${roleRaw}"`);
  }
  const memberRaw = params.get('member');
  if (memberRaw !== null && memberRaw.length === 0) {
    throw new ShareLinkError('grant link has an empty "member" id');
  }
  if (memberRaw !== null && !ID_RE.test(memberRaw)) {
    throw new ShareLinkError(`grant link has an invalid member id "${memberRaw}"`);
  }
  return { payload, role: roleRaw, member: memberRaw };
}

async function decodePayload(payload: string): Promise<Uint8Array> {
  if (payload.length > MAX_SHARE_PAYLOAD_CHARS) {
    throw new ShareLinkError('grant link payload is too large');
  }
  const dot = payload.indexOf('.');
  if (dot <= 0) {
    throw new ShareLinkError('grant link payload is missing its format marker');
  }
  const format = payload.slice(0, dot);
  const data = payload.slice(dot + 1);
  if (data.length === 0) {
    throw new ShareLinkError('grant link payload is empty');
  }
  const bytes = base64UrlToBytes(data);
  if (format === '0') {
    if (bytes.byteLength > MAX_SHARE_BUNDLE_BYTES) {
      throw new ShareLinkError(
        `bundle is too large for a grant link (limit ${MAX_SHARE_BUNDLE_BYTES} bytes)`
      );
    }
    return bytes;
  }
  if (format === '1') {
    if (!isShareDeflateSupported()) {
      throw new ShareLinkError('this browser cannot open compressed grant links');
    }
    return inflateRawBytes(bytes);
  }
  throw new ShareLinkError(`unknown grant link payload format "${format}"`);
}

function isBundleShape(value: unknown): value is Bundle {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const bundle = value as Record<string, unknown>;
  if (bundle.v !== 1) return false;
  if (!Array.isArray(bundle.decisions) || !Array.isArray(bundle.journal)) return false;
  if (typeof bundle.head !== 'object' || bundle.head === null || Array.isArray(bundle.head)) {
    return false;
  }
  return true;
}

/**
 * Decode a share link fragment (`#zgg=...&for=...`) into `{ bundle, role, member }`.
 * Strict: unknown parameters, bad roles/member ids, malformed base64/deflate,
 * oversized payloads and non-strict JSON are rejected with a clear error.
 * The bundle is NOT verified here — run the normal import verification path.
 */
export async function decodeBundleLink(hash: string): Promise<ShareLinkDecodeResult> {
  try {
    const parsed = parseShareHash(hash);
    const payloadBytes = await decodePayload(parsed.payload);
    const decoded = decodeUtf8Strict(payloadBytes);
    if (!decoded.ok) {
      return { ok: false, error: decoded.error };
    }
    if (decoded.text.trim().length === 0) {
      return { ok: false, error: 'grant link contains an empty payload' };
    }
    let value: unknown;
    try {
      value = parseStrictJson(decoded.text);
    } catch (err) {
      return {
        ok: false,
        error: `grant link payload is not valid JSON (${
          err instanceof Error ? err.message : String(err)
        })`,
      };
    }
    if (!isBundleShape(value)) {
      return {
        ok: false,
        error: 'grant link does not contain a bundle (expected v, decisions, journal and head)',
      };
    }
    return { ok: true, bundle: value, role: parsed.role, member: parsed.member };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The raw fragment (without '#') if `location.hash` carries a share link, else null. */
export function readShareLinkHash(locationHash: unknown): string | null {
  if (typeof locationHash !== 'string' || locationHash.length === 0) return null;
  const raw = locationHash.startsWith('#') ? locationHash.slice(1) : locationHash;
  return raw.startsWith(`${SHARE_PARAM_KEY}=`) ? raw : null;
}

/** Remove the share fragment via history.replaceState so a reload does not re-import. */
export function clearShareLinkFragment(): void {
  if (typeof window === 'undefined' || typeof history === 'undefined') return;
  try {
    const loc = window.location;
    if (!loc || typeof loc !== 'object') return;
    const origin = typeof loc.origin === 'string' && loc.origin !== 'null' ? loc.origin : '';
    const pathname = typeof loc.pathname === 'string' ? loc.pathname : '';
    const search = typeof loc.search === 'string' ? loc.search : '';
    if (typeof history.replaceState === 'function') {
      history.replaceState(history.state, '', `${origin}${pathname}${search}`);
    }
  } catch {
    // Best effort: clearing is an optimization against accidental re-imports.
  }
}
