import { ed25519 } from '@noble/curves/ed25519.js';
import { ID_RE, bytesToHexLower, hexToBytes, isHex, parseStrictJson } from './core.ts';
import type { Hex } from './core.ts';

/**
 * Dedicated localStorage key for optional "Remember on this device" committee key
 * persistence. Strictly separate from the grant journal (`zgg:v1`), milestone draft
 * (`zgg:v1:milestone-draft`), and UI preference keys — never included in journals or exports.
 */
export const COMMITTEE_KEY_STORAGE_KEY = 'zgg:committee-key:v1';

/** Same JSON shape as `zgg keygen <memberId>` so CLI `zgg sign` / `zgg sign-rules` accept it. */
export interface CommitteeKeyFile {
  memberId: string;
  secretKey: Hex;
  pubkey: Hex;
}

export type GenerateCommitteeKeyResult =
  | {
      ok: true;
      key: CommitteeKeyFile;
      filename: string;
    }
  | {
      ok: false;
      code: 'invalid-member-id' | 'crypto-unavailable';
      reason: string;
    };

export type ParseCommitteeKeyFileResult =
  | {
      ok: true;
      key: CommitteeKeyFile;
    }
  | {
      ok: false;
      code: 'empty' | 'invalid-key';
      reason: string;
    };

export type ParseCoordinatorPubkeyResult =
  | {
      ok: true;
      pubkey: Hex;
      memberIdHint?: string;
    }
  | {
      ok: false;
      code: 'secret-key-refused';
      reason: string;
    }
  | {
      ok: false;
      code: 'raw';
      value: string;
    };

const GENERIC_PUBKEY_PREFIXES = new Set(['pubkey', 'publickey', 'public', 'key', 'pk']);
const PUBKEY_LINE_RE = /^(?:([a-z0-9-]{1,32})[\s:–—-]+)?([0-9a-f]{64})$/;
const SECRET_KEY_FIELD_RE = /["']?secret[_-]?key["']?\s*:/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function objectHasSecretKey(value: unknown, depth = 0): boolean {
  if (depth > 6 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => objectHasSecretKey(item, depth + 1));
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (/^secret[_-]?key$/i.test(k)) return true;
    if (objectHasSecretKey(v, depth + 1)) return true;
  }
  return false;
}

/** Standard download filename for a browser-generated committee key file. */
export function committeeKeyFilename(memberId: string): string {
  return `${memberId}.zgg-key.json`;
}

/** Short public-key suffix displayed in "Signed in as boris (key ...abcd)". Never touches secretKey. */
export function formatKeyShortId(pubkey: Hex): string {
  if (pubkey.length <= 4) return pubkey;
  return `...${pubkey.slice(-4)}`;
}

/**
 * Generate an ed25519 committee keypair in the browser using Web Crypto randomness
 * and @noble/curves ed25519 (same curve/encoding as `zgg keygen`).
 */
export function generateCommitteeKey(
  rawMemberId: string,
  getRandomValues?: (buf: Uint8Array) => Uint8Array
): GenerateCommitteeKeyResult {
  const memberId = typeof rawMemberId === 'string' ? rawMemberId.trim() : '';
  if (!ID_RE.test(memberId)) {
    return {
      ok: false,
      code: 'invalid-member-id',
      reason: 'Member ID must match [a-z0-9-]{1,32} (e.g. boris).',
    };
  }

  const rng =
    getRandomValues ??
    (typeof globalThis.crypto?.getRandomValues === 'function'
      ? (buf: Uint8Array) => globalThis.crypto.getRandomValues(buf)
      : null);

  if (!rng) {
    return {
      ok: false,
      code: 'crypto-unavailable',
      reason: 'Web Crypto API (crypto.getRandomValues) is unavailable in this environment.',
    };
  }

  const secretBytes = new Uint8Array(32);
  try {
    rng(secretBytes);
    const secretKey = bytesToHexLower(secretBytes);
    const pubkey = bytesToHexLower(ed25519.getPublicKey(secretBytes));
    return {
      ok: true,
      key: { memberId, secretKey, pubkey },
      filename: committeeKeyFilename(memberId),
    };
  } finally {
    secretBytes.fill(0);
  }
}

/** Serialize a CommitteeKeyFile in the exact JSON shape emitted by `zgg keygen`. */
export function serializeCommitteeKeyFile(key: CommitteeKeyFile): string {
  return `${JSON.stringify(
    {
      memberId: key.memberId,
      secretKey: key.secretKey,
      pubkey: key.pubkey,
    },
    null,
    2
  )}\n`;
}

function hasExactKeys(obj: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(obj);
  if (actual.length !== expected.length) return false;
  return expected.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
}

/**
 * Parse and verify a committee key JSON file (`{ memberId, secretKey, pubkey }`).
 * Compatible with both browser-generated `.zgg-key.json` files and `zgg keygen` output.
 * Never echoes secret key bytes in error messages.
 */
export function parseCommitteeKeyFileText(rawText: string): ParseCommitteeKeyFileResult {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (trimmed.length === 0) {
    return {
      ok: false,
      code: 'empty',
      reason: 'Key file is empty. Select a .zgg-key.json file created in Guard or by `zgg keygen`.',
    };
  }
  if (!trimmed.startsWith('{')) {
    return {
      ok: false,
      code: 'invalid-key',
      reason: 'Invalid key file. Expected JSON { memberId, secretKey, pubkey }.',
    };
  }

  let parsed: unknown;
  try {
    parsed = parseStrictJson(trimmed);
  } catch {
    return {
      ok: false,
      code: 'invalid-key',
      reason: 'Invalid key JSON. Expected { memberId, secretKey, pubkey }.',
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
  try {
    const derivedPubkey = bytesToHexLower(ed25519.getPublicKey(secretKeyBytes));
    if (derivedPubkey !== pubkey) {
      return {
        ok: false,
        code: 'invalid-key',
        reason: 'Key JSON pubkey does not match the public key derived from secretKey.',
      };
    }
    return {
      ok: true,
      key: {
        memberId,
        secretKey,
        pubkey: derivedPubkey,
      },
    };
  } finally {
    secretKeyBytes.fill(0);
  }
}

/**
 * Read a remembered committee key from its dedicated localStorage key (`zgg:committee-key:v1`).
 * Never reads or writes the grant journal key (`zgg:v1`).
 */
export function readRememberedCommitteeKey(
  storage?: Pick<Storage, 'getItem'> | null
): CommitteeKeyFile | null {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    const raw = store?.getItem(COMMITTEE_KEY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = parseCommitteeKeyFileText(raw);
    return parsed.ok ? parsed.key : null;
  } catch {
    return null;
  }
}

/**
 * Persist a committee key under its dedicated localStorage key (`zgg:committee-key:v1`)
 * ONLY when the user explicitly opts in via "Remember on this device".
 * Never touches `zgg:v1` or any journal/bundle key.
 */
export function saveRememberedCommitteeKey(
  key: CommitteeKeyFile,
  storage?: Pick<Storage, 'setItem'> | null
): boolean {
  const checked = parseCommitteeKeyFileText(JSON.stringify(key));
  if (!checked.ok) return false;
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!store) return false;
    store.setItem(
      COMMITTEE_KEY_STORAGE_KEY,
      JSON.stringify({
        memberId: checked.key.memberId,
        secretKey: checked.key.secretKey,
        pubkey: checked.key.pubkey,
      })
    );
    return true;
  } catch {
    return false;
  }
}

/** Remove any remembered committee key from localStorage (`zgg:committee-key:v1`). */
export function clearRememberedCommitteeKey(
  storage?: Pick<Storage, 'removeItem'> | null
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    store?.removeItem(COMMITTEE_KEY_STORAGE_KEY);
  } catch {
    // Best-effort clear; never affects journal storage.
  }
}

/**
 * Detect whether a pasted/dropped string contains a `secretKey` JSON payload or field.
 * Coordinators must never receive secret keys.
 */
export function containsSecretKeyPayload(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  if (SECRET_KEY_FIELD_RE.test(trimmed)) return true;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (objectHasSecretKey(parsed)) return true;
    } catch {
      // Malformed JSON already checked via regex above.
    }
  }
  return false;
}

/**
 * Parse coordinator member public key input (paste or drop):
 * - Immediately refuses any payload containing `secretKey` (never echoes the secret).
 * - Accepts a plain 64-hex public key, a public key line like `boris <64hex>` / `boris: <64hex>`,
 *   or a public-only JSON `{ memberId?, pubkey }` without `secretKey`.
 * - Returns `{ ok: false, code: 'raw', value }` for partial/manual typing so editing works smoothly.
 */
export function parseCoordinatorPubkeyInput(raw: string): ParseCoordinatorPubkeyResult {
  if (containsSecretKeyPayload(raw)) {
    return {
      ok: false,
      code: 'secret-key-refused',
      reason:
        'Refused: this input contains a secretKey. A coordinator must never receive secret keys — ask the member to send only their public key.',
    };
  }

  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed.length === 0) {
    return { ok: false, code: 'raw', value: '' };
  }

  const candidate: unknown = trimmed;
  if (isHex(candidate, 32)) {
    return { ok: true, pubkey: candidate };
  }

  const lineMatch = PUBKEY_LINE_RE.exec(trimmed);
  if (lineMatch) {
    const prefix = lineMatch[1];
    const pubkey = lineMatch[2]!;
    const memberIdHint =
      prefix && !GENERIC_PUBKEY_PREFIXES.has(prefix) && ID_RE.test(prefix) ? prefix : undefined;
    return { ok: true, pubkey, memberIdHint };
  }

  if (trimmed.startsWith('{')) {
    try {
      const parsed = parseStrictJson(trimmed);
      if (isPlainObject(parsed)) {
        if (objectHasSecretKey(parsed)) {
          return {
            ok: false,
            code: 'secret-key-refused',
            reason:
              'Refused: this input contains a secretKey. A coordinator must never receive secret keys — ask the member to send only their public key.',
          };
        }
        const pubkey = parsed.pubkey;
        if (isHex(pubkey, 32)) {
          const memberIdHint =
            typeof parsed.memberId === 'string' && ID_RE.test(parsed.memberId)
              ? parsed.memberId
              : undefined;
          return { ok: true, pubkey, memberIdHint };
        }
      }
    } catch {
      // Fall through to raw text
    }
  }

  return { ok: false, code: 'raw', value: raw };
}
