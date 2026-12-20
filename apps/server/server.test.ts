// Grant server tests (docs/server-api.md contract v1).
// Each test starts the server on an ephemeral port with a fresh temp DATA_DIR.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  appendEntry,
  buildRequest,
  bytesToHexLower,
  decisionHash,
  exportBundle,
  rulesHash,
  signDecision,
  signRules,
  verifyJournal,
} from '@zgg/core';
import type { Bundle, Decision, JournalEntry, Rules } from '@zgg/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGrantServer } from './server.ts';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI_PATH = fileURLToPath(new URL('../../cli/zgg.ts', import.meta.url));

const demoDecision = JSON.parse(
  readFileSync(new URL('../../fixtures/demo/decision.json', import.meta.url), 'utf8'),
) as { recipient: string };
const TESTNET_UA: string = demoDecision.recipient;

const TIMEOUT_MS = 10_000;

let server: Server;
let dataDir: string;
let base: string;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'zgg-server-'));
  server = createGrantServer({ dataDir });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  rmSync(dataDir, { recursive: true, force: true });
});

async function postJson(path: string, body: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function getJson(path: string): Promise<Response> {
  return fetch(`${base}${path}`);
}

function draftBody(grantId: string, opts?: { threshold?: number; withDecision?: boolean }): Record<string, unknown> {
  return {
    grantId,
    milestoneId: 'm1',
    threshold: opts?.threshold ?? 2,
    members: [
      { id: 'al', name: 'Alice' },
      { id: 'bo', name: 'Bob' },
    ],
    recusals: [],
    decision: opts?.withDecision === false
      ? undefined
      : { recipient: TESTNET_UA, amountZat: '1000000', memo: 'milestone 1 payout' },
  };
}

async function createDraft(
  grantId: string,
  opts?: { threshold?: number; withDecision?: boolean },
): Promise<{ coordinatorToken: string; invites: { memberId: string; inviteToken: string }[] }> {
  const res = await postJson('/api/grants', draftBody(grantId, opts));
  expect(res.status).toBe(201);
  return (await res.json()) as { coordinatorToken: string; invites: { memberId: string; inviteToken: string }[] };
}

interface ActiveState {
  grantId: string;
  coordinatorToken: string;
  invites: { memberId: string; inviteToken: string }[];
  keys: Map<string, Uint8Array>;
  rules: Rules;
  decision: Decision;
  bundle: Bundle;
  decisionHash: string;
  revision: number;
}

/** Full setup: create draft, post all pubkeys, activate with a core-built bundle
 *  (rules-fixed, threshold rules-signatures, quorum approvals). */
async function setupActiveGrant(grantId: string): Promise<ActiveState> {
  const { coordinatorToken, invites } = await createDraft(grantId);
  const keys = new Map<string, Uint8Array>([
    ['al', ed25519.utils.randomSecretKey()],
    ['bo', ed25519.utils.randomSecretKey()],
  ]);
  const pubkey = (sk: Uint8Array): string => bytesToHexLower(ed25519.getPublicKey(sk));
  for (const memberId of ['al', 'bo']) {
    const invite = invites.find((i) => i.memberId === memberId)!;
    const res = await postJson(
      `/api/grants/${grantId}/members/${memberId}/pubkey?invite=${invite.inviteToken}`,
      { pubkey: pubkey(keys.get(memberId)!) },
    );
    expect(res.status).toBe(200);
  }
  const rules: Rules = {
    version: 1,
    grantId,
    members: [
      { id: 'al', name: 'Alice', pubkey: pubkey(keys.get('al')!) },
      { id: 'bo', name: 'Bob', pubkey: pubkey(keys.get('bo')!) },
    ],
    threshold: 2,
    recusals: [],
  };
  const rh = rulesHash(rules);
  const decision: Decision = {
    v: 1,
    grantId,
    milestoneId: 'm1',
    rulesHash: rh,
    network: 'test',
    recipient: TESTNET_UA,
    amountZat: '1000000',
    memo: 'milestone 1 payout',
  };
  const dh = decisionHash(decision);
  const at = (n: number): string => new Date(Date.UTC(2026, 11, 20, 12, 0, n)).toISOString();
  let journal: JournalEntry[] = appendEntry([], 'rules-fixed', { rules }, at(0));
  for (const id of ['al', 'bo']) {
    journal = appendEntry(journal, 'rules-signature', signRules(rh, id, keys.get(id)!), at(1));
  }
  for (const id of ['al', 'bo']) {
    journal = appendEntry(journal, 'approval', signDecision(dh, id, keys.get(id)!), at(2));
  }
  const bundle = exportBundle(journal, [decision]);
  expect(verifyJournal(bundle.journal, bundle.decisions).ok).toBe(true);
  const res = await postJson(`/api/grants/${grantId}/activate?coord=${coordinatorToken}`, { bundle });
  expect(res.status).toBe(200);
  const { revision } = (await res.json()) as { revision: number };
  return { grantId, coordinatorToken, invites, keys, rules, decision, bundle, decisionHash: dh, revision };
}

describe('grant server', () => {
  it('creates a draft and returns invite links; GET shows the draft; duplicate grantId is 409', async () => {
    const res = await postJson('/api/grants', draftBody('g-draft'));
    expect(res.status).toBe(201);
    const data = (await res.json()) as {
      grantId: string;
      coordinatorToken: string;
      invites: { memberId: string; inviteToken: string }[];
    };
    expect(data.grantId).toBe('g-draft');
    expect(data.coordinatorToken).toMatch(/^[A-Za-z0-9_-]{40,50}$/);
    expect(data.invites.map((i) => i.memberId).sort()).toEqual(['al', 'bo']);
    for (const invite of data.invites) expect(invite.inviteToken).toMatch(/^[A-Za-z0-9_-]{40,50}$/);

    const g = await (await getJson('/api/grants/g-draft')).json();
    expect(g.status).toBe('draft');
    expect(g.revision).toBe(0);
    expect(g.bundle).toBeNull();
    expect(g.draft.threshold).toBe(2);
    expect(g.draft.members).toEqual([
      { id: 'al', name: 'Alice', pubkey: null },
      { id: 'bo', name: 'Bob', pubkey: null },
    ]);
    expect(g.draft.decision).toEqual({
      recipient: TESTNET_UA,
      amountZat: '1000000',
      memo: 'milestone 1 payout',
    });

    const dup = await postJson('/api/grants', draftBody('g-draft'));
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as { error: string }).error).toBe('grant-exists');

    // The first decision is optional.
    const noDecision = await postJson('/api/grants', draftBody('g-nodecision', { withDecision: false }));
    expect(noDecision.status).toBe(201);
    const nd = (await (await getJson('/api/grants/g-nodecision')).json()) as {
      draft: { decision: unknown };
    };
    expect(nd.draft.decision).toBeNull();

    const missing = await getJson('/api/grants/nope');
    expect(missing.status).toBe(404);
  });

  it('rejects pubkey uploads with a bad invite token (403)', async () => {
    await createDraft('g-bad-token');
    const pk = bytesToHexLower(ed25519.getPublicKey(ed25519.utils.randomSecretKey()));

    const wrong = await postJson('/api/grants/g-bad-token/members/al/pubkey?invite=wrong-token', { pubkey: pk });
    expect(wrong.status).toBe(403);
    expect(((await wrong.json()) as { error: string }).error).toBe('bad-token');

    const none = await postJson('/api/grants/g-bad-token/members/al/pubkey', { pubkey: pk });
    expect(none.status).toBe(403);
  });

  it('handles pubkey conflicts: idempotent same value, 409 for a different value and for duplicates', async () => {
    const { invites } = await createDraft('g-pubkey');
    const invite = invites.find((i) => i.memberId === 'al')!;
    const sk = ed25519.utils.randomSecretKey();
    const pk = bytesToHexLower(ed25519.getPublicKey(sk));
    const otherPk = bytesToHexLower(ed25519.getPublicKey(ed25519.utils.randomSecretKey()));

    const first = await postJson(`/api/grants/g-pubkey/members/al/pubkey?invite=${invite.inviteToken}`, { pubkey: pk });
    expect(first.status).toBe(200);

    const same = await postJson(`/api/grants/g-pubkey/members/al/pubkey?invite=${invite.inviteToken}`, { pubkey: pk });
    expect(same.status).toBe(200);

    // A structurally invalid key is rejected even with a valid token.
    const badKey = await postJson(`/api/grants/g-pubkey/members/al/pubkey?invite=${invite.inviteToken}`, {
      pubkey: '00'.repeat(32),
    });
    expect(badKey.status).toBe(400);
    expect(((await badKey.json()) as { error: string }).error).toBe('invalid-pubkey');

    const different = await postJson(`/api/grants/g-pubkey/members/al/pubkey?invite=${invite.inviteToken}`, {
      pubkey: otherPk,
    });
    expect(different.status).toBe(409);

    const taken = await postJson(`/api/grants/g-pubkey/members/bo/pubkey?invite=${invites.find((i) => i.memberId === 'bo')!.inviteToken}`, {
      pubkey: pk,
    });
    expect(taken.status).toBe(409);
  });

  it('activates with a bundle built via core and returns revision 1; GET exposes the bundle', async () => {
    const state = await setupActiveGrant('g-active');
    expect(state.revision).toBe(1);

    const g = (await (await getJson('/api/grants/g-active')).json()) as {
      status: string;
      revision: number;
      bundle: Bundle;
    };
    expect(g.status).toBe('active');
    expect(g.revision).toBe(1);
    expect(g.bundle.head.hash).toBe(state.bundle.head.hash);
    expect(g.bundle.journal).toHaveLength(state.bundle.journal.length);
  });

  it('rejects activation with mismatched rules (4xx) and a bad coordinator token (403)', async () => {
    const { coordinatorToken, invites } = await createDraft('g-mismatch');
    const keys = new Map<string, Uint8Array>([
      ['al', ed25519.utils.randomSecretKey()],
      ['bo', ed25519.utils.randomSecretKey()],
    ]);
    const pubkey = (sk: Uint8Array): string => bytesToHexLower(ed25519.getPublicKey(sk));
    for (const memberId of ['al', 'bo']) {
      const invite = invites.find((i) => i.memberId === memberId)!;
      const res = await postJson(`/api/grants/g-mismatch/members/${memberId}/pubkey?invite=${invite.inviteToken}`, {
        pubkey: pubkey(keys.get(memberId)!),
      });
      expect(res.status).toBe(200);
    }
    const mkRules = (threshold: number, names: string[]): Rules => ({
      version: 1,
      grantId: 'g-mismatch',
      members: [
        { id: 'al', name: names[0]!, pubkey: pubkey(keys.get('al')!) },
        { id: 'bo', name: names[1]!, pubkey: pubkey(keys.get('bo')!) },
      ],
      threshold,
      recusals: [],
    });

    // Wrong threshold: rules no longer equal the draft.
    const wrongThreshold: Rules = mkRules(1, ['Alice', 'Bob']);
    const j1 = appendEntry([], 'rules-fixed', { rules: wrongThreshold }, new Date().toISOString());
    const b1 = exportBundle(j1, []);
    const r1 = await postJson(`/api/grants/g-mismatch/activate?coord=${coordinatorToken}`, { bundle: b1 });
    expect(r1.status).toBe(400);
    expect(((await r1.json()) as { error: string }).error).toBe('rules-mismatch');

    // Wrong member name.
    const wrongName: Rules = mkRules(2, ['Alicia', 'Bob']);
    const j2 = appendEntry([], 'rules-fixed', { rules: wrongName }, new Date().toISOString());
    const b2 = exportBundle(j2, []);
    const r2 = await postJson(`/api/grants/g-mismatch/activate?coord=${coordinatorToken}`, { bundle: b2 });
    expect(r2.status).toBe(400);

    // Correct rules but bad coordinator token.
    const okRules: Rules = mkRules(2, ['Alice', 'Bob']);
    const j3 = appendEntry([], 'rules-fixed', { rules: okRules }, new Date().toISOString());
    const b3 = exportBundle(j3, []);
    const r3 = await postJson('/api/grants/g-mismatch/activate?coord=wrong', { bundle: b3 });
    expect(r3.status).toBe(403);
  });

  it('appends a valid extension and bumps the revision', async () => {
    const state = await setupActiveGrant('g-append');
    const journal = appendEntry(
      state.bundle.journal,
      'request-opened',
      { decisionHash: state.decisionHash, uri: buildRequest(state.decision) },
      new Date().toISOString(),
    );
    const extBundle = exportBundle(journal, [state.decision]);
    const res = await postJson('/api/grants/g-append/journal', { baseRevision: 1, bundle: extBundle });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { revision: number }).revision).toBe(2);

    const g = (await (await getJson('/api/grants/g-append')).json()) as { revision: number; bundle: Bundle };
    expect(g.revision).toBe(2);
    expect(g.bundle.head.hash).toBe(extBundle.head.hash);
  });

  it('rejects appends that add a new rules-fixed entry (committee replacement) and leaves state unchanged', async () => {
    const state = await setupActiveGrant('g-rules-swap');
    const attackerKey = ed25519.utils.randomSecretKey();
    const rules2: Rules = {
      ...state.rules,
      members: [
        { id: 'al', name: 'Alice', pubkey: bytesToHexLower(ed25519.getPublicKey(attackerKey)) },
        state.rules.members[1]!,
      ],
      threshold: 1,
    };
    const journal = appendEntry(state.bundle.journal, 'rules-fixed', { rules: rules2 }, new Date().toISOString());
    const swapped = exportBundle(journal, [state.decision]);
    const res = await postJson('/api/grants/g-rules-swap/journal', { baseRevision: state.revision, bundle: swapped });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('rules-immutable');
    const g = (await (await getJson('/api/grants/g-rules-swap')).json()) as { revision: number; bundle: Bundle };
    expect(g.revision).toBe(state.revision);
    expect(g.bundle.head.hash).toBe(state.bundle.head.hash);
  });

  it('rejects stale, non-extension and tampered journal appends', async () => {
    const state = await setupActiveGrant('g-reject');
    const ext = (): Bundle =>
      exportBundle(
        appendEntry(
          state.bundle.journal,
          'request-opened',
          { decisionHash: state.decisionHash, uri: buildRequest(state.decision) },
          new Date().toISOString(),
        ),
        [state.decision],
      );

    // Stale baseRevision.
    const stale = await postJson('/api/grants/g-reject/journal', { baseRevision: 0, bundle: ext() });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: string }).error).toBe('stale');

    // Non-extension: the stored bundle itself (same journal length).
    const same = await postJson('/api/grants/g-reject/journal', { baseRevision: 1, bundle: state.bundle });
    expect(same.status).toBe(409);
    expect(((await same.json()) as { error: string }).error).toBe('not-extension');

    // Tampered history: the stored journal's last entry is edited (its sig no longer verifies),
    // then a valid-looking extension is built on top. The prefix no longer matches canonically.
    const storedJournal = state.bundle.journal;
    const tailEntry = storedJournal[storedJournal.length - 1]!;
    if (tailEntry.type !== 'approval') throw new Error('unexpected journal shape');
    const flip = (sig: string): string => (sig[0] === '0' ? `1${sig.slice(1)}` : `0${sig.slice(1)}`);
    const tamperedLast = {
      ...tailEntry,
      payload: { ...tailEntry.payload, sig: flip(tailEntry.payload.sig) },
    } as JournalEntry;
    const tamperedJournal = [...storedJournal.slice(0, -1), tamperedLast] as JournalEntry[];
    const tamperedBundle = exportBundle(
      appendEntry(
        tamperedJournal,
        'request-opened',
        { decisionHash: state.decisionHash, uri: buildRequest(state.decision) },
        new Date().toISOString(),
      ),
      [state.decision],
    );
    const tampered = await postJson('/api/grants/g-reject/journal', { baseRevision: 1, bundle: tamperedBundle });
    expect(tampered.status).toBe(409);
    expect(((await tampered.json()) as { error: string }).error).toBe('not-extension');

    // Broken chain: the appended entry's prevHash is wrong (integrity failure).
    const brokenJournal = appendEntry(
      state.bundle.journal,
      'request-opened',
      { decisionHash: state.decisionHash, uri: buildRequest(state.decision) },
      new Date().toISOString(),
    );
    const lastEntry = brokenJournal[brokenJournal.length - 1]!;
    brokenJournal[brokenJournal.length - 1] = { ...lastEntry, prevHash: '0'.repeat(64) };
    const brokenBundle = exportBundle(brokenJournal, [state.decision]);
    const broken = await postJson('/api/grants/g-reject/journal', { baseRevision: 1, bundle: brokenBundle });
    expect(broken.status).toBe(400);
    expect(((await broken.json()) as { error: string }).error).toBe('invalid-journal');
  });

  it('serves a bundle that `node cli/zgg.ts verify` accepts', async () => {
    const state = await setupActiveGrant('g-verify');
    const journal = appendEntry(
      state.bundle.journal,
      'request-opened',
      { decisionHash: state.decisionHash, uri: buildRequest(state.decision) },
      new Date().toISOString(),
    );
    const res = await postJson('/api/grants/g-verify/journal', {
      baseRevision: 1,
      bundle: exportBundle(journal, [state.decision]),
    });
    expect(res.status).toBe(200);

    const g = (await (await getJson('/api/grants/g-verify')).json()) as { bundle: Bundle };
    const bundlePath = join(tmpdir(), `zgg-verify-${Date.now()}.json`);
    writeFileSync(bundlePath, JSON.stringify(g.bundle));
    try {
      const out = execFileSync(process.execPath, [CLI_PATH, 'verify', bundlePath], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      expect(out).toContain('result: payment-request-checked');
      expect(out).toContain('verdict: approved');
    } finally {
      rmSync(bundlePath, { force: true });
    }
  });

  it('long-poll events wake when the journal is appended', async () => {
    const state = await setupActiveGrant('g-events');
    const started = Date.now();
    const pending = fetch(`${base}/api/grants/g-events/events?since=1`);
    // Give the server a moment to register the waiter before appending.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const journal = appendEntry(
      state.bundle.journal,
      'request-opened',
      { decisionHash: state.decisionHash, uri: buildRequest(state.decision) },
      new Date().toISOString(),
    );
    const res = await postJson('/api/grants/g-events/journal', {
      baseRevision: 1,
      bundle: exportBundle(journal, [state.decision]),
    });
    expect(res.status).toBe(200);

    const poll = await pending;
    expect(poll.status).toBe(200);
    expect(((await poll.json()) as { revision: number }).revision).toBe(2);
    expect(Date.now() - started).toBeLessThan(TIMEOUT_MS);

    // A poll from an older revision answers immediately.
    const immediate = await getJson('/api/grants/g-events/events?since=0');
    expect(immediate.status).toBe(200);
    expect(((await immediate.json()) as { revision: number }).revision).toBe(2);
  });

  it('enforces the 512 KB body limit and strict JSON parsing', async () => {
    const huge = await postJson('/api/grants', { grantId: 'g-big', pad: 'x'.repeat(600 * 1024) });
    expect(huge.status).toBe(413);
    expect(((await huge.json()) as { error: string }).error).toBe('too-large');

    const trailing = await fetch(`${base}/api/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: `${JSON.stringify(draftBody('g-trail'))} {"junk":1}`,
    });
    expect(trailing.status).toBe(400);
    expect(((await trailing.json()) as { error: string }).error).toBe('invalid-json');

    const duplicateKeys = await fetch(`${base}/api/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"grantId":"g-dup","grantId":"g-dup2","milestoneId":"m1","threshold":1,"members":[{"id":"a","name":"A"}],"recusals":[]}',
    });
    expect(duplicateKeys.status).toBe(400);
    expect(((await duplicateKeys.json()) as { error: string }).error).toBe('invalid-json');
  });

  it('rejects pubkey uploads after activation (409)', async () => {
    const state = await setupActiveGrant('g-post-activation');
    const pk = bytesToHexLower(ed25519.getPublicKey(ed25519.utils.randomSecretKey()));
    const invite = state.invites.find((i) => i.memberId === 'al')!;
    const res = await postJson(
      `/api/grants/g-post-activation/members/al/pubkey?invite=${invite.inviteToken}`,
      { pubkey: pk },
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('grant-active');
  });
});
