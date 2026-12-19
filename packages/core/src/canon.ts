// Canonical JSON (RFC 8785 via `canonicalize`), SHA-256 and strict JSON parsing.
import canonicalize from 'canonicalize';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes as nobleHexToBytes } from '@noble/hashes/utils.js';
import type { Decision, Hex, Rules } from './types.ts';

export const ZERO_HASH: Hex = '0'.repeat(64);
const HEX_RE = /^(?:[0-9a-f]{2})*$/;

export function bytesToHexLower(bytes: Uint8Array): Hex {
  return bytesToHex(bytes);
}

/** Lowercase even-length hex only; throws otherwise. */
export function hexToBytes(hex: string): Uint8Array {
  if (typeof hex !== 'string' || !HEX_RE.test(hex)) throw new TypeError('invalid hex');
  return nobleHexToBytes(hex);
}

export function isHex(value: unknown, byteLength: number): value is Hex {
  return typeof value === 'string' && value.length === byteLength * 2 && HEX_RE.test(value);
}

/** Rejects anything JCS cannot hash unambiguously: non-integers, unsafe integers,
 *  BigInt, undefined, functions, symbols, ill-formed strings, non-plain objects. */
function assertJcsSafe(value: unknown, path: string): void {
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    if (!value.isWellFormed()) throw new TypeError(`ill-formed string at ${path}`);
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new TypeError(`non-integer or unsafe number at ${path}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertJcsSafe(v, `${path}[${i}]`));
    return;
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new TypeError(`non-plain object at ${path}`);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!k.isWellFormed()) throw new TypeError(`ill-formed key at ${path}`);
      if (v === undefined) throw new TypeError(`undefined at ${path}.${k}`);
      assertJcsSafe(v, `${path}.${k}`);
    }
    return;
  }
  throw new TypeError(`unsupported ${typeof value} at ${path}`);
}

export function canonicalJson(value: unknown): string {
  assertJcsSafe(value, '$');
  const out = canonicalize(value);
  if (typeof out !== 'string') throw new TypeError('value cannot be canonicalized');
  return out;
}

export function sha256Hex(data: Uint8Array | string): Hex {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return bytesToHex(sha256(bytes));
}

export function hashObject(value: unknown): Hex {
  return sha256Hex(canonicalJson(value));
}

export function rulesHash(rules: Rules): Hex {
  return hashObject(rules);
}

export function decisionHash(decision: Decision): Hex {
  return hashObject(decision);
}

// ---------------------------------------------------------------------------
// Strict JSON parser: same grammar as JSON.parse (RFC 8259) but throws on
// duplicate object keys, so the object we hash is exactly the one displayed.
// ---------------------------------------------------------------------------
export function parseStrictJson(text: string): unknown {
  if (typeof text !== 'string') throw new SyntaxError('JSON input must be a string');
  let i = 0;
  const ws = () => {
    while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i++;
  };
  const fail = (msg: string): never => {
    throw new SyntaxError(`${msg} at position ${i}`);
  };
  const parseString = (): string => {
    const start = i;
    i++; // opening quote
    while (i < text.length) {
      const ch = text[i];
      if (ch === '"') {
        i++;
        return JSON.parse(text.slice(start, i)) as string; // validates escapes
      }
      if (ch === '\\') i += 2;
      else if (ch < ' ') fail('control character in string');
      else i++;
    }
    return fail('unterminated string');
  };
  const parseValue = (depth: number): unknown => {
    if (depth > 64) fail('nesting too deep');
    ws();
    const ch = text[i];
    if (ch === '{') {
      i++;
      const obj: Record<string, unknown> = {};
      const seen = new Set<string>();
      ws();
      if (text[i] === '}') {
        i++;
        return obj;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') fail('expected key');
        const key = parseString();
        if (seen.has(key)) fail(`duplicate key "${key.slice(0, 32)}"`);
        seen.add(key);
        ws();
        if (text[i] !== ':') fail('expected ":"');
        i++;
        const v = parseValue(depth + 1);
        Object.defineProperty(obj, key, { value: v, enumerable: true, writable: true, configurable: true });
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === '}') {
          i++;
          return obj;
        }
        fail('expected "," or "}"');
      }
    }
    if (ch === '[') {
      i++;
      const arr: unknown[] = [];
      ws();
      if (text[i] === ']') {
        i++;
        return arr;
      }
      for (;;) {
        arr.push(parseValue(depth + 1));
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === ']') {
          i++;
          return arr;
        }
        fail('expected "," or "]"');
      }
    }
    if (ch === '"') return parseString();
    const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 400));
    if (!m) return fail('unexpected token');
    const tok = m[0];
    // Our documents carry only small integers (amounts are strings). Reject fractions/exponents
    // and unsafe integers at the token level: Number conversion would silently round them
    // (e.g. 2.00000000000000001 -> 2, 1e-400 -> 0) and make a forged value look valid.
    if (tok !== 'true' && tok !== 'false' && tok !== 'null') {
      if (!/^-?(?:0|[1-9]\d*)$/.test(tok)) fail('only integer numbers are allowed');
      if (tok === '-0' || !Number.isSafeInteger(Number(tok))) fail('number out of safe integer range');
    }
    i += tok.length;
    return JSON.parse(tok);
  };
  const value = parseValue(0);
  ws();
  if (i !== text.length) fail('trailing data');
  return value;
}
