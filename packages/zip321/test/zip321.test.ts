// Tests for @zpi/zip321.
// Spec vectors: ZIP-321 (zcash/zips@7b9e678) and Mgarpy/shielded-zec-checkout
// @887c6fb2441801351d3709fdcc6206e2fac9a06d (MIT; see vendor/mgarpy/NOTICE and
// LICENSE). Addresses and memos are synthetic testnet/mainnet fixtures.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { parseZip321, buildZip321, encodeMemo, classifyAddress } from '../src/index.ts';
import type { Zip321Result, Zip321Issue, Zip321Code } from '../src/index.ts';

const SAPLING_TEST = 'ztestsapling10yy2ex5dcqkclhc7z7yrnjq2z6feyjad56ptwlfgmy77dmaqqrl9gyhprdx59qgmsnyfska2kez';
const TRANSPARENT_TEST = 'tmEZhbWHTpdKMw5it8YDspUXSMGQyFwovpU';

interface VendorModule {
  encodeUnifiedAddress: (receivers: Array<{ typecode: number; bytes: Uint8Array }>, network: string) => string;
}
const vendorRequire = createRequire(import.meta.url);
const mgarpyVendor = vendorRequire('../vendor/mgarpy/zip321.js') as VendorModule;
const UNIFIED_TEST = mgarpyVendor.encodeUnifiedAddress(
  [
    { typecode: 0x03, bytes: new Uint8Array(43).fill(7) },
    { typecode: 0x00, bytes: new Uint8Array(20).fill(3) },
  ],
  'testnet'
);
const UNIFIED_MAIN = mgarpyVendor.encodeUnifiedAddress(
  [{ typecode: 0x02, bytes: new Uint8Array(43).fill(9) }],
  'mainnet'
);

interface MgarpyVectors {
  spec: string;
  vectors: Array<{ name: string; uri: string; valid: boolean; totalZatoshi?: string; errorCode?: string }>;
}
const mgarpyVectors = JSON.parse(
  readFileSync(new URL('../vendor/mgarpy/zip321-vectors.json', import.meta.url), 'utf8')
) as MgarpyVectors;

function codes(result: Zip321Result): Zip321Code[] {
  return result.issues.map((i) => i.code);
}
function errors(result: Zip321Result): Zip321Issue[] {
  return result.issues.filter((i) => i.level === 'error' || i.level === 'unsupported');
}
const ISSUE_KEYS = new Set(['code', 'level', 'paymentIndex']);
function assertNoEcho(result: Zip321Result, sensitive: string[]): void {
  const json = JSON.stringify(result.issues);
  for (const value of sensitive) {
    if (value && value.length > 3) {
      assert.equal(json.includes(value), false, 'issues must not contain input or address/value text');
    }
  }
  for (const issue of result.issues) {
    for (const key of Object.keys(issue)) {
      assert.ok(ISSUE_KEYS.has(key), `unexpected issue field ${key}`);
    }
    assert.ok(['error', 'warning', 'unsupported'].includes(issue.level));
  }
}

function corruptLast(addr: string): string {
  const charset = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const last = addr[addr.length - 1];
  const next = charset[(charset.indexOf(last) + 1) % charset.length];
  return addr.slice(0, -1) + next;
}

// Minimal Bech32/Bech32m encoders for synthetic addresses.
const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bech32Polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}
function bech32Encode(hrp: string, bytes: Uint8Array, encoding: 'bech32' | 'bech32m' = 'bech32'): string {
  const data: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      data.push((acc >> bits) & 31);
    }
  }
  if (bits > 0) data.push((acc << (5 - bits)) & 31);
  const hrpExpand = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  const constant = encoding === 'bech32m' ? 0x2bc830a3 : 1;
  const pm = bech32Polymod([...hrpExpand, ...data, 0, 0, 0, 0, 0, 0]) ^ constant;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (pm >> (5 * (5 - i))) & 31);
  return hrp + '1' + [...data, ...checksum].map((v) => BECH32_CHARSET[v]).join('');
}

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const byte of bytes) n = (n << 8n) | BigInt(byte);
  let out = '';
  while (n > 0n) {
    out = BASE58_ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = '1' + out;
  }
  return out;
}

function base58CheckEncode(prefix: number[], payload: Uint8Array): string {
  const body = new Uint8Array(prefix.length + payload.length);
  body.set(prefix, 0);
  body.set(payload, prefix.length);
  const first = createHash('sha256').update(body).digest();
  const checksum = createHash('sha256').update(first).digest().subarray(0, 4);
  const full = new Uint8Array(body.length + 4);
  full.set(body, 0);
  full.set(checksum, body.length);
  return base58Encode(full);
}

const TRANSPARENT_MAIN = base58CheckEncode([0x1c, 0xb8], new Uint8Array(20).fill(3));
const TRANSPARENT_MAIN_P2SH = base58CheckEncode([0x1c, 0xbd], new Uint8Array(20).fill(3));
const TRANSPARENT_TEST_P2SH = base58CheckEncode([0x1c, 0xba], new Uint8Array(20).fill(3));
const TEX_MAIN = 'tex1s2rt77ggv6q989lr49rkgzmh5slsksa9khdgte';
const TEX_TESTNET = bech32Encode('textest', new Uint8Array(20).fill(7), 'bech32m');
const VALID_ASSET =
  'AEcnAAAAAAAAAADerb7v3q2-796tvu_erb7v3q2-796tvu_erb7v3q2-7xEiM0RVZneImQCqu8zd7v8AESIzRFVmd4iZqrvM3e7_';

test('vendored Mgarpy attribution files are present', () => {
  const notice = readFileSync(new URL('../vendor/mgarpy/NOTICE', import.meta.url), 'utf8');
  const license = readFileSync(new URL('../vendor/mgarpy/LICENSE', import.meta.url), 'utf8');
  assert.ok(notice.includes('Mgarpy/shielded-zec-checkout'));
  assert.ok(notice.includes('887c6fb2441801351d3709fdcc6206e2fac9a06d'));
  assert.ok(notice.includes('MIT'));
  assert.ok(license.includes('MIT License'));
  assert.ok(license.includes('Mgarpy'));
});

test('vendored Mgarpy ZIP-321 vectors', () => {
  assert.equal(mgarpyVectors.spec, 'ZIP-321');
  assert.equal(mgarpyVectors.vectors.length, 10);
  const errorMap: Record<string, Zip321Code> = {
    MEMO_NOT_SUPPORTED: 'memo-transparent',
    REQ_PARAM_UNKNOWN: 'req-unsupported',
    PARAM_DUPLICATE: 'param-duplicate',
    AMOUNT_INVALID: 'amount-invalid',
    AMOUNT_TOO_LARGE: 'amount-range',
    MEMO_INVALID_BASE64URL: 'memo-not-base64url',
    ADDRESS_MISSING: 'address-missing',
    URI_INVALID: 'index-invalid',
  };
  for (const v of mgarpyVectors.vectors) {
    const r = parseZip321(v.uri);
    if (v.valid) {
      assert.deepEqual(errors(r), [], `${v.name}: unexpected issues`);
      const total = r.payments.reduce((sum, p) => sum + (p.amountZat ?? 0n), 0n);
      assert.equal(total.toString(), v.totalZatoshi, `${v.name}: total`);
    } else {
      const expected = errorMap[v.errorCode ?? ''];
      assert.ok(expected, `unmapped Mgarpy error code ${v.errorCode}`);
      assert.ok(codes(r).includes(expected), `${v.name}: expected ${expected}, got ${codes(r).join(',')}`);
      if (expected === 'req-unsupported') {
        assert.ok(r.issues.some((i) => i.code === 'req-unsupported' && i.level === 'unsupported'));
      }
      assertNoEcho(r, [v.uri, ...r.payments.map((p) => p.address).filter((a) => a.length > 0)]);
    }
  }

  // Spec example 1 details.
  const first = parseZip321(mgarpyVectors.vectors[0].uri);
  assert.equal(first.payments[0].index, 0);
  assert.equal(first.payments[0].address, SAPLING_TEST);
  assert.equal(first.payments[0].addressKind, 'sapling');
  assert.equal(first.payments[0].amountZat, 100000000n);
  assert.equal(new TextDecoder().decode(first.payments[0].memoBytes), 'This is a simple memo.');
  assert.equal(first.payments[0].message, 'Thank you for your purchase');
  assert.deepEqual(first.payments[0].other, {});

  // Spec example 2 details.
  const second = parseZip321(mgarpyVectors.vectors[1].uri);
  assert.deepEqual(second.payments.map((p) => p.index), [0, 1]);
  assert.deepEqual(second.payments.map((p) => p.addressKind), ['transparent', 'sapling']);
  assert.equal(second.payments[0].amountZat, 12345600000n);
  assert.equal(second.payments[1].amountZat, 78900000n);
  assert.equal(new TextDecoder().decode(second.payments[1].memoBytes), 'This is a unicode memo ✨🦄🏆🎉');
});

test('scheme: case-insensitive with scheme-case warning; wrong scheme rejected', () => {
  assert.deepEqual(parseZip321(`zcash:${SAPLING_TEST}?amount=1`).issues, []);
  for (const scheme of ['Zcash:', 'ZCASH:', 'zCaSh:']) {
    const r = parseZip321(`${scheme}${SAPLING_TEST}?amount=1`);
    assert.ok(r.issues.some((i) => i.code === 'scheme-case' && i.level === 'warning'));
    assert.deepEqual(errors(r), []);
    assert.equal(r.payments.length, 1);
    assert.equal(r.payments[0].addressKind, 'sapling');
    assert.equal(r.payments[0].amountZat, 100000000n);
  }
  for (const bad of [`bitcoin:${SAPLING_TEST}?amount=1`, `zcashx:${SAPLING_TEST}`, '', 'zcash']) {
    const r = parseZip321(bad);
    assert.ok(r.issues.some((i) => i.code === 'scheme-invalid' && i.level === 'error'), bad);
    assert.equal(r.payments.length, 0);
  }
  assertNoEcho(parseZip321(`bitcoin:${SAPLING_TEST}?amount=1`), [SAPLING_TEST]);
});

test('duplicate address: path vs unindexed address and repeated address param', () => {
  const pathPlusParam = parseZip321(`zcash:${SAPLING_TEST}?address=${SAPLING_TEST}&amount=1`);
  assert.ok(pathPlusParam.issues.some((i) => i.code === 'address-duplicate' && i.level === 'error' && i.paymentIndex === 0));
  assert.equal(pathPlusParam.payments.length, 1);
  assert.equal(pathPlusParam.payments[0].address, SAPLING_TEST);
  assert.equal(pathPlusParam.payments[0].amountZat, 100000000n);

  const repeated = parseZip321(`zcash:?address=${SAPLING_TEST}&address=${SAPLING_TEST}`);
  assert.ok(repeated.issues.some((i) => i.code === 'param-duplicate' && i.paymentIndex === 0));
  assert.ok(repeated.issues.some((i) => i.code === 'address-duplicate' && i.paymentIndex === 0));
  assert.equal(repeated.payments.length, 1);
  assert.equal(repeated.payments[0].address, SAPLING_TEST);
  assertNoEcho(pathPlusParam, [SAPLING_TEST, String(pathPlusParam.payments[0].address)]);
});

test('paramindex: .0/.01 invalid, gaps allowed, duplicates and missing addresses', () => {
  for (const bad of ['0', '01', '001', '0000', '10000', 'a', '']) {
    const r = parseZip321(`zcash:?address=${SAPLING_TEST}&amount.${bad}=1`);
    assert.ok(r.issues.some((i) => i.code === 'index-invalid' && i.level === 'error'), `amount.${bad}`);
    assert.equal(r.payments.length, 1);
    assert.equal(r.payments[0].amountZat, undefined);
  }
  const bothZero = parseZip321(`zcash:?address.0=${SAPLING_TEST}&amount.0=2`);
  assert.ok(bothZero.issues.filter((i) => i.code === 'index-invalid').length >= 2);
  assert.equal(bothZero.payments.length, 0);

  const gaps = parseZip321(
    `zcash:?address=${SAPLING_TEST}&address.9999=${TRANSPARENT_TEST}&amount.2=1&address.2=${SAPLING_TEST}`
  );
  assert.deepEqual(errors(gaps), []);
  assert.deepEqual(gaps.payments.map((p) => p.index), [0, 2, 9999]);
  assert.equal(gaps.payments[1].amountZat, 100000000n);

  const one = parseZip321(`zcash:?address=${SAPLING_TEST}&amount.1=1&address.1=${SAPLING_TEST}`);
  assert.deepEqual(errors(one), []);
  assert.deepEqual(one.payments.map((p) => p.index), [0, 1]);

  const missing = parseZip321(`zcash:?amount.1=1&address=${SAPLING_TEST}`);
  assert.ok(missing.issues.some((i) => i.code === 'address-missing' && i.paymentIndex === 1));
});

test('same name+index twice -> param-duplicate (first value kept)', () => {
  const r = parseZip321(`zcash:${SAPLING_TEST}?amount=1&amount=2&label=a&label=b`);
  assert.equal(r.issues.filter((i) => i.code === 'param-duplicate').length, 2);
  assert.ok(r.issues.every((i) => i.code !== 'param-duplicate' || i.paymentIndex === 0));
  assert.equal(r.payments[0].amountZat, 100000000n);
  assert.equal(r.payments[0].label, 'a');

  const indexed = parseZip321(`zcash:?address=${SAPLING_TEST}&address.1=${SAPLING_TEST}&memo.1=QQ&memo.1=Qg`);
  assert.ok(indexed.issues.some((i) => i.code === 'param-duplicate' && i.paymentIndex === 1));
  assert.deepEqual(indexed.payments[1].memoBytes, new Uint8Array([0x41]));
});

test('amount grammar, leading zeros, range and BigInt zatoshi', () => {
  const valid: Array<[string, bigint]> = [
    ['0', 0n],
    ['1', 100000000n],
    ['50.00', 5000000000n],
    ['50', 5000000000n],
    ['050', 5000000000n],
    ['0.5', 50000000n],
    ['00.500', 50000000n],
    ['0.00000001', 1n],
    ['123.456', 12345600000n],
    ['21000000', 2100000000000000n],
    ['21000000.00000000', 2100000000000000n],
    ['000000000000000000000000000001', 100000000n],
  ];
  for (const [str, expected] of valid) {
    const r = parseZip321(`zcash:${SAPLING_TEST}?amount=${str}`);
    assert.deepEqual(errors(r), [], `amount=${str}`);
    assert.equal(r.payments[0].amountZat, expected, `amount=${str}`);
  }
  const invalid = [
    '0.123456789',
    '1.',
    '.5',
    '+1',
    '-1',
    '50,000.00',
    '50,00',
    '1..2',
    '1e8',
    '0x10',
    'abc',
    '',
    ' 1',
    '1 ',
    '1%30',
  ];
  for (const str of invalid) {
    const r = parseZip321(`zcash:${SAPLING_TEST}?amount=${str}`);
    assert.ok(r.issues.some((i) => i.code === 'amount-invalid' && i.level === 'error'), `invalid amount=${str}`);
    assert.equal(r.payments[0].amountZat, undefined);
  }
  const overflow = [
    '21000000.00000001',
    '21000001',
    '99999999',
    '210000000000000000000',
    '99999999999999999999999999999999999999999999999999',
  ];
  for (const str of overflow) {
    const r = parseZip321(`zcash:${SAPLING_TEST}?amount=${str}`);
    assert.ok(r.issues.some((i) => i.code === 'amount-range' && i.level === 'error'), `overflow amount=${str}`);
    assert.equal(r.payments[0].amountZat, undefined);
  }
  assertNoEcho(parseZip321(`zcash:${SAPLING_TEST}?amount=0.123456789`), [SAPLING_TEST, '0.123456789']);
});

test('memo: 512 bytes allowed, 513 bytes rejected, empty allowed for shielded', () => {
  const m512 = new Uint8Array(512).fill(0x61);
  const m513 = new Uint8Array(513).fill(0x61);
  const ok = parseZip321(`zcash:${SAPLING_TEST}?memo=${encodeMemo(m512)}`);
  assert.deepEqual(errors(ok), []);
  assert.deepEqual(ok.payments[0].memoBytes, m512);
  assert.equal(ok.payments[0].memoBytes?.length, 512);

  const tooLong = parseZip321(`zcash:${SAPLING_TEST}?memo=${encodeMemo(m513)}`);
  assert.ok(tooLong.issues.some((i) => i.code === 'memo-too-long' && i.level === 'error'));
  assert.equal(tooLong.payments[0].memoBytes, undefined);

  const empty = parseZip321(`zcash:${SAPLING_TEST}?memo=`);
  assert.deepEqual(errors(empty), []);
  assert.deepEqual(empty.payments[0].memoBytes, new Uint8Array(0));
});

test('memo: not base64url, noncanonical, and transparent recipient', () => {
  const base = `zcash:${SAPLING_TEST}?memo=`;
  const notB64 = [
    'This is a simple memo.',
    'VGhpcyBpcyBhIHNpbXBsZSBtZW1vLg==',
    'ab+c',
    'ab/c',
    'ab%20cd',
    'A',
    'AAAA=',
    'hello world',
    'AQ==',
  ];
  for (const v of notB64) {
    const r = parseZip321(base + v);
    assert.ok(r.issues.some((i) => i.code === 'memo-not-base64url' && i.level === 'error'), v);
  }
  for (const v of ['AB', 'AAB', 'AAC']) {
    const r = parseZip321(base + v);
    assert.ok(r.issues.some((i) => i.code === 'memo-noncanonical' && i.level === 'error'), v);
  }

  const memoText = 'secret memo';
  const memo = encodeMemo(new TextEncoder().encode(memoText));
  const trans = parseZip321(`zcash:${TRANSPARENT_TEST}?amount=1&memo=${memo}`);
  assert.ok(trans.issues.some((i) => i.code === 'memo-transparent' && i.level === 'error' && i.paymentIndex === 0));
  assert.deepEqual(trans.payments[0].memoBytes, new TextEncoder().encode(memoText));

  const transEmpty = parseZip321(`zcash:${TRANSPARENT_TEST}?memo=`);
  assert.ok(transEmpty.issues.some((i) => i.code === 'memo-transparent' && i.paymentIndex === 0));
  assert.deepEqual(transEmpty.payments[0].memoBytes, new Uint8Array(0));

  assert.deepEqual(errors(parseZip321(`zcash:${TRANSPARENT_TEST}?amount=1`)), []);

  const unified = parseZip321(`zcash:${UNIFIED_TEST}?memo=${memo}`);
  assert.deepEqual(errors(unified), []);
  assert.equal(unified.payments[0].addressKind, 'unified');
});

test('Cyrillic/emoji memo/label/message, literal + kept, percent-decode once', () => {
  const text = 'Привет, мир! 🚀✨';
  const memoBytes = new TextEncoder().encode(text);
  const labelText = 'Получатель 🚀';
  const messageText = 'Спасибо! 😀 +';
  const uri =
    `zcash:${SAPLING_TEST}?memo=${encodeMemo(memoBytes)}` +
    `&label=${encodeURIComponent(labelText)}&message=${encodeURIComponent(messageText)}`;
  const r = parseZip321(uri);
  assert.deepEqual(errors(r), []);
  const p = r.payments[0];
  assert.deepEqual(p.memoBytes, memoBytes);
  assert.equal(new TextDecoder().decode(p.memoBytes), text);
  assert.equal(p.label, labelText);
  assert.equal(p.message, messageText);

  const plus = parseZip321(
    `zcash:${SAPLING_TEST}?message=hello+world&label=a%2Bb&message.1=x%2520y&address.1=${SAPLING_TEST}`
  );
  assert.equal(plus.payments[0].message, 'hello+world');
  assert.equal(plus.payments[0].label, 'a+b');
  assert.equal(plus.payments[1].message, 'x%20y');
  assert.deepEqual(errors(plus), []);

  const badEscapes: Array<[string, string]> = [
    ['label', '%ZZ'],
    ['message', '%E2%9C'],
    ['label', '%'],
    ['message', 'abc%2'],
    ['label', '%G0'],
  ];
  for (const [param, val] of badEscapes) {
    const bad = parseZip321(`zcash:${SAPLING_TEST}?${param}=${val}`);
    assert.ok(
      bad.issues.some((i) => i.code === 'percent-invalid' && i.level === 'error' && i.paymentIndex === 0),
      `${param}=${val}`
    );
  }
});

test('unknown params: non-req kept in other, req-* unsupported', () => {
  const r = parseZip321(
    `zcash:${SAPLING_TEST}?foo=bar&baz=qux%20quux&x-1.1=value%2Bplus&address.1=${TRANSPARENT_TEST}`
  );
  assert.deepEqual(errors(r), []);
  assert.deepEqual(r.payments[0].other, { foo: 'bar', baz: 'qux quux' });
  assert.deepEqual(r.payments[1].other, { 'x-1': 'value+plus' });

  const req = parseZip321(`zcash:${SAPLING_TEST}?req-foo=bar`);
  assert.ok(req.issues.some((i) => i.code === 'req-unsupported' && i.level === 'unsupported' && i.paymentIndex === 0));
  assert.equal(req.issues.some((i) => i.level === 'error'), false);

  const asset = parseZip321(`zcash:${SAPLING_TEST}?req-asset=AEcn`);
  assert.ok(asset.issues.some((i) => i.code === 'req-unsupported' && i.level === 'unsupported'));

  const indexedReq = parseZip321(`zcash:?address=${SAPLING_TEST}&address.1=${SAPLING_TEST}&req-bar.1=x`);
  assert.ok(indexedReq.issues.some((i) => i.code === 'req-unsupported' && i.level === 'unsupported' && i.paymentIndex === 1));
  assert.equal(indexedReq.issues.some((i) => i.level === 'error'), false);
});

test('address classification and checksum decoding', () => {
  assert.deepEqual(classifyAddress(TRANSPARENT_TEST), { kind: 'transparent', network: 'test' });
  assert.deepEqual(classifyAddress(TRANSPARENT_MAIN), { kind: 'transparent', network: 'main' });
  assert.deepEqual(classifyAddress(TRANSPARENT_MAIN_P2SH), { kind: 'transparent', network: 'main' });
  assert.deepEqual(classifyAddress(TRANSPARENT_TEST_P2SH), { kind: 'transparent', network: 'test' });
  assert.deepEqual(classifyAddress(TEX_MAIN), { kind: 'tex', network: 'main' });
  assert.deepEqual(classifyAddress(TEX_TESTNET), { kind: 'tex', network: 'test' });
  assert.deepEqual(classifyAddress(SAPLING_TEST), { kind: 'sapling', network: 'test' });
  const saplingMain = bech32Encode('zs', new Uint8Array(43).fill(9));
  assert.deepEqual(classifyAddress(saplingMain), { kind: 'sapling', network: 'main' });
  assert.deepEqual(classifyAddress(UNIFIED_TEST), { kind: 'unified', network: 'test' });
  assert.deepEqual(classifyAddress(UNIFIED_MAIN), { kind: 'unified', network: 'main' });

  for (const bad of ['', 'notanaddress', 'zc1234567890abcdef', 'Zs1bad', `zs1${'q'.repeat(10)}`, 'u1bad', 'utest1bad']) {
    assert.deepEqual(classifyAddress(bad), { kind: 'unknown', network: 'unknown' }, bad);
  }

  // Every address kind validates checksum and payload length: corrupted
  // Base58Check, truncated/invalid TEX and empty Sapling payload must fail.
  const checksumCases: Array<[string, string]> = [
    [corruptLast(SAPLING_TEST), SAPLING_TEST],
    [corruptLast(UNIFIED_TEST), UNIFIED_TEST],
    [corruptLast(TRANSPARENT_TEST), TRANSPARENT_TEST],
    [corruptLast(TEX_MAIN), TEX_MAIN],
    ['t1abc', 't1abc'],
    ['tex1abc', 'tex1abc'],
    ['zs1c3mv0d', 'zs1c3mv0d'],
    [bech32Encode('tex', new Uint8Array(21).fill(1), 'bech32m'), 'tex1'],
  ];
  for (const [badAddr, sentinel] of checksumCases) {
    assert.deepEqual(classifyAddress(badAddr), { kind: 'unknown', network: 'unknown' }, badAddr);
    const r = parseZip321(`zcash:${badAddr}?amount=1`);
    assert.ok(
      r.issues.some((i) => i.code === 'address-checksum' && i.level === 'error' && i.paymentIndex === 0),
      badAddr,
    );
    assert.equal(r.payments[0].addressKind, 'unknown');
    assertNoEcho(r, [badAddr, sentinel]);
  }

  for (const bad of ['notanaddress', 'zc1234567890abcdef', 'abc']) {
    const r = parseZip321(`zcash:${bad}?amount=1`);
    assert.ok(r.issues.some((i) => i.code === 'address-unrecognized' && i.level === 'error' && i.paymentIndex === 0), bad);
    assertNoEcho(r, [bad]);
  }

  const pct = parseZip321(`zcash:%74mEZhbWHTpdKMw5it8YDspUXSMGQyFwovpU?amount=1`);
  assert.ok(pct.issues.some((i) => i.code === 'address-unrecognized'));
});

test('address decoder failures never expose address text in issues or exceptions', () => {
  // Corrupted encoding (rejected by prevalidation) and a valid Bech32m encoding
  // with bad F4Jumble/padding payload (reaches the vendored decoder) must both
  // fail safely with typed issues only.
  const badPayload = bech32Encode('utest', new Uint8Array(50).fill(1), 'bech32m');
  for (const addr of [corruptLast(UNIFIED_TEST), badPayload]) {
    let result: Zip321Result | undefined;
    assert.doesNotThrow(() => {
      result = parseZip321(`zcash:${addr}?amount=1`);
    });
    assert.ok(result);
    assert.ok(result.issues.some((i) => i.code === 'address-checksum' && i.level === 'error'));
    for (const issue of result.issues) {
      const text = JSON.stringify(issue);
      assert.equal(text.includes(addr), false);
      assert.equal(text.includes(addr.slice(0, 24)), false);
    }
    assert.doesNotThrow(() => classifyAddress(addr));
  }
});

test('memo to TEX recipient is rejected, including empty memo', () => {
  const noMemo = parseZip321(`zcash:${TEX_MAIN}?amount=1`);
  assert.deepEqual(errors(noMemo), []);
  assert.equal(noMemo.payments[0].addressKind, 'tex');

  const withMemo = parseZip321(`zcash:${TEX_MAIN}?memo=${encodeMemo(new TextEncoder().encode('hi'))}`);
  assert.ok(withMemo.issues.some((i) => i.code === 'memo-transparent' && i.level === 'error' && i.paymentIndex === 0));

  const emptyMemo = parseZip321(`zcash:${TEX_MAIN}?memo=`);
  assert.ok(emptyMemo.issues.some((i) => i.code === 'memo-transparent' && i.paymentIndex === 0));
  assert.deepEqual(emptyMemo.payments[0].memoBytes, new Uint8Array(0));

  const testnetEmptyMemo = parseZip321(`zcash:${TEX_TESTNET}?memo=`);
  assert.ok(testnetEmptyMemo.issues.some((i) => i.code === 'memo-transparent' && i.paymentIndex === 0));
});

test('ABNF literals are matched case-insensitively', () => {
  const dup = parseZip321(`zcash:${SAPLING_TEST}?AMOUNT=1&amount=2`);
  assert.ok(dup.issues.some((i) => i.code === 'param-duplicate' && i.paymentIndex === 0));
  assert.equal(dup.payments[0].amountZat, 100000000n);

  const req = parseZip321(`zcash:${SAPLING_TEST}?REQ-foo=bar`);
  assert.ok(req.issues.some((i) => i.code === 'req-unsupported' && i.level === 'unsupported' && i.paymentIndex === 0));

  const addrDup = parseZip321(`zcash:${SAPLING_TEST}?ADDRESS=${SAPLING_TEST}`);
  assert.ok(addrDup.issues.some((i) => i.code === 'address-duplicate' && i.paymentIndex === 0));

  const fields = parseZip321(
    `zcash:${SAPLING_TEST}?MEMO=${encodeMemo(new TextEncoder().encode('hi'))}` +
      `&LABEL=${encodeURIComponent('ok')}&MESSAGE=hello+world`,
  );
  assert.deepEqual(errors(fields), []);
  assert.deepEqual(fields.payments[0].memoBytes, new TextEncoder().encode('hi'));
  assert.equal(fields.payments[0].label, 'ok');
  assert.equal(fields.payments[0].message, 'hello+world');

  const reqAssetCase = parseZip321(`zcash:${SAPLING_TEST}?REQ-ASSET=bad`);
  assert.ok(reqAssetCase.issues.some((i) => i.code === 'req-unsupported' && i.level === 'unsupported'));
  assert.ok(reqAssetCase.issues.some((i) => i.level === 'error'));
});

test('qchar grammar is enforced before percent-decoding', () => {
  const badQchar: Array<[string, string]> = [
    ['label', 'hello world'],
    ['label', 'a#b'],
    ['label', 'a/b'],
    ['label', 'a?b'],
    ['label', 'a=b'],
    ['label', 'Привет'],
    ['message', 'a[b]'],
    ['message', 'a"b'],
    ['message', 'a\\b'],
    ['message', 'a<b>'],
    ['other', 'x y'],
    ['REQ-foo', 'x y'],
  ];
  for (const [param, value] of badQchar) {
    const r = parseZip321(`zcash:${SAPLING_TEST}?${param}=${value}`);
    assert.ok(
      r.issues.some((i) => i.code === 'percent-invalid' && i.level === 'error' && i.paymentIndex === 0),
      `${param}=${value}`,
    );
  }

  const validLiterals = "Az09-._~!$'()*+,;:@";
  const ok = parseZip321(`zcash:${SAPLING_TEST}?label=${validLiterals}&message=%20%2B%D0%9F`);
  assert.deepEqual(errors(ok), []);
  assert.equal(ok.payments[0].label, validLiterals);
  assert.equal(ok.payments[0].message, ' +П');
});

test('req-asset validation and amount conflict stay unsupported overall', () => {
  const ok = parseZip321(`zcash:${SAPLING_TEST}?req-asset=${VALID_ASSET}`);
  assert.ok(ok.issues.some((i) => i.code === 'req-unsupported' && i.level === 'unsupported' && i.paymentIndex === 0));
  assert.equal(ok.issues.some((i) => i.level === 'error'), false);

  const malformed = ['not@valid!chars', 'AEcn', 'AA', '', `${VALID_ASSET}=`];
  for (const bad of malformed) {
    const r = parseZip321(`zcash:${SAPLING_TEST}?req-asset=${bad}`);
    assert.ok(r.issues.some((i) => i.code === 'req-unsupported' && i.level === 'unsupported'), bad);
    assert.ok(r.issues.some((i) => i.level === 'error' && i.paymentIndex === 0), bad);
  }

  const wrongVersion = new Uint8Array(75);
  wrongVersion[0] = 0x01;
  const rv = parseZip321(`zcash:${SAPLING_TEST}?req-asset=${encodeMemo(wrongVersion)}`);
  assert.ok(rv.issues.some((i) => i.level === 'error' && i.paymentIndex === 0));

  const conflict = parseZip321(`zcash:${SAPLING_TEST}?amount=1&req-asset=${VALID_ASSET}`);
  assert.ok(conflict.issues.some((i) => i.level === 'error' && i.paymentIndex === 0));

  const otherIndex = parseZip321(
    `zcash:?address=${SAPLING_TEST}&address.1=${SAPLING_TEST}&amount=1&req-asset.1=${VALID_ASSET}`,
  );
  assert.ok(
    otherIndex.issues.some(
      (i) => i.code === 'req-unsupported' && i.level === 'unsupported' && i.paymentIndex === 1,
    ),
  );
  assert.equal(otherIndex.issues.some((i) => i.level === 'error'), false);
});

test('ZCASH: with only a scheme warning still fails for missing payment', () => {
  for (const uri of ['ZCASH:', 'Zcash:?']) {
    const r = parseZip321(uri);
    assert.equal(r.payments.length, 0);
    assert.ok(r.issues.some((i) => i.code === 'scheme-case' && i.level === 'warning'));
    assert.ok(r.issues.some((i) => i.code === 'address-missing' && i.level === 'error'));
  }
});

test('encodeMemo: base64url without padding', () => {
  assert.equal(encodeMemo(new TextEncoder().encode('This is a simple memo.')), 'VGhpcyBpcyBhIHNpbXBsZSBtZW1vLg');
  assert.equal(encodeMemo(new Uint8Array()), '');
  assert.equal(encodeMemo(new Uint8Array([0xfb, 0xff])), '-_8');
  assert.equal(encodeMemo(new Uint8Array([0x00])), 'AA');
  const bytes = new Uint8Array([0, 251, 255, 10, 13, 127, 128]);
  const encoded = encodeMemo(bytes);
  assert.equal(encoded.includes('='), false);
  assert.equal(/^[A-Za-z0-9_-]*$/.test(encoded), true);
  const r = parseZip321(`zcash:${SAPLING_TEST}?memo=${encoded}`);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.payments[0].memoBytes, bytes);
});

test('buildZip321 round-trips with parseZip321', () => {
  const memoBytes = new TextEncoder().encode('Привет 🚀 memo');
  const input = {
    index: 0,
    address: SAPLING_TEST,
    amountZat: 123456789n,
    memoBytes,
    label: 'Получатель + 🚀',
    message: 'Thank+you за покупку 😀',
    other: { custom: 'a b+c', 'x-param': 'значение' },
  };
  const built = buildZip321([input]);
  assert.ok(built.startsWith(`zcash:${SAPLING_TEST}?`));
  assert.equal(built.includes(' '), false);
  assert.ok(built.includes('message=Thank+you'));
  const parsed = parseZip321(built);
  assert.deepEqual(parsed.issues, []);
  assert.equal(parsed.payments.length, 1);
  const p = parsed.payments[0];
  assert.equal(p.index, 0);
  assert.equal(p.address, input.address);
  assert.equal(p.addressKind, 'sapling');
  assert.equal(p.amountZat, input.amountZat);
  assert.deepEqual(p.memoBytes, memoBytes);
  assert.equal(p.label, input.label);
  assert.equal(p.message, input.message);
  assert.deepEqual(p.other, input.other);

  const builtMulti = buildZip321([
    { index: 0, address: TRANSPARENT_TEST, amountZat: 50000000n },
    { index: 2, address: SAPLING_TEST, amountZat: 78900000n, memoBytes: new TextEncoder().encode('split') },
  ]);
  assert.ok(builtMulti.includes('address='));
  assert.ok(builtMulti.includes('address.2='));
  const parsedMulti = parseZip321(builtMulti);
  assert.deepEqual(parsedMulti.issues, []);
  assert.deepEqual(parsedMulti.payments.map((q) => q.index), [0, 2]);
  assert.deepEqual(parsedMulti.payments.map((q) => q.addressKind), ['transparent', 'sapling']);
  assert.equal(parsedMulti.payments[0].amountZat, 50000000n);
  assert.equal(parsedMulti.payments[1].amountZat, 78900000n);
  assert.equal(parsedMulti.payments[0].memoBytes, undefined);
  assert.equal(new TextDecoder().decode(parsedMulti.payments[1].memoBytes), 'split');

  const builtIndexed = buildZip321([{ index: 5, address: SAPLING_TEST, amountZat: 100000000n }]);
  assert.ok(builtIndexed.startsWith('zcash:?'));
  const parsedIndexed = parseZip321(builtIndexed);
  assert.deepEqual(parsedIndexed.issues, []);
  assert.deepEqual(parsedIndexed.payments.map((q) => q.index), [5]);
  assert.equal(parsedIndexed.payments[0].amountZat, 100000000n);

  const builtZero = buildZip321([{ index: 0, address: SAPLING_TEST, amountZat: 0n }]);
  const parsedZero = parseZip321(builtZero);
  assert.deepEqual(parsedZero.issues, []);
  assert.equal(parsedZero.payments[0].amountZat, 0n);

  const built512 = buildZip321([{ index: 0, address: SAPLING_TEST, memoBytes: new Uint8Array(512).fill(0x61) }]);
  const parsed512 = parseZip321(built512);
  assert.deepEqual(parsed512.issues, []);
  assert.deepEqual(parsed512.payments[0].memoBytes, new Uint8Array(512).fill(0x61));
});

test('buildZip321 rejects reserved/invalid other keys and enforces limits', () => {
  const base = { index: 0, address: SAPLING_TEST };
  for (const key of [
    'address',
    'address.1',
    'Amount',
    'amount.2',
    'memo',
    'label.1',
    'message',
    'req-asset',
    'REQ-foo',
    'req-foo.1',
  ]) {
    assert.throws(
      () => buildZip321([{ ...base, other: { [key]: 'x' } }]),
      /reserved parameter name in other/,
      key,
    );
  }
  for (const key of ['1bad', 'bad name', 'x.1', 'bad!', '', 'foo/bar', 'x+y.z']) {
    assert.throws(
      () => buildZip321([{ ...base, other: { [key]: 'x' } }]),
      /invalid extension parameter name/,
      key,
    );
  }
  const ok = buildZip321([{ ...base, other: { 'X-Custom': 'v', 'a+b': 'w' } }]);
  const parsedOk = parseZip321(ok);
  assert.deepEqual(parsedOk.issues, []);
  assert.deepEqual(parsedOk.payments[0].other, { 'X-Custom': 'v', 'a+b': 'w' });

  const max = 2100000000000000n;
  assert.doesNotThrow(() => buildZip321([{ ...base, amountZat: max }]));
  assert.throws(() => buildZip321([{ ...base, amountZat: max + 1n }]), /amountZat out of range/);
  assert.throws(() => buildZip321([{ ...base, amountZat: -1n }]), /amountZat out of range/);
  assert.doesNotThrow(() => buildZip321([{ ...base, memoBytes: new Uint8Array(512) }]));
  assert.throws(() => buildZip321([{ ...base, memoBytes: new Uint8Array(513) }]), /memo exceeds 512 bytes/);

  const decimal = buildZip321([{ ...base, amountZat: 123456789n }]);
  assert.ok(decimal.includes('amount=1.23456789'));

  try {
    buildZip321([{ ...base, amountZat: max + 1n }]);
    assert.fail('expected throw');
  } catch (error) {
    assert.equal(String(error).includes(SAPLING_TEST), false);
  }
});

test('buildZip321 validates every payment address before interpolation', () => {
  const base = { index: 0, address: SAPLING_TEST };
  const badAddresses = [
    `${SAPLING_TEST}?address.1=${TRANSPARENT_TEST}`,
    'A?address.1=B',
    'notanaddress',
    corruptLast(SAPLING_TEST),
    `t1${'A'.repeat(200)}`,
    `${TEX_MAIN}?amount=1`,
  ];
  for (const address of badAddresses) {
    assert.throws(
      () => buildZip321([{ ...base, address }]),
      /invalid payment address/,
      address.slice(0, 16),
    );
  }
  assert.throws(
    () =>
      buildZip321([
        { index: 0, address: SAPLING_TEST },
        { index: 1, address: 'A?address.1=B' },
      ]),
    /invalid payment address/,
  );
});

test('buildZip321 rejects case-insensitive duplicate extension names', () => {
  const base = { index: 0, address: SAPLING_TEST };
  assert.throws(
    () => buildZip321([{ ...base, other: { Foo: '1', foo: '2' } }]),
    /duplicate extension parameter name/,
  );
  assert.throws(
    () => buildZip321([{ ...base, other: { 'X-Custom': '1', 'x-custom': '2' } }]),
    /duplicate extension parameter name/,
  );
  assert.doesNotThrow(() => buildZip321([{ ...base, other: { Foo: '1' } }]));
});

test('oversized addresses are rejected by per-kind length caps before decoding', () => {
  const hugeTransparent = `t1${'A'.repeat(200_000)}`;
  assert.deepEqual(classifyAddress(hugeTransparent), { kind: 'unknown', network: 'unknown' });
  const r = parseZip321(`zcash:${hugeTransparent}?amount=1`);
  assert.ok(r.issues.some((i) => i.code === 'address-checksum' && i.level === 'error'));
  const hugeSapling = `ztestsapling1${'q'.repeat(200_000)}`;
  assert.deepEqual(classifyAddress(hugeSapling), { kind: 'unknown', network: 'unknown' });
  const hugeUnified = `utest1${'q'.repeat(200_000)}`;
  assert.deepEqual(classifyAddress(hugeUnified), { kind: 'unknown', network: 'unknown' });
});

test('parseZip321 never throws and never echoes input or values', () => {
  for (const input of [null, undefined, 0, 123, {}, [], true, Symbol('x')] as unknown[]) {
    let r: Zip321Result | undefined;
    assert.doesNotThrow(() => {
      r = parseZip321(input as string);
    });
    assert.ok(r);
    assert.ok(errors(r).length >= 1);
    for (const issue of r.issues) {
      for (const key of Object.keys(issue)) assert.ok(ISSUE_KEYS.has(key));
    }
  }

  const weird = [
    '',
    'zcash:',
    'zcash:?',
    'zcash:?&&&&',
    'zcash:?=',
    'zcash:?...',
    'zcash:?amount=1&',
    `zcash:${SAPLING_TEST}?amount=${'9'.repeat(5000)}`,
    `zcash:${SAPLING_TEST}?label=${'%E2%9C'.repeat(100)}`,
    `zcash:${SAPLING_TEST}?memo=${'A'.repeat(1000)}`,
    `zcash:${SAPLING_TEST}?address.999999999999999999999999=${SAPLING_TEST}`,
  ];
  for (const input of weird) {
    let r: Zip321Result | undefined;
    assert.doesNotThrow(() => {
      r = parseZip321(input);
    });
    assert.ok(r);
    assertNoEcho(r as Zip321Result, [SAPLING_TEST, input]);
  }

  const complex = parseZip321(
    `zcash:${SAPLING_TEST}?amount=0.123456789&memo=not%20base64url&label=%ZZ` +
      `&message=${encodeURIComponent('секрет')}&address.1=${TRANSPARENT_TEST}`
  );
  const json = JSON.stringify(complex.issues);
  for (const secret of [
    SAPLING_TEST,
    TRANSPARENT_TEST,
    '0.123456789',
    'not%20base64url',
    encodeURIComponent('секрет'),
  ]) {
    assert.equal(json.includes(secret), false);
  }
  assert.ok(complex.issues.some((i) => i.code === 'amount-invalid'));
  assert.ok(complex.issues.some((i) => i.code === 'memo-not-base64url'));
  assert.ok(complex.issues.some((i) => i.code === 'percent-invalid' && i.paymentIndex === 0));
  for (const issue of complex.issues) {
    for (const key of Object.keys(issue)) assert.ok(ISSUE_KEYS.has(key));
  }
});

test('buildZip321 rejects any memo for transparent and TEX recipients, including empty', () => {
  for (const address of [TRANSPARENT_TEST, TEX_MAIN, TEX_TESTNET]) {
    assert.throws(
      () => buildZip321([{ index: 0, address, memoBytes: new Uint8Array(0) }]),
      /memo not allowed for transparent recipient/,
      `${address} empty memo`,
    );
    assert.throws(
      () =>
        buildZip321([
          { index: 0, address, memoBytes: new TextEncoder().encode('hi') },
        ]),
      /memo not allowed for transparent recipient/,
      `${address} non-empty memo`,
    );
    assert.doesNotThrow(() => buildZip321([{ index: 0, address }]));
  }
  const built = buildZip321([
    { index: 0, address: SAPLING_TEST, memoBytes: new Uint8Array(0) },
  ]);
  const parsed = parseZip321(built);
  assert.deepEqual(errors(parsed), []);
  assert.deepEqual(parsed.payments[0].memoBytes, new Uint8Array(0));
});

test('query parameters without "=" are rejected as invalid', () => {
  for (const uri of [
    `zcash:${SAPLING_TEST}?memo`,
    `zcash:${SAPLING_TEST}?amount=1&memo`,
    `zcash:${SAPLING_TEST}?label`,
    `zcash:?address=${SAPLING_TEST}&amount`,
  ]) {
    const r = parseZip321(uri);
    assert.ok(
      r.issues.some((i) => i.code === 'index-invalid' && i.level === 'error'),
      uri,
    );
  }
  const bareMemo = parseZip321(`zcash:${SAPLING_TEST}?memo`);
  assert.equal(bareMemo.payments[0].memoBytes, undefined);
  assert.equal(
    bareMemo.issues.some(
      (i) => i.code === 'memo-not-base64url' || i.code === 'memo-transparent',
    ),
    false,
  );
  // An explicit empty value after "=" is still valid for shielded recipients.
  assert.deepEqual(errors(parseZip321(`zcash:${SAPLING_TEST}?memo=`)), []);
});
