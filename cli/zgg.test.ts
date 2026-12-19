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

function runCli(args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8' });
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
