import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildZip321, classifyAddress, encodeMemo, getUnifiedReceivers, parseZip321 } from '@zgg/zip321';
import {
  buildRequest,
  checkWalletMemo,
  decisionHash,
  fingerprintOf,
  MAX_MEMO_BYTES,
  paymentMemo,
  reconcile,
} from '../src/index.ts';
import type { Decision } from '../src/index.ts';

const fx = (name: string): Decision =>
  JSON.parse(readFileSync(new URL(`../../../fixtures/demo/${name}`, import.meta.url), 'utf8')) as Decision;

const decision = fx('decision.json');
const tampered = fx('decision.tampered.json');

// Sapling testnet address from packages/zip321/test/zip321.test.ts.
const SAPLING_TEST = 'ztestsapling10yy2ex5dcqkclhc7z7yrnjq2z6feyjad56ptwlfgmy77dmaqqrl9gyhprdx59qgmsnyfska2kez';
// Synthetic mainnet Orchard-only UA and testnet Sapling-only UA (valid Bech32m checksums).
const MAIN_ORCHARD_UA =
  'u1pu6ld9pugm9uaq47kg7k3l0sswl5zn8wx7mkuy9r7j5lrq4upwftw9unxeujpznrv6ammp5n2eaa4u8u9uum8lq4rnhcw6vn2c49aqqf';
const TEST_SAPLING_UA =
  'utest1wz7zqqn85hd6vysl8wyadqmpxp8nvhhu6f5je95mum530r0s49mc6gjype6yj6f0vahjpjk0tflss5dh5dgsrpghyr9zfh80ky4h36ka';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

const validMemoParam = (d: Decision): string => encodeMemo(UTF8_ENCODER.encode(paymentMemo(d)));

describe('paymentMemo and buildRequest', () => {
  it('Test 8: builds a valid path-form ZIP-321 request and reconciles ok', () => {
    const uri = buildRequest(decision);

    expect(uri.startsWith(`zcash:${decision.recipient}?`)).toBe(true);
    expect(uri).toContain('amount=0.01');

    const query = uri.slice(uri.indexOf('?') + 1);
    const params = new Map(
      query.split('&').map((seg) => {
        const eq = seg.indexOf('=');
        return [seg.slice(0, eq), seg.slice(eq + 1)] as [string, string];
      })
    );
    expect([...params.keys()]).toEqual(['amount', 'memo']);

    const memoParam = params.get('memo') ?? '';
    expect(memoParam.length).toBeGreaterThan(0);
    expect(memoParam).not.toMatch(/[=+/]/);
    expect(memoParam).toMatch(/^[A-Za-z0-9_-]+$/);

    const parsed = parseZip321(uri);
    expect(parsed.issues).toEqual([]);
    expect(parsed.payments).toHaveLength(1);
    const p = parsed.payments[0];
    expect(p.index).toBe(0);
    expect(p.address).toBe(decision.recipient);
    expect(classifyAddress(p.address)).toEqual({ kind: 'unified', network: 'test' });
    expect(getUnifiedReceivers(p.address)).toContain('orchard');
    expect(p.amountZat).toBe(1_000_000n);
    expect(p.memoBytes).toEqual(UTF8_ENCODER.encode(paymentMemo(decision)));
    expect(UTF8_DECODER.decode(p.memoBytes)).toBe(paymentMemo(decision));
    expect(p.label).toBeUndefined();
    expect(p.message).toBeUndefined();
    expect(p.other).toEqual({});

    expect(reconcile(uri, decision)).toEqual({ ok: true, problems: [] });
  });

  it('Test 10: rejects 512-byte multibyte memo and accepts exactly 511-byte memo', () => {
    const emptyMemoBytes = UTF8_ENCODER.encode(paymentMemo({ ...decision, memo: '' })).length;
    const room = MAX_MEMO_BYTES - emptyMemoBytes;
    // 'ж' is 2 UTF-8 bytes; craft exact 511-byte and 512-byte final memos.
    const exact511Text = (room % 2 === 1 ? 'a' : '') + 'ж'.repeat(Math.floor(room / 2));
    const exact512Text = (room % 2 === 1 ? 'ж' : 'a') + 'ж'.repeat(Math.floor(room / 2));

    const d511: Decision = { ...decision, memo: exact511Text };
    const d512: Decision = { ...decision, memo: exact512Text };

    expect(UTF8_ENCODER.encode(paymentMemo(d511)).length).toBe(511);
    expect(UTF8_ENCODER.encode(paymentMemo(d512)).length).toBe(512);

    const uri511 = buildRequest(d511);
    expect(reconcile(uri511, d511)).toEqual({ ok: true, problems: [] });

    expect(() => buildRequest(d512)).toThrow(TypeError);
  });

  it('throws TypeError when decision fails validation', () => {
    expect(() => buildRequest({ ...decision, recipient: SAPLING_TEST })).toThrow(TypeError);
    expect(() => buildRequest({ ...decision, amountZat: '0' })).toThrow(TypeError);
    expect(() => buildRequest({ ...decision, network: 'main' as 'test' })).toThrow(TypeError);
  });
});

describe('reconcile', () => {
  it('Test 9: rejects a request with an extra recipient (two payments, paramindex)', () => {
    const twoPaymentUri = buildZip321([
      {
        index: 0,
        address: decision.recipient,
        amountZat: BigInt(decision.amountZat),
        memoBytes: UTF8_ENCODER.encode(paymentMemo(decision)),
      },
      {
        index: 1,
        address: tampered.recipient,
        amountZat: 1000n,
      },
    ]);
    const res1 = reconcile(twoPaymentUri, decision);
    expect(res1.ok).toBe(false);
    expect(res1.problems).toContain('payment-count');
    expect(res1.problems).toContain('extra-param');

    // Also when appended directly to a path-form request.
    const appendedUri = `${buildRequest(decision)}&address.1=${tampered.recipient}&amount.1=0.00001`;
    const res2 = reconcile(appendedUri, decision);
    expect(res2.ok).toBe(false);
    expect(res2.problems).toContain('payment-count');
    expect(res2.problems).toContain('extra-param');
  });

  it('rejects empty query segments, bare params, and duplicate keys with uri-invalid', () => {
    const base = buildRequest(decision);

    const doubleAmp = reconcile(base.replace('&memo=', '&&memo='), decision);
    expect(doubleAmp).toEqual({ ok: false, problems: ['uri-invalid'] });

    const tripleAmp = reconcile(base.replace('&memo=', '&&&memo='), decision);
    expect(tripleAmp).toEqual({ ok: false, problems: ['uri-invalid'] });

    const bareParam = reconcile(`${base}&bare`, decision);
    expect(bareParam.ok).toBe(false);
    expect(bareParam.problems).toContain('uri-invalid');

    const dupAmount = reconcile(`${base}&amount=0.01`, decision);
    expect(dupAmount).toEqual({ ok: false, problems: ['uri-invalid'] });

    const dupCaseAmount = reconcile(`${base}&AMOUNT=0.01`, decision);
    expect(dupCaseAmount.ok).toBe(false);
    expect(dupCaseAmount.problems).toContain('uri-invalid');
    expect(dupCaseAmount.problems).toContain('extra-param');

    const upperScheme = reconcile(`ZCASH:${base.slice(6)}`, decision);
    expect(upperScheme).toEqual({ ok: false, problems: ['uri-invalid'] });
  });

  it('rejects non-lowercase amount/memo key case variants with extra-param', () => {
    const base = buildRequest(decision);

    const upperAmount = reconcile(base.replace('?amount=', '?Amount='), decision);
    expect(upperAmount).toEqual({ ok: false, problems: ['extra-param'] });

    const mixedMemo = reconcile(base.replace('&memo=', '&MeMo='), decision);
    expect(mixedMemo).toEqual({ ok: false, problems: ['extra-param'] });
  });

  it('rejects label=, message=, req-*, and address= query form with extra-param', () => {
    const base = buildRequest(decision);

    expect(reconcile(`${base}&label=`, decision)).toEqual({ ok: false, problems: ['extra-param'] });
    expect(reconcile(`${base}&message=`, decision)).toEqual({ ok: false, problems: ['extra-param'] });
    expect(reconcile(`${base}&label=Grant`, decision)).toEqual({ ok: false, problems: ['extra-param'] });
    expect(reconcile(`${base}&message=Thanks`, decision)).toEqual({ ok: false, problems: ['extra-param'] });

    const reqFoo = reconcile(`${base}&req-foo=1`, decision);
    expect(reqFoo.ok).toBe(false);
    expect(reqFoo.problems).toContain('extra-param');
    expect(reqFoo.problems).toContain('uri-invalid');

    const queryAddr = reconcile(
      `zcash:?address=${decision.recipient}&amount=0.01&memo=${validMemoParam(decision)}`,
      decision
    );
    expect(queryAddr.ok).toBe(false);
    expect(queryAddr.problems).toContain('extra-param');
    expect(queryAddr.problems).toContain('uri-invalid');
  });

  it('rejects amount +-1 zat, ninth decimal, > 21M, and missing amount with amount', () => {
    const memo = validMemoParam(decision);

    const minusOne = reconcile(`zcash:${decision.recipient}?amount=0.00999999&memo=${memo}`, decision);
    expect(minusOne).toEqual({ ok: false, problems: ['amount'] });

    const plusOne = reconcile(`zcash:${decision.recipient}?amount=0.01000001&memo=${memo}`, decision);
    expect(plusOne).toEqual({ ok: false, problems: ['amount'] });

    const ninthDecimal = reconcile(`zcash:${decision.recipient}?amount=0.010000001&memo=${memo}`, decision);
    expect(ninthDecimal.ok).toBe(false);
    expect(ninthDecimal.problems).toContain('amount');
    expect(ninthDecimal.problems).toContain('uri-invalid');

    const over21M = reconcile(`zcash:${decision.recipient}?amount=21000000.00000001&memo=${memo}`, decision);
    expect(over21M.ok).toBe(false);
    expect(over21M.problems).toContain('amount');
    expect(over21M.problems).toContain('uri-invalid');

    const missingAmount = reconcile(`zcash:${decision.recipient}?memo=${memo}`, decision);
    expect(missingAmount).toEqual({ ok: false, problems: ['amount'] });
  });

  it('rejects mainnet and Sapling/non-Orchard addresses with network / no-orchard', () => {
    const memo = validMemoParam(decision);

    const mainRes = reconcile(`zcash:${MAIN_ORCHARD_UA}?amount=0.01&memo=${memo}`, decision);
    expect(mainRes.ok).toBe(false);
    expect(mainRes.problems).toEqual(['network', 'recipient']);

    const saplingRes = reconcile(`zcash:${SAPLING_TEST}?amount=0.01&memo=${memo}`, decision);
    expect(saplingRes.ok).toBe(false);
    expect(saplingRes.problems).toEqual(['no-orchard', 'recipient']);

    const uaNoOrchardRes = reconcile(`zcash:${TEST_SAPLING_UA}?amount=0.01&memo=${memo}`, decision);
    expect(uaNoOrchardRes.ok).toBe(false);
    expect(uaNoOrchardRes.problems).toEqual(['no-orchard', 'recipient']);
  });

  it('rejects missing, oversized, mismatched, and tampered memos', () => {
    // Missing memo
    const missingMemo = reconcile(`zcash:${decision.recipient}?amount=0.01`, decision);
    expect(missingMemo).toEqual({ ok: false, problems: ['memo-missing'] });

    // 512-byte memo (valid ZIP-321, exceeds MAX_MEMO_BYTES = 511)
    const memo512 = encodeMemo(new Uint8Array(512).fill(0x61));
    const tooLong512 = reconcile(`zcash:${decision.recipient}?amount=0.01&memo=${memo512}`, decision);
    expect(tooLong512).toEqual({ ok: false, problems: ['memo-too-long'] });

    // 513-byte memo (invalid ZIP-321 and too long)
    const memo513 = encodeMemo(new Uint8Array(513).fill(0x61));
    const tooLong513 = reconcile(`zcash:${decision.recipient}?amount=0.01&memo=${memo513}`, decision);
    expect(tooLong513.ok).toBe(false);
    expect(tooLong513.problems).toContain('memo-too-long');
    expect(tooLong513.problems).toContain('uri-invalid');

    // Memo of another decision on the same recipient and amount
    const otherMemo = validMemoParam(tampered);
    const wrongDecisionMemo = reconcile(`zcash:${decision.recipient}?amount=0.01&memo=${otherMemo}`, decision);
    expect(wrongDecisionMemo).toEqual({ ok: false, problems: ['memo'] });

    // Same ZGG2 header, altered free text
    const alteredText = `${paymentMemo(decision)}!`;
    const alteredMemo = encodeMemo(UTF8_ENCODER.encode(alteredText));
    const alteredRes = reconcile(`zcash:${decision.recipient}?amount=0.01&memo=${alteredMemo}`, decision);
    expect(alteredRes).toEqual({ ok: false, problems: ['memo'] });

    // URI for decision.tampered.json checked against decision.json -> recipient + memo
    const tamperedUri = buildRequest(tampered);
    const tamperedRes = reconcile(tamperedUri, decision);
    expect(tamperedRes.ok).toBe(false);
    expect(new Set(tamperedRes.problems)).toEqual(new Set(['recipient', 'memo']));
    expect(tamperedRes.problems).toHaveLength(2);
  });

  it('never throws on malformed inputs', () => {
    for (const bad of ['', 'not-a-uri', 'zcash:', 'zcash:???', null as unknown as string, undefined as unknown as string]) {
      const res = reconcile(bad, decision);
      expect(res.ok).toBe(false);
      expect(res.problems).toContain('uri-invalid');
    }
  });
});

describe('checkWalletMemo', () => {
  it('Test 16: matches with trailing NUL/whitespace, detects text-mismatch, fingerprint-mismatch, and malformed', () => {
    const expectedHeader = {
      grantId: decision.grantId,
      milestoneId: decision.milestoneId,
      fingerprint: fingerprintOf(decisionHash(decision)),
    };

    const padded = checkWalletMemo(`${paymentMemo(decision)}\u0000\u0000  `, decision);
    expect(padded).toEqual({ status: 'matches', header: expectedHeader });

    const crlf = checkWalletMemo(paymentMemo(decision).replace('\n', '\r\n') + '\r\n\u0000 ', decision);
    expect(crlf).toEqual({ status: 'matches', header: expectedHeader });

    const changedText = checkWalletMemo(`${paymentMemo(decision)} (edited)`, decision);
    expect(changedText).toEqual({ status: 'text-mismatch', header: expectedHeader });

    const tamperedMemo = checkWalletMemo(paymentMemo(tampered), decision);
    expect(tamperedMemo).toEqual({
      status: 'fingerprint-mismatch',
      header: {
        grantId: tampered.grantId,
        milestoneId: tampered.milestoneId,
        fingerprint: fingerprintOf(decisionHash(tampered)),
      },
    });

    const randomText = checkWalletMemo('just some random wallet memo text', decision);
    expect(randomText).toEqual({ status: 'malformed' });
    expect('header' in randomText).toBe(false);
  });

  it('handles empty memo, trailing NUL, CRLF normalization, and mismatched grantId/milestoneId in header', () => {
    const emptyDecision: Decision = { ...decision, memo: '' };
    const fp = fingerprintOf(decisionHash(emptyDecision));
    expect(checkWalletMemo(`${paymentMemo(emptyDecision)}\u0000\u0000`, emptyDecision)).toEqual({
      status: 'matches',
      header: { grantId: emptyDecision.grantId, milestoneId: emptyDecision.milestoneId, fingerprint: fp },
    });

    // Both sides strip trailing NUL/whitespace identically, so a decision memo ending in NUL matches itself.
    const trailingNulDecision: Decision = { ...decision, memo: 'Milestone 1 payout\u0000' };
    expect(checkWalletMemo(paymentMemo(trailingNulDecision), trailingNulDecision)).toEqual({
      status: 'matches',
      header: {
        grantId: trailingNulDecision.grantId,
        milestoneId: trailingNulDecision.milestoneId,
        fingerprint: fingerprintOf(decisionHash(trailingNulDecision)),
      },
    });

    // Both sides normalize CRLF -> LF identically: signed 'a\r\nb' matches pasted 'a\nb' by design.
    const crlfDecision: Decision = { ...decision, memo: 'a\r\nb' };
    const crlfFp = fingerprintOf(decisionHash(crlfDecision));
    const pastedLf = `ZGG2;g=${crlfDecision.grantId};m=${crlfDecision.milestoneId};d=${crlfFp}\na\nb`;
    expect(checkWalletMemo(pastedLf, crlfDecision)).toEqual({
      status: 'matches',
      header: { grantId: crlfDecision.grantId, milestoneId: crlfDecision.milestoneId, fingerprint: crlfFp },
    });

    const decisionFp = fingerprintOf(decisionHash(decision));
    const wrongGrant = checkWalletMemo(
      `ZGG2;g=other-grant;m=${decision.milestoneId};d=${decisionFp}\n${decision.memo}`,
      decision
    );
    expect(wrongGrant).toEqual({
      status: 'fingerprint-mismatch',
      header: { grantId: 'other-grant', milestoneId: decision.milestoneId, fingerprint: decisionFp },
    });

    const wrongMilestone = checkWalletMemo(
      `ZGG2;g=${decision.grantId};m=m2;d=${decisionFp}\n${decision.memo}`,
      decision
    );
    expect(wrongMilestone).toEqual({
      status: 'fingerprint-mismatch',
      header: { grantId: decision.grantId, milestoneId: 'm2', fingerprint: decisionFp },
    });
  });

  it('K2: treats ZGG1 memos and truncated 32-hex fingerprints as malformed', () => {
    const full = decisionHash(decision);
    const short = full.slice(0, 32);
    const zgg1 = `ZGG1;g=${decision.grantId};m=${decision.milestoneId};d=${short}\n${decision.memo}`;
    expect(checkWalletMemo(zgg1, decision)).toEqual({ status: 'malformed' });

    // A ZGG2 header with the v1 32-hex fingerprint does not parse either.
    const shortZgg2 = `ZGG2;g=${decision.grantId};m=${decision.milestoneId};d=${short}\n${decision.memo}`;
    expect(checkWalletMemo(shortZgg2, decision)).toEqual({ status: 'malformed' });

    // Any other prefix fails as malformed.
    expect(checkWalletMemo('ZGG3;g=x;m=y;d=' + '0'.repeat(64), decision)).toEqual({ status: 'malformed' });
    expect('header' in checkWalletMemo(zgg1, decision)).toBe(false);
  });
});
