import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  appendEntry,
  buildRequest,
  bytesToHexLower,
  decisionHash,
  exportBundle,
  hexToBytes,
  rulesHash,
  signDecision,
  verifyApproval,
} from '@zgg/core';
import type { Approval, Decision, JournalEntry, Rules } from '@zgg/core';

const CLI = fileURLToPath(new URL('./zgg.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const fixtureText = (name: string): string =>
  readFileSync(new URL(`../fixtures/demo/${name}`, import.meta.url), 'utf8');
const fx = (name: string) => JSON.parse(fixtureText(name));

const rules: Rules = fx('rules.json');
const decision: Decision = fx('decision.json');
const keys = {
  aliya: fx('aliya.DEMO.key.json'),
  boris: fx('boris.DEMO.key.json'),
  dana: fx('dana.DEMO.key.json'),
} as Record<'aliya' | 'boris' | 'dana', { memberId: string; secretKey: string; pubkey: string }>;

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'zgg-cli-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function tempFile(name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content, 'utf8');
  return path;
}

function tempBytes(name: string, bytes: number[]): string {
  const path = join(dir, name);
  writeFileSync(path, Buffer.from(bytes));
  return path;
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8' });
}

const RAW_CONTROL_RE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
function expectNoRawControls(text: string): void {
  expect(text).not.toMatch(RAW_CONTROL_RE);
}

const AT = '2026-12-20T00:00:00Z';
const approval = (memberId: 'aliya' | 'boris' | 'dana', target: Decision = decision): Approval =>
  signDecision(decisionHash(target), memberId, hexToBytes(keys[memberId].secretKey));

function fullJournal(): JournalEntry[] {
  let journal = appendEntry([], 'rules-fixed', { rules }, AT);
  journal = appendEntry(journal, 'approval', approval('boris'), AT);
  journal = appendEntry(journal, 'approval', approval('dana'), AT);
  journal = appendEntry(
    journal,
    'request-opened',
    { decisionHash: decisionHash(decision), uri: buildRequest(decision) },
    AT
  );
  journal = appendEntry(journal, 'paid-claimed', { txid: 'demo-txid-0001', demo: true }, AT);
  journal = appendEntry(journal, 'closed', {}, AT);
  return journal;
}

function approvalOnlyJournal(): JournalEntry[] {
  let journal = appendEntry([], 'rules-fixed', { rules }, AT);
  journal = appendEntry(journal, 'approval', approval('boris'), AT);
  journal = appendEntry(journal, 'approval', approval('dana'), AT);
  return journal;
}

describe('zgg CLI — verify', () => {
  it('Test 14: verify exits 0, prints internal consistency only, pins on --expect-rules, and fails wrong rules', () => {
    const bundlePath = tempFile('valid.bundle.json', JSON.stringify(exportBundle(fullJournal(), [decision])));

    const plain = runCli(['verify', bundlePath]);
    expect(plain.status).toBe(0);
    expect(plain.stdout).toContain('payment-request-checked');
    expect(plain.stdout).toContain(rulesHash(rules));
    expect(plain.stdout).toContain('approved');
    expect(plain.stdout).toContain('internal consistency only');
    expect(plain.stdout).toContain('pinned: false');

    const pinned = runCli(['verify', bundlePath, '--expect-rules', rulesHash(rules)]);
    expect(pinned.status).toBe(0);
    expect(pinned.stdout).toContain('pinned: true');
    expect(pinned.stdout).not.toContain('internal consistency only');
    expect(pinned.stdout).toContain('payment-request-checked');

    const wrong = runCli(['verify', bundlePath, '--expect-rules', '0'.repeat(64)]);
    expect(wrong.status).toBe(1);
    expect(wrong.stdout).toContain('failed');
    expect(wrong.stdout).toContain('pinned: false');
    expect(wrong.stdout).toContain('rulesHash does not match --expect-rules');

    for (const malformed of ['oops', 'A'.repeat(64), '0'.repeat(63)]) {
      const badPin = runCli(['verify', bundlePath, '--expect-rules', malformed]);
      expect(badPin.status).toBe(2);
      expect(badPin.stderr).toContain('Usage:');
      expect(badPin.stdout).toBe('');
    }
    const badPinEq = runCli(['verify', bundlePath, `--expect-rules=${'oops'}`]);
    expect(badPinEq.status).toBe(2);
    expect(badPinEq.stderr).toContain('Usage:');
  });

  it('verify prints approval-only for a quorum without a request', () => {
    const bundlePath = tempFile(
      'approval-only.bundle.json',
      JSON.stringify(exportBundle(approvalOnlyJournal(), [decision]))
    );
    const res = runCli(['verify', bundlePath]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('approval-only');
    expect(res.stdout).toContain('approved');
    expect(res.stdout).toContain('internal consistency only');
  });

  it('verify exits 1 on semantic failure and 2 on corrupt or unreadable input without stack traces', () => {
    let wrongUri = appendEntry([], 'rules-fixed', { rules }, AT);
    wrongUri = appendEntry(wrongUri, 'approval', approval('boris'), AT);
    wrongUri = appendEntry(wrongUri, 'approval', approval('dana'), AT);
    wrongUri = appendEntry(
      wrongUri,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: buildRequest(fx('decision.tampered.json')) },
      AT
    );
    const failedPath = tempFile('failed.bundle.json', JSON.stringify(exportBundle(wrongUri, [decision])));
    const failed = runCli(['verify', failedPath]);
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain('failed');

    const garbagePath = tempFile('garbage.bundle.json', '{not valid json');
    const garbage = runCli(['verify', garbagePath]);
    expect(garbage.status).toBe(2);
    expect(garbage.stdout).toContain('corrupt');
    expect(garbage.stderr).not.toContain('at ');

    const missing = runCli(['verify', join(dir, 'does-not-exist.json')]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('cannot read');
    expect(missing.stderr).not.toMatch(/\n\s+at /);

    const dupText = JSON.stringify(exportBundle(fullJournal(), [decision])).replace('"v":1', '"v":1,"v":1');
    const dupPath = tempFile('dup.bundle.json', dupText);
    const dup = runCli(['verify', dupPath]);
    expect(dup.status).toBe(2);
    expect(dup.stdout).toContain('corrupt');

    const tamperedFixturePath = fileURLToPath(
      new URL('../fixtures/demo/bundle.tampered.json', import.meta.url)
    );
    const tamperedFixture = runCli(['verify', tamperedFixturePath]);
    expect(tamperedFixture.status).toBe(1);
    expect(tamperedFixture.stdout).toContain('failed');
    expect(tamperedFixture.stdout).toContain('state: blocked');
  });

  it('escapes control characters in bundle diagnostics and unreadable paths', () => {
    const weirdMissing = join(dir, 'missing\n\u001b[31m.json');
    const missing = runCli(['verify', weirdMissing]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('cannot read');
    expectNoRawControls(missing.stderr);
    expect(missing.stderr).toContain('\\u001b');

    const dupWeirdText = JSON.stringify(exportBundle(fullJournal(), [decision])).replace(
      '"v":1',
      '"v":1,"x\\n\\u001bdup":1,"x\\n\\u001bdup":2'
    );
    const dupWeirdPath = tempFile('dup-weird.bundle.json', dupWeirdText);
    const dupWeird = runCli(['verify', dupWeirdPath]);
    expect(dupWeird.status).toBe(2);
    expect(dupWeird.stdout).toContain('corrupt');
    expectNoRawControls(dupWeird.stdout);
    expect(dupWeird.stdout).toContain('\\u001b');
  });

  it('A-B-A rules sequence exits 1 pending until fresh votes are appended', () => {
    const newRules: Rules = {
      ...rules,
      recusals: [...rules.recusals, { milestoneId: 'm2', memberId: 'dana' }],
    };
    let aba = approvalOnlyJournal();
    aba = appendEntry(aba, 'rules-fixed', { rules: newRules }, AT);
    aba = appendEntry(aba, 'rules-fixed', { rules }, AT);
    const abaPath = tempFile('aba.bundle.json', JSON.stringify(exportBundle(aba, [decision])));
    const abaRes = runCli(['verify', abaPath]);
    expect(abaRes.status).toBe(1);
    expect(abaRes.stdout).toContain('failed');
    expect(abaRes.stdout).toContain('quorum verdict is pending');

    let fresh = appendEntry(aba, 'approval', approval('boris'), AT);
    fresh = appendEntry(fresh, 'approval', approval('dana'), AT);
    const freshPath = tempFile('aba-fresh.bundle.json', JSON.stringify(exportBundle(fresh, [decision])));
    const freshRes = runCli(['verify', freshPath]);
    expect(freshRes.status).toBe(0);
    expect(freshRes.stdout).toContain('approval-only');
  });

  it('R4-1: earlier-period approval for an omitted decision version exits 1', () => {
    const second: Decision = { ...decision, amountZat: '1000001' };
    let journal = appendEntry([], 'rules-fixed', { rules }, AT);
    journal = appendEntry(journal, 'approval', approval('boris'), AT);
    journal = appendEntry(journal, 'approval', approval('dana'), AT);
    journal = appendEntry(journal, 'approval', approval('boris', second), AT);
    journal = appendEntry(journal, 'approval', approval('dana', second), AT);
    journal = appendEntry(journal, 'rules-fixed', { rules }, AT);
    journal = appendEntry(journal, 'approval', approval('boris'), AT);
    journal = appendEntry(journal, 'approval', approval('dana'), AT);
    const path = tempFile('r4-1.bundle.json', JSON.stringify(exportBundle(journal, [decision])));
    const res = runCli(['verify', path]);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('failed');
    expect(res.stdout).toContain('unknown decisionHash');
  });

  it('prints only corruption reasons for code 2 without derived state or rulesHash claims', () => {
    const brokenPath = fileURLToPath(
      new URL('../fixtures/demo/bundle.broken.json', import.meta.url)
    );
    const broken = runCli(['verify', brokenPath]);
    expect(broken.status).toBe(2);
    expect(broken.stdout).toContain('result: corrupt');
    expect(broken.stdout).toContain('reasons:');
    expect(broken.stdout).toContain('head');
    expect(broken.stdout).not.toContain('rulesHash:');
    expect(broken.stdout).not.toContain('verdict:');
    expect(broken.stdout).not.toContain('state:');
    expect(broken.stdout).not.toContain('pinned:');
    expect(broken.stdout).not.toContain('approved');
    expect(broken.stdout).not.toContain('internal consistency only');
  });

  it('rejects malformed UTF-8 in bundle, decision and key files with exit 2', () => {
    const badBundle = tempBytes('bad-utf8.bundle.json', [0x7b, 0x22, 0xff, 0x22, 0x7d]);
    const bundleRes = runCli(['verify', badBundle]);
    expect(bundleRes.status).toBe(2);
    expect(bundleRes.stdout).toBe('');
    expect(bundleRes.stderr).toContain('not valid UTF-8');
    expect(bundleRes.stderr).not.toMatch(/\n\s+at /);

    const decisionPath = tempFile('decision.json', fixtureText('decision.json'));
    const keyPath = tempFile('boris.key.json', fixtureText('boris.DEMO.key.json'));
    const badDecision = tempBytes('bad-utf8-decision.json', [0x7b, 0xff, 0x7d]);
    const decisionRes = runCli(['sign', badDecision, '--key', keyPath]);
    expect(decisionRes.status).toBe(2);
    expect(decisionRes.stdout).toBe('');
    expect(decisionRes.stderr).toContain('not valid UTF-8');
    expect(decisionRes.stderr).not.toMatch(/\n\s+at /);

    const badKey = tempBytes('bad-utf8-key.json', [0x7b, 0xff, 0x7d]);
    const keyRes = runCli(['sign', decisionPath, '--key', badKey]);
    expect(keyRes.status).toBe(2);
    expect(keyRes.stdout).toBe('');
    expect(keyRes.stderr).toContain('not valid UTF-8');
    expect(keyRes.stderr).not.toMatch(/\n\s+at /);
  });
});

describe('zgg CLI — sign, keygen, demo-keys and usage', () => {
  it('sign validates the decision, reads the key file and prints an Approval JSON', () => {
    const decisionPath = tempFile('decision.json', fixtureText('decision.json'));
    const keyPath = tempFile('boris.key.json', fixtureText('boris.DEMO.key.json'));
    const res = runCli(['sign', decisionPath, '--key', keyPath]);
    expect(res.status).toBe(0);
    const output = JSON.parse(res.stdout) as Approval;
    expect(output).toEqual(approval('boris'));
    expect(verifyApproval(output, rules)).toBe(true);

    const badDecisionPath = tempFile(
      'bad-decision.json',
      JSON.stringify({ ...decision, amountZat: '00' })
    );
    const badDecision = runCli(['sign', badDecisionPath, '--key', keyPath]);
    expect(badDecision.status).toBe(2);
    expect(badDecision.stderr).toContain('invalid decision');
    expect(badDecision.stdout).toBe('');
    expect(badDecision.stderr).not.toMatch(/\n\s+at /);

    const badKeyPath = tempFile('bad.key.json', JSON.stringify({ memberId: 'boris', secretKey: 'zz' }));
    const badKey = runCli(['sign', decisionPath, '--key', badKeyPath]);
    expect(badKey.status).toBe(2);
    expect(badKey.stderr).toContain('secretKey');

    const missingKey = runCli(['sign', decisionPath]);
    expect(missingKey.status).toBe(2);
    expect(missingKey.stderr).toContain('Usage:');

    const evilKey = 'x\n\u001b[31mINJECTED';
    const evilDecisionPath = tempFile(
      'evil-decision.json',
      JSON.stringify({ ...decision, [evilKey]: 1 })
    );
    const evilDecision = runCli(['sign', evilDecisionPath, '--key', keyPath]);
    expect(evilDecision.status).toBe(2);
    expect(evilDecision.stderr).toContain('invalid decision');
    expect(evilDecision.stderr).not.toContain('\u001b');
    expect(evilDecision.stderr).toContain('\\u001b');
    expectNoRawControls(evilDecision.stderr);
    expect(evilDecision.stdout).toBe('');
  });

  it('sign never prints key-file contents or raw controls from key-file errors', () => {
    const decisionPath = tempFile('decision.json', fixtureText('decision.json'));

    const dupMarker = tempFile(
      'dup-marker.key.json',
      '{"memberId":"boris","secretKey":"MARKER_KEY_ONE","secretKey":"MARKER_KEY_TWO"}'
    );
    const dupRes = runCli(['sign', decisionPath, '--key', dupMarker]);
    expect(dupRes.status).toBe(2);
    expect(dupRes.stderr).toContain('invalid key JSON');
    expect(dupRes.stderr).not.toContain('MARKER_KEY');
    expect(dupRes.stderr).not.toContain('secretKey');
    expectNoRawControls(dupRes.stderr);

    const markerPath = tempFile(
      'marker.key.json',
      JSON.stringify({ memberId: 'boris', secretKey: 'MARKER_KEY_THREE' })
    );
    const markerRes = runCli(['sign', decisionPath, '--key', markerPath]);
    expect(markerRes.status).toBe(2);
    expect(markerRes.stderr).not.toContain('MARKER_KEY');
    expectNoRawControls(markerRes.stderr);

    const evilDupText = '{"memberId":"boris","bad\\n\\u001b":1,"bad\\n\\u001b":2}';
    const evilDupPath = tempFile('evil-dup.key.json', evilDupText);
    const evilDup = runCli(['sign', decisionPath, '--key', evilDupPath]);
    expect(evilDup.status).toBe(2);
    expect(evilDup.stderr).toContain('invalid key JSON');
    expect(evilDup.stderr).not.toContain('\\u001b');
    expect(evilDup.stderr).not.toContain('\u001b');
    expectNoRawControls(evilDup.stderr);
  });

  it('keygen prints a fresh key pair and warns to keep the secret key private', () => {
    const first = runCli(['keygen', 'newmember']);
    expect(first.status).toBe(0);
    const key = JSON.parse(first.stdout) as { memberId: string; secretKey: string; pubkey: string };
    expect(Object.keys(key).sort()).toEqual(['memberId', 'pubkey', 'secretKey']);
    expect(key.memberId).toBe('newmember');
    expect(key.secretKey).toMatch(/^[0-9a-f]{64}$/);
    expect(key.pubkey).toMatch(/^[0-9a-f]{64}$/);
    expect(key.pubkey).toBe(bytesToHexLower(ed25519.getPublicKey(hexToBytes(key.secretKey))));
    expect(first.stderr).toMatch(/WARNING/i);
    expect(first.stderr).toMatch(/private/i);

    const second = runCli(['keygen', 'newmember']);
    expect(second.status).toBe(0);
    expect((JSON.parse(second.stdout) as { secretKey: string }).secretKey).not.toBe(key.secretKey);

    const invalid = runCli(['keygen', 'Bad Id']);
    expect(invalid.status).toBe(2);
    expect(invalid.stderr).toContain('memberId');
  });

  it('demo-keys prints member ids and pubkeys with a DEMO warning and no secret keys', () => {
    const res = runCli(['demo-keys']);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('DEMO');
    for (const id of ['aliya', 'boris', 'dana'] as const) {
      expect(res.stdout).toContain(id);
      expect(res.stdout).toContain(keys[id].pubkey);
      expect(res.stdout).not.toContain(keys[id].secretKey);
    }
  });

  it('prints usage to stderr and exits 2 for unknown commands', () => {
    const res = runCli(['nope']);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('Usage:');
    expect(res.stdout).toBe('');

    const none = runCli([]);
    expect(none.status).toBe(2);
    expect(none.stderr).toContain('Usage:');
  });
});
