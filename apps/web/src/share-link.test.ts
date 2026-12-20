/**
 * Unit tests for share-link.ts (bundle-as-URL-fragment handoff).
 *
 * Covers: byte-identical round trips for the real fixtures, the uncompressed
 * fallback, link length, strict rejection of corrupted/oversized/non-JSON
 * fragments, and parity of tampered-bundle verification with a file import.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseStrictJson, verifyBundle, verifyJournal } from './core.ts';
import type { Bundle } from './core.ts';
import { verifyHeadMatchesJournal } from './storage.ts';
import {
  MAX_SHARE_BUNDLE_BYTES,
  decodeBundleLink,
  encodeBundleLink,
  readShareLinkHash,
} from './share-link.ts';
import type { ShareRole } from './share-link.ts';

const BASE = 'https://guard.example/app/';
const TESTNET_TEXT = readFileSync(
  new URL('../../../fixtures/testnet/bundle.testnet.json', import.meta.url),
  'utf8'
);
const DEMO_TEXT = readFileSync(
  new URL('../../../fixtures/demo/bundle.valid.json', import.meta.url),
  'utf8'
);
const TAMPERED_TEXT = readFileSync(
  new URL('../../../fixtures/demo/bundle.tampered.json', import.meta.url),
  'utf8'
);

function fixtureBundle(text: string): Bundle {
  return parseStrictJson(text) as Bundle;
}

function b64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

describe('share-link round trips', () => {
  const fixtures: Array<[string, string]> = [
    ['testnet', TESTNET_TEXT],
    ['demo', DEMO_TEXT],
  ];

  for (const [name, text] of fixtures) {
    it(`encodes and decodes the ${name} bundle byte-identically after canonicalisation`, async () => {
      const bundle = fixtureBundle(text);
      const url = await encodeBundleLink(bundle, 'member', { member: 'boris', baseUrl: BASE });
      expect(url.startsWith(`${BASE}#zgg=1.`)).toBe(true);
      expect(url).toContain('&for=member&member=boris');

      const decoded = await decodeBundleLink(new URL(url).hash);
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) throw new Error(decoded.error);
      expect(decoded.role).toBe('member');
      expect(decoded.member).toBe('boris');
      expect(JSON.stringify(decoded.bundle)).toBe(JSON.stringify(bundle));

      // Fragment-only: the payload never leaves the hash (also decodes without '#').
      const hashOnly = await decodeBundleLink(url.slice(url.indexOf('#') + 1));
      expect(hashOnly.ok).toBe(true);
    });
  }

  it('reports the testnet bundle link length (well under 10k chars)', async () => {
    const bundle = fixtureBundle(TESTNET_TEXT);
    const url = await encodeBundleLink(bundle, 'coordinator', { baseUrl: BASE });
    console.log(
      `[share-link] testnet bundle link length: ${url.length} chars (payload ${url.length - BASE.length} chars)`
    );
    expect(url.length).toBeLessThan(10_000);
  });

  it('round-trips every target role', async () => {
    const bundle = fixtureBundle(DEMO_TEXT);
    const roles: ShareRole[] = ['member', 'treasurer', 'auditor', 'coordinator'];
    for (const role of roles) {
      const url = await encodeBundleLink(bundle, role, {
        member: role === 'member' ? 'boris' : null,
        baseUrl: BASE,
      });
      if (role === 'member') {
        expect(url).toContain('&member=boris');
      } else {
        expect(url).not.toContain('member=');
      }
      const decoded = await decodeBundleLink(url.slice(url.indexOf('#')));
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) throw new Error(decoded.error);
      expect(decoded.role).toBe(role);
      expect(decoded.member).toBe(role === 'member' ? 'boris' : null);
    }
  });

  it('falls back to uncompressed base64url without CompressionStream', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    vi.stubGlobal('DecompressionStream', undefined);
    try {
      const bundle = fixtureBundle(TESTNET_TEXT);
      const url = await encodeBundleLink(bundle, 'auditor', { baseUrl: BASE });
      expect(url).toContain('#zgg=0.');
      const decoded = await decodeBundleLink(url.slice(url.indexOf('#')));
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) throw new Error(decoded.error);
      expect(decoded.bundle).toEqual(bundle);
      expect(decoded.role).toBe('auditor');

      // A compressed link cannot be opened without the decompressor.
      const compressed = await decodeBundleLink('#zgg=1.AAAA&for=member');
      expect(compressed.ok).toBe(false);
      if (!compressed.ok) expect(compressed.error).toMatch(/cannot open compressed/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects invalid roles and member ids on encode', async () => {
    const bundle = fixtureBundle(DEMO_TEXT);
    await expect(encodeBundleLink(bundle, 'admin' as ShareRole, { baseUrl: BASE })).rejects.toThrow(
      /invalid share role/
    );
    await expect(
      encodeBundleLink(bundle, 'member', { member: 'NOT VALID', baseUrl: BASE })
    ).rejects.toThrow(/invalid member id/);
  });
});

describe('share-link strict decoding', () => {
  const rejected: Array<[string, string, RegExp]> = [
    ['fragment without zgg payload', '#for=member', /missing its "zgg" payload/],
    ['missing for role', '#zgg=0.AAAA', /missing the "for" role/],
    ['unknown for role', '#zgg=0.AAAA&for=admin', /unknown role/],
    ['unexpected parameter', '#zgg=0.AAAA&for=member&extra=1', /unexpected grant link parameter/],
    ['empty member id', '#zgg=0.AAAA&for=member&member=', /empty "member" id/],
    ['invalid member id', '#zgg=0.AAAA&for=member&member=UPPER!', /invalid member id/],
    ['invalid base64url characters', '#zgg=0.@@@@&for=member', /not valid base64url/],
    ['invalid base64url length', '#zgg=0.AAAAA&for=member', /invalid base64url length/],
    ['payload without format marker', '#zgg=AAAA&for=member', /missing its format marker/],
    ['unknown payload format', '#zgg=9.AAAA&for=member', /unknown grant link payload format/],
    ['corrupted deflate stream', '#zgg=1.AAAA&for=member', /corrupted/],
    ['empty payload', '#zgg=0.&for=member', /payload is empty/],
  ];

  for (const [name, hash, pattern] of rejected) {
    it(`rejects ${name}`, async () => {
      const res = await decodeBundleLink(hash);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(pattern);
    });
  }

  it('rejects non-JSON payloads', async () => {
    const res = await decodeBundleLink(`#zgg=0.${b64url('this is not json')}&for=member`);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/not valid JSON/);
  });

  it('rejects JSON that is not a bundle', async () => {
    const res = await decodeBundleLink(`#zgg=0.${b64url('[1,2,3]')}&for=member`);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/does not contain a bundle/);
  });

  it('rejects duplicate JSON keys via strict parsing', async () => {
    const dup = '{"v":1,"v":2,"decisions":[],"journal":[],"head":{}}';
    const res = await decodeBundleLink(`#zgg=0.${b64url(dup)}&for=member`);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/duplicate key|not valid JSON/);
  });

  it('rejects oversized decoded bundles (compressed and uncompressed)', async () => {
    const pad = 'x'.repeat(MAX_SHARE_BUNDLE_BYTES + 1000);
    const big = JSON.stringify({ v: 1, decisions: [], journal: [], head: {}, pad });

    const un = `#zgg=0.${b64url(big)}&for=member`;
    const resUn = await decodeBundleLink(un);
    expect(resUn.ok).toBe(false);
    if (!resUn.ok) expect(resUn.error).toMatch(/too large/);

    const stream = new Blob([big]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
    const resComp = await decodeBundleLink(
      `#zgg=1.${Buffer.from(compressed).toString('base64url')}&for=member`
    );
    expect(resComp.ok).toBe(false);
    if (!resComp.ok) expect(resComp.error).toMatch(/too large/);
  });
});

describe('share-link tamper parity', () => {
  it('a tampered bundle in a link verifies exactly as the same file would', async () => {
    const bundle = parseStrictJson(TAMPERED_TEXT) as Bundle;
    const url = await encodeBundleLink(bundle, 'coordinator', { baseUrl: BASE });
    const decoded = await decodeBundleLink(url.slice(url.indexOf('#')));
    // Decoding itself succeeds — the import path's verification must catch the tampering.
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) throw new Error(decoded.error);
    const viaLink = verifyBundle(JSON.stringify(decoded.bundle));
    const viaFile = verifyBundle(TAMPERED_TEXT);
    const viaLinkJournal = verifyJournal(decoded.bundle.journal, decoded.bundle.decisions);
    const viaFileJournal = verifyJournal(bundle.journal, bundle.decisions);
    expect(viaLink).toEqual(viaFile);
    expect(viaLinkJournal).toEqual(viaFileJournal);
    // The demo tamper is semantic (request URI mismatch): code 1, same as a file.
    expect(viaFile.code).toBe(1);
  });

  it('a head-corrupted bundle in a link is rejected exactly as a file would', async () => {
    const good = fixtureBundle(DEMO_TEXT);
    const tampered: Bundle = {
      ...good,
      head: { seq: good.head.seq, hash: '0'.repeat(64) },
    };
    const url = await encodeBundleLink(tampered, 'coordinator', { baseUrl: BASE });
    const decoded = await decodeBundleLink(url.slice(url.indexOf('#')));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) throw new Error(decoded.error);

    // Step 1 of the import path: bundle verification.
    const viaLink = verifyBundle(JSON.stringify(decoded.bundle));
    const viaFile = verifyBundle(JSON.stringify(tampered));
    expect(viaLink).toEqual(viaFile);
    expect(viaFile.code).toBe(2);
    // Step 2 of the import path: head-vs-journal check.
    const headLink = verifyHeadMatchesJournal(decoded.bundle.journal, decoded.bundle.head);
    const headFile = verifyHeadMatchesJournal(tampered.journal, tampered.head);
    expect(headLink).toEqual(headFile);
    expect(headFile.ok).toBe(false);
  });
});

describe('share-link fragment helpers', () => {
  it('detects share fragments only', () => {
    expect(readShareLinkHash('#zgg=x&for=member')).toBe('zgg=x&for=member');
    expect(readShareLinkHash('zgg=x&for=member')).toBe('zgg=x&for=member');
    expect(readShareLinkHash('#other')).toBeNull();
    expect(readShareLinkHash('')).toBeNull();
    expect(readShareLinkHash(undefined)).toBeNull();
  });
});
