import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  appendEntry,
  buildRequest,
  bytesToHexLower,
  decisionHash,
  entryHash,
  exportBundle,
  hexToBytes,
  rulesHash,
  signDecision,
  signRules,
  verifyApproval,
  verifyRulesSignature,
  ZERO_HASH,
} from '@zgg/core';
import type { Approval, Decision, JournalEntry, Rules, RulesSignature } from '@zgg/core';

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
const endorsement = (memberId: 'aliya' | 'boris' | 'dana'): RulesSignature =>
  signRules(rulesHash(rules), memberId, hexToBytes(keys[memberId].secretKey));

/** rules-fixed followed by endorsements from boris+dana (threshold 2). */
function endorsedPrefix(): JournalEntry[] {
  let journal = appendEntry([], 'rules-fixed', { rules }, AT);
  journal = appendEntry(journal, 'rules-signature', endorsement('boris'), AT);
  journal = appendEntry(journal, 'rules-signature', endorsement('dana'), AT);
  return journal;
}

function fullJournal(): JournalEntry[] {
  let journal = endorsedPrefix();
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
  let journal = endorsedPrefix();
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

  it('A-B-A rules sequence exits 1 rules-pending until fresh endorsements and votes are appended', () => {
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
    expect(abaRes.stdout).toContain('rules not endorsed: 0 of 2');

    let fresh = appendEntry(aba, 'rules-signature', endorsement('boris'), AT);
    fresh = appendEntry(fresh, 'rules-signature', endorsement('dana'), AT);
    fresh = appendEntry(fresh, 'approval', approval('boris'), AT);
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

describe('zgg CLI — init and add-approval (multi-machine real mode)', () => {
  type KeyFile = { memberId: string; secretKey: string; pubkey: string };

  function keygenAs(id: string): KeyFile {
    const res = runCli(['keygen', id]);
    expect(res.status).toBe(0);
    return JSON.parse(res.stdout) as KeyFile;
  }

  function signViaCli(decisionPath: string, keyPath: string, outName: string): string {
    const res = runCli(['sign', decisionPath, '--key', keyPath]);
    expect(res.status).toBe(0);
    return tempFile(outName, res.stdout);
  }

  function signRulesViaCli(rulesPath: string, keyPath: string, outName: string): string {
    const res = runCli(['sign-rules', rulesPath, '--key', keyPath]);
    expect(res.status).toBe(0);
    return tempFile(outName, res.stdout);
  }

  /** Builds a journal chain with valid hashes, allowing hand-picked payloads. */
  function chainOf(specs: Array<{ type: string; payload: unknown; at?: string }>): JournalEntry[] {
    let prev = ZERO_HASH;
    return specs.map((spec, index) => {
      const entry = {
        seq: index,
        prevHash: prev,
        type: spec.type,
        payload: spec.payload,
        at: spec.at ?? AT,
      } as JournalEntry;
      prev = entryHash(entry);
      return entry;
    });
  }

  function realModeSetup(tag: string) {
    const aliya = keygenAs('aliya');
    const boris = keygenAs('boris');
    const dana = keygenAs('dana');
    const aliyaKeyPath = tempFile(`${tag}.aliya.key.json`, JSON.stringify(aliya, null, 2));
    const borisKeyPath = tempFile(`${tag}.boris.key.json`, JSON.stringify(boris, null, 2));
    const danaKeyPath = tempFile(`${tag}.dana.key.json`, JSON.stringify(dana, null, 2));
    const realRules: Rules = {
      version: 1,
      grantId: 'cli-grant',
      members: [
        { id: 'aliya', name: 'Aliya (CLI)', pubkey: aliya.pubkey },
        { id: 'boris', name: 'Boris (CLI)', pubkey: boris.pubkey },
        { id: 'dana', name: 'Dana (CLI)', pubkey: dana.pubkey },
      ],
      threshold: 2,
      recusals: [{ milestoneId: 'm1', memberId: 'aliya' }],
    };
    const realDecision: Decision = { ...decision, grantId: 'cli-grant', rulesHash: rulesHash(realRules) };
    const rulesPath = tempFile(`${tag}.rules.json`, JSON.stringify(realRules, null, 2));
    const decisionPath = tempFile(`${tag}.decision.json`, JSON.stringify(realDecision, null, 2));
    const bundlePath = join(dir, `${tag}.bundle.json`);
    return {
      aliya,
      boris,
      dana,
      aliyaKeyPath,
      borisKeyPath,
      danaKeyPath,
      realRules,
      realDecision,
      rulesPath,
      decisionPath,
      bundlePath,
    };
  }

  it('keygen x3 -> init -> sign-rules x2 -> add-approval (signatures) -> sign x2 -> add-approval -> verify exits 0; without rules signatures verify exits 1', () => {
    const s = realModeSetup('happy');
    const initRes = runCli([
      'init',
      '--rules',
      s.rulesPath,
      '--decision',
      s.decisionPath,
      '--out',
      s.bundlePath,
    ]);
    expect(initRes.status).toBe(0);
    expect(initRes.stdout).toContain(rulesHash(s.realRules));
    const bundle = JSON.parse(readFileSync(s.bundlePath, 'utf8')) as {
      v: number;
      decisions: Decision[];
      journal: JournalEntry[];
      head: { seq: number; hash: string };
    };
    expect(bundle.v).toBe(1);
    expect(bundle.decisions).toHaveLength(1);
    expect(bundle.journal).toHaveLength(1);
    expect(bundle.journal[0]!.type).toBe('rules-fixed');
    expect(bundle.journal[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/);
    expect(bundle.head).toEqual({ seq: 0, hash: entryHash(bundle.journal[0]!) });

    // init alone: rules-pending -> verify exits 1.
    const pendingRes = runCli(['verify', s.bundlePath]);
    expect(pendingRes.status).toBe(1);
    expect(pendingRes.stdout).toContain('state: rules-pending');
    expect(pendingRes.stdout).toContain('rules not endorsed: 0 of 2');

    // sign-rules for boris and dana (threshold 2).
    const sigBoris = signRulesViaCli(s.rulesPath, s.borisKeyPath, 'happy.sig-boris.json');
    const sigDana = signRulesViaCli(s.rulesPath, s.danaKeyPath, 'happy.sig-dana.json');
    const bundle2Path = join(dir, 'happy.bundle2.json');
    const addSigs = runCli(['add-approval', s.bundlePath, sigBoris, sigDana, '--out', bundle2Path]);
    expect(addSigs.status).toBe(0);
    expect(addSigs.stdout).toContain('2 rules-signature(s)');
    expect(addSigs.stdout).toContain('rules endorsed: 2/2');

    // sign x2 approvals and append.
    const approvalBoris = signViaCli(s.decisionPath, s.borisKeyPath, 'happy.approval-boris.json');
    const approvalDana = signViaCli(s.decisionPath, s.danaKeyPath, 'happy.approval-dana.json');
    const bundle3Path = join(dir, 'happy.bundle3.json');
    const addRes = runCli([
      'add-approval',
      bundle2Path,
      approvalBoris,
      approvalDana,
      '--out',
      bundle3Path,
    ]);
    expect(addRes.status).toBe(0);
    expect(addRes.stdout).toContain('2/2 counted');
    expect(addRes.stdout).toContain(decisionHash(s.realDecision));
    expect(addRes.stdout).toContain('verdict: approved');

    const verifyRes = runCli(['verify', bundle3Path]);
    expect(verifyRes.status).toBe(0);
    expect(verifyRes.stdout).toContain('approval-only');
    expect(verifyRes.stdout).toContain('verdict: approved');
    expect(verifyRes.stdout).toContain(rulesHash(s.realRules));

    // Approvals without any rules signatures: verify exits 1 (rules-pending).
    const noSigBundlePath = join(dir, 'happy.no-sigs.bundle.json');
    const noSigs = runCli([
      'add-approval',
      s.bundlePath,
      approvalBoris,
      approvalDana,
      '--out',
      noSigBundlePath,
    ]);
    expect(noSigs.status).toBe(0);
    const noSigVerify = runCli(['verify', noSigBundlePath]);
    expect(noSigVerify.status).toBe(1);
    expect(noSigVerify.stdout).toContain('state: rules-pending');
    expect(noSigVerify.stdout).toContain('rules not endorsed: 0 of 2');
  });

  it('sign-rules validates the rules and the key file and prints a RulesSignature JSON', () => {
    const s = realModeSetup('signrules');
    const rulesPath = s.rulesPath;
    const keyPath = s.borisKeyPath;
    const res = runCli(['sign-rules', rulesPath, '--key', keyPath]);
    expect(res.status).toBe(0);
    const output = JSON.parse(res.stdout) as RulesSignature;
    expect(output).toEqual({ memberId: 'boris', rulesHash: rulesHash(s.realRules), sig: expect.stringMatching(/^[0-9a-f]{128}$/) });
    expect(verifyRulesSignature(output, s.realRules)).toBe(true);

    const badRulesPath = tempFile(
      'signrules.bad-rules.json',
      JSON.stringify({ ...s.realRules, threshold: 9 }, null, 2)
    );
    const badRules = runCli(['sign-rules', badRulesPath, '--key', keyPath]);
    expect(badRules.status).toBe(2);
    expect(badRules.stderr).toContain('invalid rules');
    expect(badRules.stdout).toBe('');

    const badKeyPath = tempFile('signrules.bad.key.json', JSON.stringify({ memberId: 'boris', secretKey: 'zz' }));
    const badKey = runCli(['sign-rules', rulesPath, '--key', badKeyPath]);
    expect(badKey.status).toBe(2);
    expect(badKey.stderr).toContain('secretKey');

    const missingKey = runCli(['sign-rules', rulesPath]);
    expect(missingKey.status).toBe(2);
    expect(missingKey.stderr).toContain('Usage:');
  });

  it('refuses rules-signatures with a foreign rulesHash, wrong key, or duplicate: exit 1, nothing written', () => {
    const s = realModeSetup('sigrefusal');
    expect(
      runCli(['init', '--rules', s.rulesPath, '--decision', s.decisionPath, '--out', s.bundlePath])
        .status
    ).toBe(0);

    // Foreign rulesHash: signed for different rules.
    const otherRules: Rules = { ...s.realRules, grantId: 'other-grant' };
    const otherRulesPath = tempFile('sigrefusal.other-rules.json', JSON.stringify(otherRules, null, 2));
    const foreignSig = signRulesViaCli(otherRulesPath, s.borisKeyPath, 'sigrefusal.foreign-sig.json');
    const out1 = join(dir, 'sigrefusal.never1.json');
    const res1 = runCli(['add-approval', s.bundlePath, foreignSig, '--out', out1]);
    expect(res1.status).toBe(1);
    expect(res1.stderr).toContain('does not verify');
    expect(res1.stderr).toContain('rulesHash does not match');
    expect(existsSync(out1)).toBe(false);

    // Wrong key for the member (eve signs as boris).
    const eve = keygenAs('eve');
    const eveKeyPath = tempFile('sigrefusal.eve.key.json', JSON.stringify(eve, null, 2));
    const eveSigRes = runCli(['sign-rules', s.rulesPath, '--key', eveKeyPath]);
    expect(eveSigRes.status).toBe(0);
    const eveSig = JSON.parse(eveSigRes.stdout) as RulesSignature;
    const forged = tempFile('sigrefusal.forged-sig.json', JSON.stringify({ ...eveSig, memberId: 'boris' }, null, 2));
    const out2 = join(dir, 'sigrefusal.never2.json');
    const res2 = runCli(['add-approval', s.bundlePath, forged, '--out', out2]);
    expect(res2.status).toBe(1);
    expect(res2.stderr).toContain('does not verify');
    expect(existsSync(out2)).toBe(false);

    // Exact duplicate of an already recorded rules-signature.
    const good = signRulesViaCli(s.rulesPath, s.borisKeyPath, 'sigrefusal.good-sig.json');
    const bundle2Path = join(dir, 'sigrefusal.bundle2.json');
    expect(runCli(['add-approval', s.bundlePath, good, '--out', bundle2Path]).status).toBe(0);
    const out3 = join(dir, 'sigrefusal.never3.json');
    const res3 = runCli(['add-approval', bundle2Path, good, '--out', out3]);
    expect(res3.status).toBe(1);
    expect(res3.stderr).toContain('exact duplicate');
    expect(existsSync(out3)).toBe(false);

    // Malformed rules-signature shape.
    const malformedPath = tempFile(
      'sigrefusal.malformed.json',
      JSON.stringify({ memberId: 'boris', rulesHash: 'zz' })
    );
    const out4 = join(dir, 'sigrefusal.never4.json');
    const res4 = runCli(['add-approval', s.bundlePath, malformedPath, '--out', out4]);
    expect(res4.status).toBe(1);
    expect(res4.stderr).toContain('invalid rules-signature');
    expect(existsSync(out4)).toBe(false);
  });

  it('refuses an approval signed by a key outside the rules: exit 1, nothing written', () => {
    const s = realModeSetup('wrongkey');
    expect(
      runCli(['init', '--rules', s.rulesPath, '--decision', s.decisionPath, '--out', s.bundlePath])
        .status
    ).toBe(0);
    const eve = keygenAs('eve');
    const eveKeyPath = tempFile('wrongkey.eve.key.json', JSON.stringify(eve, null, 2));
    const approvalEve = signViaCli(s.decisionPath, eveKeyPath, 'wrongkey.approval-eve.json');
    const outPath = join(dir, 'wrongkey.never.json');
    const res = runCli(['add-approval', s.bundlePath, approvalEve, '--out', outPath]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('does not verify');
    expectNoRawControls(res.stderr);
    expect(existsSync(outPath)).toBe(false);
  });

  it('refuses an approval for a decision not in the bundle: exit 1, nothing written', () => {
    const s = realModeSetup('unknown');
    expect(
      runCli(['init', '--rules', s.rulesPath, '--decision', s.decisionPath, '--out', s.bundlePath])
        .status
    ).toBe(0);
    const other: Decision = { ...s.realDecision, amountZat: '1000001' };
    const otherPath = tempFile('unknown.other-decision.json', JSON.stringify(other, null, 2));
    const approvalOther = signViaCli(otherPath, s.borisKeyPath, 'unknown.approval-other.json');
    const outPath = join(dir, 'unknown.never.json');
    const res = runCli(['add-approval', s.bundlePath, approvalOther, '--out', outPath]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('unknown decisionHash');
    expect(existsSync(outPath)).toBe(false);
  });

  it('refuses an exact duplicate approval: exit 1, nothing written', () => {
    const s = realModeSetup('dupexact');
    const initRes = runCli([
      'init',
      '--rules',
      s.rulesPath,
      '--decision',
      s.decisionPath,
      '--out',
      s.bundlePath,
    ]);
    expect(initRes.status, `stderr: ${initRes.stderr}`).toBe(0);
    const approvalBoris = signViaCli(s.decisionPath, s.borisKeyPath, 'dupexact.approval-boris.json');
    const bundle2Path = join(dir, 'dupexact.bundle2.json');
    expect(
      runCli(['add-approval', s.bundlePath, approvalBoris, '--out', bundle2Path]).status
    ).toBe(0);
    const outPath = join(dir, 'dupexact.never.json');
    const res = runCli(['add-approval', bundle2Path, approvalBoris, '--out', outPath]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('duplicate');
    expect(existsSync(outPath)).toBe(false);
  });

  it('refuses to overwrite an existing --out for init and add-approval, and --out equal to the input', () => {
    const s = realModeSetup('overwrite');
    expect(
      runCli(['init', '--rules', s.rulesPath, '--decision', s.decisionPath, '--out', s.bundlePath])
        .status
    ).toBe(0);
    const again = runCli(['init', '--rules', s.rulesPath, '--decision', s.decisionPath, '--out', s.bundlePath]);
    expect(again.status).toBe(2);
    expect(again.stderr).toContain('refusing to overwrite');

    const approvalBoris = signViaCli(s.decisionPath, s.borisKeyPath, 'overwrite.approval-boris.json');
    const occupiedPath = tempFile('overwrite.occupied.json', 'occupied');
    const addRes = runCli(['add-approval', s.bundlePath, approvalBoris, '--out', occupiedPath]);
    expect(addRes.status).toBe(2);
    expect(addRes.stderr).toContain('refusing to overwrite');
    expect(readFileSync(occupiedPath, 'utf8')).toBe('occupied');

    const sameAsInput = runCli(['add-approval', s.bundlePath, approvalBoris, '--out', s.bundlePath]);
    expect(sameAsInput.status).toBe(2);
    expect(sameAsInput.stderr).toContain('--out must be different');
  });

  it('refuses add-approval once a request is open: exit 1, nothing written', () => {
    const s = realModeSetup('openreq');
    const approvalAliya = signViaCli(s.decisionPath, s.aliyaKeyPath, 'openreq.approval-aliya.json');
    const hash = decisionHash(s.realDecision);
    const journal = chainOf([
      { type: 'rules-fixed', payload: { rules: s.realRules } },
      {
        type: 'approval',
        payload: signDecision(hash, 'boris', hexToBytes(s.boris.secretKey)),
      },
      {
        type: 'approval',
        payload: signDecision(hash, 'dana', hexToBytes(s.dana.secretKey)),
      },
      { type: 'request-opened', payload: { decisionHash: hash, uri: buildRequest(s.realDecision) } },
    ]);
    const openedPath = tempFile(
      'openreq.opened.bundle.json',
      JSON.stringify(exportBundle(journal, [s.realDecision]), null, 2)
    );
    const outPath = join(dir, 'openreq.never.json');
    const res = runCli(['add-approval', openedPath, approvalAliya, '--out', outPath]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('request is open');
    expect(existsSync(outPath)).toBe(false);
  });

  it('verify exits 2 for demo:false non-hex txid and for an invalid at timestamp', () => {
    const s = realModeSetup('structural');
    const hash = decisionHash(s.realDecision);
    const approveBoris = signDecision(hash, 'boris', hexToBytes(s.boris.secretKey));
    const approveDana = signDecision(hash, 'dana', hexToBytes(s.dana.secretKey));

    const badTxid = chainOf([
      { type: 'rules-fixed', payload: { rules: s.realRules } },
      { type: 'approval', payload: approveBoris },
      { type: 'approval', payload: approveDana },
      { type: 'request-opened', payload: { decisionHash: hash, uri: buildRequest(s.realDecision) } },
      { type: 'paid-claimed', payload: { txid: 'not-a-txid', demo: false } },
    ]);
    const badTxidPath = tempFile(
      'structural.bad-txid.bundle.json',
      JSON.stringify(exportBundle(badTxid, [s.realDecision]), null, 2)
    );
    const txidRes = runCli(['verify', badTxidPath]);
    expect(txidRes.status).toBe(2);
    expect(txidRes.stdout).toContain('corrupt');
    expect(txidRes.stdout).toContain('txid');

    const badAt = chainOf([
      { type: 'rules-fixed', payload: { rules: s.realRules } },
      { type: 'approval', payload: approveBoris, at: '2026-02-30T00:00:00Z' },
    ]);
    const badAtPath = tempFile(
      'structural.bad-at.bundle.json',
      JSON.stringify(exportBundle(badAt, [s.realDecision]), null, 2)
    );
    const atRes = runCli(['verify', badAtPath]);
    expect(atRes.status).toBe(2);
    expect(atRes.stdout).toContain('corrupt');
    expect(atRes.stdout).toContain('at must be');
  });

  it('init exits 2 on invalid rules and on a decision whose rulesHash mismatches', () => {
    const s = realModeSetup('badinit');
    const badRulesPath = tempFile(
      'badinit.bad-rules.json',
      JSON.stringify({ ...s.realRules, threshold: 9 }, null, 2)
    );
    const badRules = runCli([
      'init',
      '--rules',
      badRulesPath,
      '--decision',
      s.decisionPath,
      '--out',
      join(dir, 'badinit.x1.json'),
    ]);
    expect(badRules.status).toBe(2);
    expect(badRules.stderr).toContain('invalid rules');
    expect(existsSync(join(dir, 'badinit.x1.json'))).toBe(false);

    const wrongHashPath = tempFile(
      'badinit.wrong-hash.json',
      JSON.stringify({ ...s.realDecision, rulesHash: '0'.repeat(64) }, null, 2)
    );
    const wrongHash = runCli([
      'init',
      '--rules',
      s.rulesPath,
      '--decision',
      wrongHashPath,
      '--out',
      join(dir, 'badinit.x2.json'),
    ]);
    expect(wrongHash.status).toBe(2);
    expect(wrongHash.stderr).toContain('rulesHash');
    expect(existsSync(join(dir, 'badinit.x2.json'))).toBe(false);
  });
});
