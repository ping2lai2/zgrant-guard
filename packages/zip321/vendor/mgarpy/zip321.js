// zip321.js — dependency-free ZIP-321 payment request URI builder/parser.
//
// Implements the ZIP-321 grammar and semantics (https://zips.z.cash/zip-0321):
// single + multi-payment URIs, zatoshi-exact BigInt amounts, base64url memos
// (<=512 bytes, shielded receivers only), req- parameter rejection, paramindex
// rules, typed error codes, reusable JSON test vectors, and full address
// validation: transparent (Base58Check), Sapling (Bech32), and Unified
// Addresses decoded per ZIP-316 (Bech32m + F4Jumble + receiver parsing, so
// memo permission follows the actual shielded receivers present). Sprout
// addresses are rejected per ZIP-321.
//
// No npm dependencies. SHA-256 (needed only for the Base58Check checksum) is
// implemented below so the file also runs unchanged in browsers.

'use strict';

// ---------------------------------------------------------------------------
// SHA-256 (compact, public-domain style implementation for Base58Check)
// ---------------------------------------------------------------------------
const SHA256_K = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
];
function sha256(bytes) {
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  let h0=0x6a09e667,h1=0xbb67ae85,h2=0x3c6ef372,h3=0xa54ff53a,h4=0x510e527f,h5=0x9b05688c,h6=0x1f83d9ab,h7=0x5be0cd19;
  const bitLen = bytes.length * 8;
  const withOne = bytes.length + 1;
  const paddedLen = withOne + ((64 - (withOne % 64) + 56) % 64) + 8;
  const msg = new Uint8Array(paddedLen);
  msg.set(bytes); msg[bytes.length] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(paddedLen - 4, bitLen >>> 0);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000));
  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i-15],7) ^ rotr(w[i-15],18) ^ (w[i-15] >>> 3);
      const s1 = rotr(w[i-2],17) ^ rotr(w[i-2],19) ^ (w[i-2] >>> 10);
      w[i] = (w[i-16] + s0 + w[i-7] + s1) >>> 0;
    }
    let a=h0,b=h1,c=h2,d=h3,e=h4,f=h5,g=h6,h=h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e,6) ^ rotr(e,11) ^ rotr(e,25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a,2) ^ rotr(a,13) ^ rotr(a,22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
    }
    h0=(h0+a)>>>0; h1=(h1+b)>>>0; h2=(h2+c)>>>0; h3=(h3+d)>>>0;
    h4=(h4+e)>>>0; h5=(h5+f)>>>0; h6=(h6+g)>>>0; h7=(h7+h)>>>0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  [h0,h1,h2,h3,h4,h5,h6,h7].forEach((v, i) => odv.setUint32(i * 4, v));
  return out;
}

// ---------------------------------------------------------------------------
// Base58Check (transparent addresses)
// ---------------------------------------------------------------------------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Decode(str) {
  if (!str || /[^1-9A-HJ-NP-Za-km-z]/.test(str)) return null;
  let n = 0n;
  for (const ch of str) n = n * 58n + BigInt(B58.indexOf(ch));
  const body = [];
  while (n > 0n) { body.unshift(Number(n & 0xffn)); n >>= 8n; }
  let zeros = 0; while (zeros < str.length && str[zeros] === '1') zeros++;
  return new Uint8Array([...Array(zeros).fill(0), ...body]);
}
function isValidTransparentAddress(addr) {
  const raw = base58Decode(addr);
  if (!raw || raw.length !== 26) return false; // 2 prefix + 20 hash + 4 checksum
  const payload = raw.slice(0, 22), check = raw.slice(22);
  const expect = sha256(sha256(payload)).slice(0, 4);
  if (!check.every((b, i) => b === expect[i])) return false;
  const p0 = payload[0], p1 = payload[1];
  // mainnet P2PKH 0x1CB8, P2SH 0x1CBD; testnet P2PKH 0x1D25, P2SH 0x1CBA
  return (p0 === 0x1c && (p1 === 0xb8 || p1 === 0xbd)) || (p0 === 0x1d && p1 === 0x25) || (p0 === 0x1c && p1 === 0xba);
}

// ---------------------------------------------------------------------------
// Bech32 / Bech32m (Sapling + Unified addresses)
// ---------------------------------------------------------------------------
const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bech32Polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}
function bech32HrpExpand(hrp) {
  const out = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}
function bech32Verify(addr, encoding) {
  // encoding: 'bech32' (const 1) or 'bech32m' (const 0x2bc830a3)
  if (addr.length < 8 || addr.length > 512) return false;
  if (addr.toLowerCase() !== addr && addr.toUpperCase() !== addr) return false;
  const s = addr.toLowerCase();
  const pos = s.lastIndexOf('1');
  if (pos < 1 || pos + 7 > s.length) return false;
  const hrp = s.slice(0, pos);
  const data = [];
  for (const c of s.slice(pos + 1)) {
    const v = BECH32_CHARSET.indexOf(c);
    if (v === -1) return false;
    data.push(v);
  }
  const expect = encoding === 'bech32m' ? 0x2bc830a3 : 1;
  return bech32Polymod([...bech32HrpExpand(hrp), ...data]) === expect;
}
// ---------------------------------------------------------------------------
// Typed errors (stable codes for wallet/POS integration)
// ---------------------------------------------------------------------------
function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  throw e;
}

// ---------------------------------------------------------------------------
// BLAKE2b (personalized, variable output) — needed for ZIP-316 F4Jumble
// ---------------------------------------------------------------------------
const BLAKE2B_IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];
const BLAKE2B_SIGMA = [
  [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],
  [14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3],
  [11,8,12,0,5,2,15,13,10,14,3,6,7,1,9,4],
  [7,9,3,1,13,12,11,14,2,6,5,10,4,0,15,8],
  [9,0,5,7,2,4,10,15,14,1,11,12,6,8,3,13],
  [2,12,6,10,0,11,8,3,4,13,7,5,15,14,1,9],
  [12,5,1,15,14,13,4,10,0,7,6,3,9,2,8,11],
  [13,11,7,14,12,1,3,9,5,0,15,4,8,6,2,10],
  [6,15,14,9,11,3,0,8,12,2,13,7,1,4,10,5],
  [10,2,8,4,7,6,1,5,15,11,9,14,3,12,13,0],
  [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],
  [14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3],
];
const MASK64 = (1n << 64n) - 1n;
function blake2b(input, outLen, personalization) {
  const rotr = (x, n) => ((x >> BigInt(n)) | (x << BigInt(64 - n))) & MASK64;
  const h = [...BLAKE2B_IV];
  // Parameter block: digest_length, key_length=0, fanout=1, depth=1, personalization
  const param = new Uint8Array(64);
  param[0] = outLen; param[2] = 1; param[3] = 1;
  if (personalization) param.set(personalization.slice(0, 16), 48);
  for (let i = 0; i < 8; i++) {
    let v = 0n;
    for (let j = 7; j >= 0; j--) v = (v << 8n) | BigInt(param[i * 8 + j]);
    h[i] ^= v;
  }
  const G = (v, a, b, c, d, x, y) => {
    v[a] = (v[a] + v[b] + x) & MASK64; v[d] = rotr(v[d] ^ v[a], 32);
    v[c] = (v[c] + v[d]) & MASK64; v[b] = rotr(v[b] ^ v[c], 24);
    v[a] = (v[a] + v[b] + y) & MASK64; v[d] = rotr(v[d] ^ v[a], 16);
    v[c] = (v[c] + v[d]) & MASK64; v[b] = rotr(v[b] ^ v[c], 63);
  };
  const compress = (block, t, last) => {
    const m = [];
    for (let i = 0; i < 16; i++) {
      let v = 0n;
      for (let j = 7; j >= 0; j--) v = (v << 8n) | BigInt(block[i * 8 + j]);
      m.push(v);
    }
    const v = [...h, ...BLAKE2B_IV];
    v[12] ^= BigInt(t) & MASK64; v[13] ^= (BigInt(t) >> 64n) & MASK64;
    if (last) v[14] ^= MASK64;
    for (let r = 0; r < 12; r++) {
      const s = BLAKE2B_SIGMA[r];
      G(v,0,4,8,12,m[s[0]],m[s[1]]); G(v,1,5,9,13,m[s[2]],m[s[3]]);
      G(v,2,6,10,14,m[s[4]],m[s[5]]); G(v,3,7,11,15,m[s[6]],m[s[7]]);
      G(v,0,5,10,15,m[s[8]],m[s[9]]); G(v,1,6,11,12,m[s[10]],m[s[11]]);
      G(v,2,7,8,13,m[s[12]],m[s[13]]); G(v,3,4,9,14,m[s[14]],m[s[15]]);
    }
    for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  };
  let offset = 0;
  while (input.length - offset > 128) {
    compress(input.subarray(offset, offset + 128), offset + 128, false);
    offset += 128;
  }
  const lastBlock = new Uint8Array(128);
  lastBlock.set(input.subarray(offset));
  compress(lastBlock, input.length, true);
  const out = new Uint8Array(outLen);
  for (let i = 0; i < outLen; i++) out[i] = Number((h[Math.floor(i / 8)] >> BigInt(8 * (i % 8))) & 0xffn);
  return out;
}

// ---------------------------------------------------------------------------
// ZIP-316 Unified Addresses: Bech32m decode, F4Jumble, receiver parsing
// ---------------------------------------------------------------------------
function bech32mDecode(addr) {
  if (addr.toLowerCase() !== addr && addr.toUpperCase() !== addr) return null;
  const s = addr.toLowerCase();
  const pos = s.lastIndexOf('1');
  if (pos < 1 || pos + 7 > s.length) return null;
  const hrp = s.slice(0, pos);
  const data = [];
  for (const c of s.slice(pos + 1)) {
    const v = BECH32_CHARSET.indexOf(c);
    if (v === -1) return null;
    data.push(v);
  }
  if (bech32Polymod([...bech32HrpExpand(hrp), ...data]) !== 0x2bc830a3) return null;
  // 5-bit -> 8-bit; incomplete final group must be <=4 bits and all zero
  const bytes = [];
  let acc = 0, bits = 0;
  for (const v of data.slice(0, -6)) {
    acc = (acc << 5) | v; bits += 5;
    while (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff); }
  }
  if (bits > 4 || (acc & ((1 << bits) - 1)) !== 0) return null;
  return { hrp, bytes: new Uint8Array(bytes) };
}
function bech32mEncode(hrp, bytes) {
  const data = [];
  let acc = 0, bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; data.push((acc >> bits) & 31); }
  }
  if (bits > 0) data.push((acc << (5 - bits)) & 31);
  const pm = bech32Polymod([...bech32HrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 0x2bc830a3;
  const checksum = [0, 1, 2, 3, 4, 5].map(i => (pm >> (5 * (5 - i))) & 31);
  return hrp + '1' + [...data, ...checksum].map(v => BECH32_CHARSET[v]).join('');
}
const asciiBytes = (s) => Uint8Array.from(s, c => c.charCodeAt(0));
function f4jumbleH(i, u, outLen) {
  const person = new Uint8Array(16);
  person.set(asciiBytes('UA_F4Jumble_H')); person[13] = i;
  return blake2b(u, outLen, person);
}
function f4jumbleG(i, u, outLen) {
  const out = [];
  for (let j = 0; out.length < outLen; j++) {
    const person = new Uint8Array(16);
    person.set(asciiBytes('UA_F4Jumble_G')); person[13] = i;
    person[14] = j & 0xff; person[15] = (j >> 8) & 0xff;
    out.push(...blake2b(u, 64, person));
  }
  return new Uint8Array(out.slice(0, outLen));
}
const xorBytes = (a, b) => a.map((v, i) => v ^ b[i]);
function f4jumble(M) {
  const lL = Math.min(64, Math.floor(M.length / 2));
  const lR = M.length - lL;
  const a = M.subarray(0, lL), b = M.subarray(lL);
  const x = xorBytes(b, f4jumbleG(0, a, lR));
  const y = xorBytes(a, f4jumbleH(0, x, lL));
  const d = xorBytes(x, f4jumbleG(1, y, lR));
  const c = xorBytes(y, f4jumbleH(1, d, lL));
  return new Uint8Array([...c, ...d]);
}
function f4jumbleInverse(M) {
  const lL = Math.min(64, Math.floor(M.length / 2));
  const lR = M.length - lL;
  const c = M.subarray(0, lL), d = M.subarray(lL);
  const y = xorBytes(c, f4jumbleH(1, d, lL));
  const x = xorBytes(d, f4jumbleG(1, y, lR));
  const a = xorBytes(y, f4jumbleH(0, x, lL));
  const b = xorBytes(x, f4jumbleG(0, a, lR));
  return new Uint8Array([...a, ...b]);
}
function readCompactSize(bytes, offset) {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  if (first < 0xfd) return { value: first, next: offset + 1 };
  if (first === 0xfd && offset + 2 < bytes.length) return { value: bytes[offset + 1] | (bytes[offset + 2] << 8), next: offset + 3 };
  if (first === 0xfe && offset + 4 < bytes.length) {
    let v = 0; for (let i = 0; i < 4; i++) v |= bytes[offset + 1 + i] << (8 * i);
    return { value: v >>> 0, next: offset + 5 };
  }
  return null; // 0xff (u64) not needed: values must be <= 0x2000000
}
const RECEIVER_KINDS = { 0x00: 'transparent-p2pkh', 0x01: 'transparent-p2sh', 0x02: 'sapling', 0x03: 'orchard' };
const RECEIVER_LENGTHS = { 0x00: 20, 0x01: 20, 0x02: 43, 0x03: 43 };
function decodeUnifiedAddress(addr) {
  const decoded = bech32mDecode(addr);
  if (!decoded) fail('ADDRESS_INVALID', `invalid Unified Address encoding: ${addr}`);
  const { hrp, bytes } = decoded;
  if (hrp !== 'u' && hrp !== 'utest') fail('ADDRESS_INVALID', `unexpected Unified Address HRP: ${hrp}`);
  if (bytes.length < 38) fail('ADDRESS_INVALID', 'Unified Address too short');
  const raw = f4jumbleInverse(bytes);
  const padding = new Uint8Array(16);
  padding.set(asciiBytes(hrp));
  if (!raw.slice(-16).every((b, i) => b === padding[i])) fail('ADDRESS_INVALID', 'Unified Address padding mismatch');
  const items = raw.slice(0, -16);
  const receivers = [];
  let offset = 0, lastTypecode = -1;
  while (offset < items.length) {
    const tc = readCompactSize(items, offset);
    if (!tc || tc.value > 0x2000000) fail('ADDRESS_INVALID', 'invalid receiver typecode');
    const len = readCompactSize(items, tc.next);
    if (!len || len.value > 0x2000000 || len.next + len.value > items.length) fail('ADDRESS_INVALID', 'invalid receiver length');
    if (tc.value <= lastTypecode) fail('ADDRESS_INVALID', 'receivers not in ascending typecode order or duplicated');
    lastTypecode = tc.value;
    const receiverBytes = items.slice(len.next, len.next + len.value);
    const expectedLen = RECEIVER_LENGTHS[tc.value];
    if (expectedLen !== undefined && len.value !== expectedLen) fail('ADDRESS_INVALID', `receiver 0x${tc.value.toString(16)} must be ${expectedLen} bytes`);
    receivers.push({ typecode: tc.value, kind: RECEIVER_KINDS[tc.value] ?? 'unknown', bytes: receiverBytes });
    offset = len.next + len.value;
  }
  if (receivers.length === 0) fail('ADDRESS_INVALID', 'Unified Address has no receivers');
  const typecodes = receivers.map(r => r.typecode);
  if (typecodes.includes(0x00) && typecodes.includes(0x01)) fail('ADDRESS_INVALID', 'Unified Address contains both P2PKH and P2SH receivers');
  const hasShieldedReceiver = typecodes.some(t => t === 0x02 || t === 0x03);
  if (!hasShieldedReceiver) fail('ADDRESS_INVALID', 'Revision 0 Unified Address must contain a shielded receiver');
  return { network: hrp === 'u' ? 'mainnet' : 'testnet', receivers, hasShieldedReceiver };
}
function encodeUnifiedAddress(receivers, network = 'mainnet') {
  const hrp = network === 'mainnet' ? 'u' : 'utest';
  const sorted = [...receivers].sort((x, y) => x.typecode - y.typecode);
  const items = [];
  for (const r of sorted) {
    if (r.typecode >= 0xfd || r.bytes.length >= 0xfd) fail('ADDRESS_INVALID', 'receiver too large for prototype encoder');
    items.push(r.typecode, r.bytes.length, ...r.bytes);
  }
  const padding = new Uint8Array(16);
  padding.set(asciiBytes(hrp));
  return bech32mEncode(hrp, f4jumble(new Uint8Array([...items, ...padding])));
}

function classifyAddress(addr) {
  if (typeof addr !== 'string' || !/^[A-Za-z0-9]+$/.test(addr)) return null;
  const lower = addr.toLowerCase();
  if (lower.startsWith('zc')) return 'sprout'; // must be rejected by caller
  if (lower.startsWith('zs1') || lower.startsWith('ztestsapling1')) {
    return bech32Verify(addr, 'bech32') ? 'sapling' : null;
  }
  if (lower.startsWith('u1') || lower.startsWith('utest1')) {
    try { decodeUnifiedAddress(addr); return 'unified'; } catch { return null; }
  }
  if (isValidTransparentAddress(addr)) return 'transparent';
  return null;
}
function memoPermitted(addr, kind) {
  if (kind === 'sapling') return true;
  if (kind === 'unified') {
    try { return decodeUnifiedAddress(addr).hasShieldedReceiver; } catch { return false; }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Amounts (zatoshi-exact, BigInt)
// ---------------------------------------------------------------------------
const ZATOSHI_PER_ZEC = 100000000n;
const MAX_ZEC = 21000000n;
function parseAmount(str) {
  // Grammar: 1*DIGIT [ "." 1*8DIGIT ]; leading/trailing zeros ignored.
  if (!/^\d+(\.\d{1,8})?$/.test(str)) fail('AMOUNT_INVALID', `invalid amount: ${str}`);
  const [whole, frac = ''] = str.split('.');
  const zatoshi = BigInt(whole) * ZATOSHI_PER_ZEC + BigInt((frac + '00000000').slice(0, 8) || '0');
  if (zatoshi > MAX_ZEC * ZATOSHI_PER_ZEC) fail('AMOUNT_TOO_LARGE', `amount exceeds 21M ZEC: ${str}`);
  return zatoshi;
}
function formatAmount(zatoshi) {
  const whole = zatoshi / ZATOSHI_PER_ZEC;
  const frac = (zatoshi % ZATOSHI_PER_ZEC).toString().padStart(8, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

// ---------------------------------------------------------------------------
// Memo (base64url, unpadded, <=512 bytes decoded)
// ---------------------------------------------------------------------------
function encodeMemo(text) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 512) fail('MEMO_TOO_LONG', 'memo exceeds 512 bytes');
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decodeMemo(b64url) {
  if (/[+/=]/.test(b64url)) fail('MEMO_INVALID_BASE64URL', 'memo must be base64url without padding');
  if (!/^[A-Za-z0-9_-]*$/.test(b64url)) fail('MEMO_INVALID_BASE64URL', 'memo is not valid base64url');
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  let bin;
  try { bin = atob(b64); } catch { fail('MEMO_INVALID_BASE64URL', 'memo is not valid base64url'); }
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  if (bytes.length > 512) fail('MEMO_TOO_LONG', 'memo exceeds 512 bytes');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { fail('MEMO_INVALID_UTF8', 'memo is not valid UTF-8'); }
}

// ---------------------------------------------------------------------------
// req-asset (ZIP-227 custom assets, version 0x00)
// ---------------------------------------------------------------------------
function parseReqAsset(b64url) {
  if (/[+/=]/.test(b64url) || !/^[A-Za-z0-9_-]*$/.test(b64url)) fail('REQ_ASSET_INVALID', 'req-asset is not valid base64url');
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  let bin;
  try { bin = atob(b64); } catch { fail('REQ_ASSET_INVALID', 'req-asset is not valid base64url'); }
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  if (bytes.length < 9 || bytes[0] !== 0x00) fail('REQ_ASSET_INVALID', 'unsupported req-asset version');
  let amount = 0n;
  for (let i = 8; i >= 1; i--) amount = (amount << 8n) | BigInt(bytes[i]);
  return { amount, assetIdBytes: bytes.slice(9) };
}

// ---------------------------------------------------------------------------
// URI parsing
// ---------------------------------------------------------------------------
const KNOWN_PARAMS = new Set(['address', 'amount', 'memo', 'label', 'message', 'req-asset']);
function parsePaymentURI(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('zcash:')) fail('URI_INVALID', 'URI must start with zcash:');
  const rest = uri.slice('zcash:'.length);
  const qPos = rest.indexOf('?');
  const hierAddr = qPos === -1 ? rest : rest.slice(0, qPos);
  const query = qPos === -1 ? '' : rest.slice(qPos + 1);
  if (hierAddr && !/^[A-Za-z0-9]+$/.test(hierAddr)) fail('ADDRESS_INVALID', 'invalid address in URI path');
  if (!hierAddr && !query) fail('URI_INVALID', 'empty payment request');

  const payments = new Map(); // index ('' or number string) -> payment object
  const seen = new Set();
  const getPayment = (idx) => {
    if (!payments.has(idx)) payments.set(idx, { index: idx });
    return payments.get(idx);
  };
  if (hierAddr) getPayment('').address = hierAddr;

  if (query) {
    for (const pair of query.split('&')) {
      if (!pair) fail('URI_INVALID', 'empty parameter');
      const eq = pair.indexOf('=');
      const rawName = eq === -1 ? pair : pair.slice(0, eq);
      const value = eq === -1 ? '' : pair.slice(eq + 1);
      const m = rawName.match(/^([A-Za-z][A-Za-z0-9+-]*?)(\.\d+)?$/);
      if (!m) fail('URI_INVALID', `invalid parameter name: ${rawName}`);
      const name = m[1];
      let idx = '';
      if (m[2]) {
        const digits = m[2].slice(1);
        if (!/^[1-9]\d{0,3}$/.test(digits)) fail('URI_INVALID', `invalid paramindex: ${rawName}`);
        idx = digits;
      }
      const key = `${name}.${idx}`;
      if (seen.has(key)) fail('PARAM_DUPLICATE', `duplicate parameter: ${rawName}`);
      seen.add(key);
      if (name.startsWith('req-') && name !== 'req-asset') fail('REQ_PARAM_UNKNOWN', `unknown required parameter: ${name}`);
      const p = getPayment(idx);
      switch (name) {
        case 'address':
          if (!/^[A-Za-z0-9]+$/.test(value)) fail('ADDRESS_INVALID', 'invalid address parameter');
          if (p.address) fail('PARAM_DUPLICATE', 'duplicate address for payment');
          p.address = value;
          break;
        case 'amount': p.amountZatoshi = parseAmount(value); break;
        case 'memo': p.memo = decodeMemo(value); p.memoEncoded = value; break;
        case 'label': p.label = decodeQchar(value); break;
        case 'message': p.message = decodeQchar(value); break;
        case 'req-asset': p.asset = parseReqAsset(value); break;
        default: (p.otherParams ??= {})[name] = decodeQchar(value); break;
      }
    }
  }

  const list = [...payments.values()].sort((a, b) => (a.index === '' ? -1 : b.index === '' ? 1 : Number(a.index) - Number(b.index)));
  for (const p of list) {
    if (!p.address) fail('ADDRESS_MISSING', `payment ${p.index || '(first)'} has parameters but no address`);
    const kind = classifyAddress(p.address);
    if (!kind) fail('ADDRESS_INVALID', `invalid Zcash address: ${p.address}`);
    if (kind === 'sprout') fail('ADDRESS_INVALID', 'Sprout addresses must not be used in payment requests');
    p.addressKind = kind;
    if (kind === 'unified') p.receivers = decodeUnifiedAddress(p.address).receivers.map(r => ({ typecode: r.typecode, kind: r.kind }));
    if (p.amountZatoshi !== undefined && p.asset) fail('PARAM_CONFLICT', 'amount and req-asset conflict at same payment');
    if (p.memo !== undefined && !memoPermitted(p.address, kind)) fail('MEMO_NOT_SUPPORTED', 'memo is not permitted for this address (no shielded receiver)');
    if (p.asset && kind !== 'unified') fail('REQ_ASSET_INVALID', 'custom asset payments require a Unified Address');
  }
  const totalZatoshi = list.reduce((sum, p) => sum + (p.amountZatoshi ?? 0n), 0n);
  return { payments: list, totalZatoshi };
}
function decodeQchar(value) {
  try { return decodeURIComponent(value); } catch { fail('URI_INVALID', 'invalid percent-encoding'); }
}
function encodeQchar(text) {
  return encodeURIComponent(text);
}

// ---------------------------------------------------------------------------
// URI building
// ---------------------------------------------------------------------------
function buildPaymentURI(payments) {
  if (!Array.isArray(payments) || payments.length === 0) fail('URI_INVALID', 'at least one payment is required');
  const parts = [];
  payments.forEach((p, i) => {
    const kind = classifyAddress(p.address);
    if (!kind) fail('ADDRESS_INVALID', `invalid Zcash address: ${p.address}`);
    if (kind === 'sprout') fail('ADDRESS_INVALID', 'Sprout addresses must not be used in payment requests');
    const idx = i === 0 ? '' : `.${i}`;
    const amountZatoshi = p.amountZatoshi !== undefined ? BigInt(p.amountZatoshi)
      : p.amount !== undefined ? parseAmount(String(p.amount)) : undefined;
    if (amountZatoshi !== undefined && p.asset) fail('PARAM_CONFLICT', 'amount and req-asset conflict at same payment');
    if (p.memo !== undefined && !memoPermitted(p.address, kind)) fail('MEMO_NOT_SUPPORTED', 'memo is not permitted for this address (no shielded receiver)');
    if (payments.length > 1 || i > 0) parts.push(`address${idx}=${p.address}`);
    if (amountZatoshi !== undefined) parts.push(`amount${idx}=${formatAmount(amountZatoshi)}`);
    if (p.memo !== undefined) parts.push(`memo${idx}=${encodeMemo(p.memo)}`);
    if (p.label !== undefined) parts.push(`label${idx}=${encodeQchar(p.label)}`);
    if (p.message !== undefined) parts.push(`message${idx}=${encodeQchar(p.message)}`);
  });
  const base = payments.length === 1 ? `zcash:${payments[0].address}` : 'zcash:';
  return parts.length ? `${base}?${parts.join('&')}` : base;
}

// ---------------------------------------------------------------------------
// Reusable JSON test vectors (cross-implementation conformance)
// ---------------------------------------------------------------------------
function testVectors() {
  const SAPLING = 'ztestsapling10yy2ex5dcqkclhc7z7yrnjq2z6feyjad56ptwlfgmy77dmaqqrl9gyhprdx59qgmsnyfska2kez';
  const TRANSPARENT = 'tmEZhbWHTpdKMw5it8YDspUXSMGQyFwovpU';
  return [
    { name: 'spec example 1: shielded payment with memo + message', uri: `zcash:${SAPLING}?amount=1&memo=VGhpcyBpcyBhIHNpbXBsZSBtZW1vLg&message=Thank%20you%20for%20your%20purchase`, valid: true, totalZatoshi: '100000000' },
    { name: 'spec example 2: transparent + shielded multi-payment', uri: `zcash:?address=${TRANSPARENT}&amount=123.456&address.1=${SAPLING}&amount.1=0.789&memo.1=VGhpcyBpcyBhIHVuaWNvZGUgbWVtbyDinKjwn6aE8J-PhvCfjok`, valid: true, totalZatoshi: '12424500000' },
    { name: 'memo on transparent address', uri: `zcash:${TRANSPARENT}?amount=1&memo=VGhpcyBpcyBhIHNpbXBsZSBtZW1vLg`, valid: false, errorCode: 'MEMO_NOT_SUPPORTED' },
    { name: 'unknown req- parameter', uri: `zcash:${SAPLING}?amount=1&req-foo=bar`, valid: false, errorCode: 'REQ_PARAM_UNKNOWN' },
    { name: 'duplicate parameter', uri: `zcash:${SAPLING}?amount=1&amount=2`, valid: false, errorCode: 'PARAM_DUPLICATE' },
    { name: 'amount with 9 decimal places', uri: `zcash:${SAPLING}?amount=0.123456789`, valid: false, errorCode: 'AMOUNT_INVALID' },
    { name: 'amount above 21M ZEC', uri: `zcash:${SAPLING}?amount=21000000.00000001`, valid: false, errorCode: 'AMOUNT_TOO_LARGE' },
    { name: 'memo with standard base64 padding', uri: `zcash:${SAPLING}?memo=VGhpcyBpcyBhIHNpbXBsZSBtZW1vLg==`, valid: false, errorCode: 'MEMO_INVALID_BASE64URL' },
    { name: 'parameters without address', uri: `zcash:?amount.1=1&address=${SAPLING}`, valid: false, errorCode: 'ADDRESS_MISSING' },
    { name: 'paramindex with leading zero', uri: `zcash:?address=${SAPLING}&amount.01=1`, valid: false, errorCode: 'URI_INVALID' },
  ];
}

module.exports = { parsePaymentURI, buildPaymentURI, parseAmount, formatAmount, encodeMemo, decodeMemo, classifyAddress, decodeUnifiedAddress, encodeUnifiedAddress, memoPermitted, testVectors, blake2b };
