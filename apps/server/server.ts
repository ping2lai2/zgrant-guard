// Grant server (docs/server-api.md, contract v1): a dumb, append-only relay.
// Plain node:http, no framework, no new deps. Started by `node apps/server/server.ts`
// (default http://127.0.0.1:8787, DATA_DIR=./data).
//
// Security notes:
// - Capability tokens (32 random bytes, base64url) are stored only as sha256 hashes,
//   compared with timingSafeEqual, and never logged.
// - One JSON file per grant under DATA_DIR, written atomically (temp file + rename)
//   under a per-grant in-process mutex.
// - CORS: no Access-Control-* headers are ever emitted, so browsers enforce same-origin;
//   the Vite dev proxy serves /api same-origin. No wildcard.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalJson,
  entryHash,
  ID_RE,
  isHex,
  isValidPublicKey,
  MAX_MEMBERS,
  parseStrictJson,
  rulesHash,
  sha256Hex,
  validateDecision,
  validateRules,
  verifyJournal,
  ZERO_HASH,
} from '@zgg/core';
import type { Bundle, Decision, JournalEntry, Rules } from '@zgg/core';

const BODY_LIMIT_BYTES = 512 * 1024;
const EVENTS_TIMEOUT_MS = 25_000;
const MAX_EVENT_WAITERS = 64;

interface DraftMember {
  id: string;
  name: string;
  pubkey: string | null;
}
interface Recusal {
  milestoneId: string;
  memberId: string;
}
interface DraftDecision {
  recipient: string;
  amountZat: string;
  memo: string;
}
interface StoredDraft {
  milestoneId: string;
  threshold: number;
  members: DraftMember[];
  recusals: Recusal[];
  decision: DraftDecision | null;
}
interface StoredGrant {
  v: 1;
  grantId: string;
  status: 'draft' | 'active';
  revision: number;
  coordinatorTokenHash: string;
  draft: StoredDraft;
  invites: { memberId: string; inviteTokenHash: string }[];
  bundle: Bundle | null;
}

interface JsonError {
  error: string;
  message: string;
}

function jsonError(error: string, message: string): JsonError {
  return { error, message };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'close',
  });
  res.end(JSON.stringify(body));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function hasExactKeys(obj: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(obj);
  return actual.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
}

/** Constant-time comparison of a presented capability token against its stored sha256 hex. */
function tokenMatches(presented: string | null, storedHash: string): boolean {
  if (typeof presented !== 'string' || presented.length === 0) return false;
  const digest = sha256Hex(presented);
  const a = Buffer.from(digest, 'utf8');
  const b = Buffer.from(storedHash, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Reads and strictly parses the JSON body; sends the error response and returns null on failure. */
async function readBody(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;
  try {
    for await (const chunk of req) {
      if (tooLarge) continue;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += buffer.length;
      if (size > BODY_LIMIT_BYTES) {
        tooLarge = true;
        continue;
      }
      chunks.push(buffer);
    }
  } catch {
    // Client aborted mid-body; nothing can be delivered.
    return null;
  }
  if (tooLarge) {
    sendJson(res, 413, jsonError('too-large', `request body exceeds ${BODY_LIMIT_BYTES} bytes`));
    return null;
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') {
    sendJson(res, 400, jsonError('invalid-json', 'request body must be a JSON object'));
    return null;
  }
  let value: unknown;
  try {
    value = parseStrictJson(text);
  } catch {
    sendJson(res, 400, jsonError('invalid-json', 'request body is not strict JSON'));
    return null;
  }
  if (!isPlainObject(value)) {
    sendJson(res, 400, jsonError('invalid-json', 'request body must be a JSON object'));
    return null;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Storage: one JSON file per grant, atomic replace, per-grant serialized access.
// ---------------------------------------------------------------------------
class GrantStore {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly waiters = new Map<string, Set<(revision: number) => void>>();
  readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    mkdirSync(dataDir, { recursive: true });
  }

  private filePath(grantId: string): string {
    return join(this.dataDir, `${grantId}.json`);
  }

  /** Serializes read-modify-write cycles per grant (per-grant in-process mutex). */
  withLock<T>(grantId: string, fn: () => Promise<T>): Promise<T> {
    const tail = this.queues.get(grantId) ?? Promise.resolve();
    const run = tail.then(fn, fn);
    this.queues.set(grantId, run.catch(() => undefined));
    return run;
  }

  async load(grantId: string): Promise<StoredGrant | null> {
    let text: string;
    try {
      text = await readFile(this.filePath(grantId), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    return parseStrictJson(text) as StoredGrant;
  }

  /** Atomic write: temp file + rename in the same directory. */
  async save(grant: StoredGrant): Promise<void> {
    const tmp = join(this.dataDir, `.${grant.grantId}.tmp-${randomBytes(6).toString('hex')}`);
    await writeFile(tmp, `${canonicalJson(grant)}\n`, { flag: 'wx' });
    await rename(tmp, this.filePath(grant.grantId));
  }

  /** Wakes all pending long-poll waiters for the grant (called inside the grant lock). */
  wake(grantId: string, revision: number): void {
    const pending = this.waiters.get(grantId);
    if (!pending) return;
    this.waiters.delete(grantId);
    for (const finish of pending) finish(revision);
  }

  registerWaiter(grantId: string, finish: (revision: number) => void): void {
    let pending = this.waiters.get(grantId);
    if (!pending) {
      pending = new Set();
      this.waiters.set(grantId, pending);
    }
    pending.add(finish);
  }

  removeWaiter(grantId: string, finish: (revision: number) => void): void {
    const pending = this.waiters.get(grantId);
    if (!pending) return;
    pending.delete(finish);
    if (pending.size === 0) this.waiters.delete(grantId);
  }

  waiterCount(grantId: string): number {
    return this.waiters.get(grantId)?.size ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function createGrant(store: GrantStore, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req, res);
  if (!body) return;
  const allowedKeys = ['grantId', 'milestoneId', 'threshold', 'members', 'recusals', 'decision'];
  const requiredKeys = ['grantId', 'milestoneId', 'threshold', 'members', 'recusals'];
  if (
    !requiredKeys.every((k) => Object.prototype.hasOwnProperty.call(body, k)) ||
    !Object.keys(body).every((k) => allowedKeys.includes(k))
  ) {
    sendJson(res, 400, jsonError('invalid-request', 'body must have grantId, milestoneId, threshold, members, recusals and optional decision'));
    return;
  }
  const { grantId, milestoneId } = body;
  if (typeof grantId !== 'string' || !ID_RE.test(grantId)) {
    sendJson(res, 400, jsonError('invalid-request', 'grantId must match [a-z0-9-]{1,32}'));
    return;
  }
  if (typeof milestoneId !== 'string' || !ID_RE.test(milestoneId)) {
    sendJson(res, 400, jsonError('invalid-request', 'milestoneId must match [a-z0-9-]{1,32}'));
    return;
  }
  if (!Array.isArray(body.members) || body.members.length < 1 || body.members.length > MAX_MEMBERS) {
    sendJson(res, 400, jsonError('invalid-request', `members must be an array of 1..${MAX_MEMBERS}`));
    return;
  }
  const members: { id: string; name: string }[] = [];
  for (const raw of body.members) {
    if (!isPlainObject(raw) || !hasExactKeys(raw, ['id', 'name'])) {
      sendJson(res, 400, jsonError('invalid-request', 'each member must be exactly {id, name}'));
      return;
    }
    const { id, name } = raw;
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      sendJson(res, 400, jsonError('invalid-request', 'member id must match [a-z0-9-]{1,32}'));
      return;
    }
    if (typeof name !== 'string' || name.trim() === '' || name.length > 64 || !name.isWellFormed()) {
      sendJson(res, 400, jsonError('invalid-request', 'member name must be a non-empty well-formed string of at most 64 characters'));
      return;
    }
    if (members.some((m) => m.id === id)) {
      sendJson(res, 400, jsonError('invalid-request', `duplicate memberId ${id}`));
      return;
    }
    members.push({ id, name });
  }
  if (
    typeof body.threshold !== 'number' || !Number.isSafeInteger(body.threshold) ||
    body.threshold < 1 || body.threshold > members.length
  ) {
    sendJson(res, 400, jsonError('invalid-request', 'threshold must be an integer in 1..members.length'));
    return;
  }
  if (!Array.isArray(body.recusals)) {
    sendJson(res, 400, jsonError('invalid-request', 'recusals must be an array'));
    return;
  }
  const recusals: Recusal[] = [];
  for (const raw of body.recusals) {
    if (!isPlainObject(raw) || !hasExactKeys(raw, ['milestoneId', 'memberId'])) {
      sendJson(res, 400, jsonError('invalid-request', 'each recusal must be exactly {milestoneId, memberId}'));
      return;
    }
    const { milestoneId: rm, memberId: rid } = raw;
    if (typeof rm !== 'string' || !ID_RE.test(rm)) {
      sendJson(res, 400, jsonError('invalid-request', 'recusal milestoneId must match [a-z0-9-]{1,32}'));
      return;
    }
    if (typeof rid !== 'string' || !members.some((m) => m.id === rid)) {
      sendJson(res, 400, jsonError('invalid-request', 'recusal memberId must be a draft member'));
      return;
    }
    if (recusals.some((r) => r.milestoneId === rm && r.memberId === rid)) {
      sendJson(res, 400, jsonError('invalid-request', 'duplicate recusal'));
      return;
    }
    recusals.push({ milestoneId: rm, memberId: rid });
  }
  let decision: DraftDecision | null = null;
  if (body.decision !== undefined) {
    if (!isPlainObject(body.decision) || !hasExactKeys(body.decision, ['recipient', 'amountZat', 'memo'])) {
      sendJson(res, 400, jsonError('invalid-request', 'decision must be exactly {recipient, amountZat, memo}'));
      return;
    }
    const { recipient, amountZat, memo } = body.decision;
    if (typeof recipient !== 'string' || typeof amountZat !== 'string' || typeof memo !== 'string') {
      sendJson(res, 400, jsonError('invalid-request', 'decision fields must be strings'));
      return;
    }
    // Reuse core decision validation with a placeholder rulesHash.
    const checked = validateDecision({
      v: 1,
      grantId,
      milestoneId,
      rulesHash: ZERO_HASH,
      network: 'test',
      recipient,
      amountZat,
      memo,
    });
    if (!checked.ok) {
      sendJson(res, 400, jsonError('invalid-decision', checked.errors.join('; ')));
      return;
    }
    decision = { recipient, amountZat, memo };
  }
  const threshold = body.threshold;

  await store.withLock(grantId, async () => {
    if ((await store.load(grantId)) !== null) {
      sendJson(res, 409, jsonError('grant-exists', `grant ${grantId} already exists`));
      return;
    }
    const coordinatorToken = randomBytes(32).toString('base64url');
    const invites = members.map((m) => ({
      memberId: m.id,
      inviteToken: randomBytes(32).toString('base64url'),
    }));
    const grant: StoredGrant = {
      v: 1,
      grantId,
      status: 'draft',
      revision: 0,
      coordinatorTokenHash: sha256Hex(coordinatorToken),
      draft: {
        milestoneId,
        threshold,
        members: members.map((m) => ({ id: m.id, name: m.name, pubkey: null })),
        recusals,
        decision,
      },
      invites: invites.map((i) => ({ memberId: i.memberId, inviteTokenHash: sha256Hex(i.inviteToken) })),
      bundle: null,
    };
    await store.save(grant);
    sendJson(res, 201, { grantId, coordinatorToken, invites });
  });
}

async function getGrant(store: GrantStore, res: ServerResponse, grantId: string): Promise<void> {
  const grant = await store.load(grantId);
  if (!grant) {
    sendJson(res, 404, jsonError('not-found', 'grant not found'));
    return;
  }
  sendJson(res, 200, {
    grantId: grant.grantId,
    status: grant.status,
    revision: grant.revision,
    draft: grant.draft,
    bundle: grant.bundle,
  });
}

async function setPubkey(
  store: GrantStore,
  req: IncomingMessage,
  res: ServerResponse,
  grantId: string,
  memberId: string,
  invite: string | null,
): Promise<void> {
  const body = await readBody(req, res);
  if (!body) return;
  if (!hasExactKeys(body, ['pubkey'])) {
    sendJson(res, 400, jsonError('invalid-request', 'body must be exactly {pubkey}'));
    return;
  }
  const { pubkey } = body;
  if (typeof pubkey !== 'string' || !isValidPublicKey(pubkey)) {
    sendJson(res, 400, jsonError('invalid-pubkey', 'pubkey must be a 64-hex strict ed25519 public key'));
    return;
  }
  await store.withLock(grantId, async () => {
    const grant = await store.load(grantId);
    if (!grant) {
      sendJson(res, 404, jsonError('not-found', 'grant not found'));
      return;
    }
    const inviteInfo = grant.invites.find((i) => i.memberId === memberId);
    if (!inviteInfo || !tokenMatches(invite, inviteInfo.inviteTokenHash)) {
      sendJson(res, 403, jsonError('bad-token', 'invalid invite token'));
      return;
    }
    const member = grant.draft.members.find((m) => m.id === memberId);
    if (!member) {
      sendJson(res, 404, jsonError('not-found', 'member not found'));
      return;
    }
    if (grant.status === 'active') {
      sendJson(res, 409, jsonError('grant-active', 'grant is already active'));
      return;
    }
    if (member.pubkey !== null) {
      if (member.pubkey === pubkey) {
        sendJson(res, 200, { memberId, pubkey });
        return;
      }
      sendJson(res, 409, jsonError('already-set', 'this member already has a public key'));
      return;
    }
    if (grant.draft.members.some((m) => m.pubkey === pubkey)) {
      sendJson(res, 409, jsonError('pubkey-taken', 'this public key is already used by another member'));
      return;
    }
    member.pubkey = pubkey;
    await store.save(grant);
    sendJson(res, 200, { memberId, pubkey });
  });
}

/** Shape-checks the top level of an activation/append bundle; returns null when rejected. */
function bundleShapeError(bundleValue: unknown): string | null {
  if (!isPlainObject(bundleValue) || !hasExactKeys(bundleValue, ['v', 'decisions', 'journal', 'head'])) {
    return 'bundle must have exactly v, decisions, journal and head';
  }
  if (bundleValue.v !== 1) return 'bundle v must be 1';
  if (!Array.isArray(bundleValue.decisions)) return 'bundle decisions must be an array';
  if (!Array.isArray(bundleValue.journal) || bundleValue.journal.length === 0) {
    return 'bundle journal must be a non-empty array';
  }
  if (!isPlainObject(bundleValue.head) || !hasExactKeys(bundleValue.head, ['seq', 'hash'])) {
    return 'bundle head must have exactly seq and hash';
  }
  if (typeof bundleValue.head.seq !== 'number' || !Number.isSafeInteger(bundleValue.head.seq)) {
    return 'bundle head.seq must be a safe integer';
  }
  if (!isHex(bundleValue.head.hash, 32)) return 'bundle head.hash must be 64 lowercase hex';
  return null;
}

function headMatchesBundle(bundle: Bundle): boolean {
  const journal = bundle.journal;
  const last = journal[journal.length - 1]!;
  let hash: string;
  try {
    hash = entryHash(last);
  } catch {
    return false;
  }
  return bundle.head.seq === last.seq && bundle.head.hash === hash;
}

async function activate(
  store: GrantStore,
  req: IncomingMessage,
  res: ServerResponse,
  grantId: string,
  coord: string | null,
): Promise<void> {
  const body = await readBody(req, res);
  if (!body) return;
  if (!hasExactKeys(body, ['bundle'])) {
    sendJson(res, 400, jsonError('invalid-request', 'body must be exactly {bundle}'));
    return;
  }
  const bundleValue = body.bundle;
  const shapeError = bundleShapeError(bundleValue);
  if (shapeError) {
    sendJson(res, 400, jsonError('invalid-bundle', shapeError));
    return;
  }
  const bundle = bundleValue as unknown as Bundle;

  await store.withLock(grantId, async () => {
    const grant = await store.load(grantId);
    if (!grant) {
      sendJson(res, 404, jsonError('not-found', 'grant not found'));
      return;
    }
    if (!tokenMatches(coord, grant.coordinatorTokenHash)) {
      sendJson(res, 403, jsonError('bad-token', 'invalid coordinator token'));
      return;
    }
    if (grant.status === 'active') {
      sendJson(res, 409, jsonError('already-active', 'grant is already active'));
      return;
    }
    if (grant.draft.members.some((m) => m.pubkey === null)) {
      sendJson(res, 409, jsonError('pubkeys-missing', 'every member needs a public key before activation'));
      return;
    }
    // The rules fixed by the journal must equal the draft exactly.
    const expected: Rules = {
      version: 1,
      grantId,
      members: grant.draft.members.map((m) => ({ id: m.id, name: m.name, pubkey: m.pubkey! })),
      threshold: grant.draft.threshold,
      recusals: grant.draft.recusals.map((r) => ({ ...r })),
    };
    const expectedCanon = canonicalJson(expected);
    const journal = bundle.journal;
    for (const entry of journal) {
      if (!isPlainObject(entry) || entry.type !== 'rules-fixed') continue;
      let actualCanon: string;
      try {
        actualCanon = canonicalJson(entry.payload.rules);
      } catch {
        // Malformed rules are rejected structurally by verifyJournal below.
        continue;
      }
      if (actualCanon !== expectedCanon) {
        sendJson(res, 400, jsonError('rules-mismatch', 'rules in rules-fixed must match the draft exactly (members, pubkeys, threshold, recusals)'));
        return;
      }
    }
    const first = journal[0] as unknown;
    if (!isPlainObject(first) || first.type !== 'rules-fixed' || !isPlainObject(first.payload)) {
      sendJson(res, 400, jsonError('invalid-bundle', 'first journal entry must be rules-fixed'));
      return;
    }
    const rulesChecked = validateRules(first.payload.rules);
    if (!rulesChecked.ok) {
      sendJson(res, 400, jsonError('invalid-rules', rulesChecked.errors.join('; ')));
      return;
    }
    const rules = rulesChecked.value;
    if (rules.grantId !== grantId) {
      sendJson(res, 400, jsonError('rules-mismatch', 'rules.grantId does not match the grant'));
      return;
    }
    const rh = rulesHash(rules);
    const decisions = bundle.decisions as unknown[];
    for (const raw of decisions) {
      const checked = validateDecision(raw, rules);
      if (!checked.ok) {
        sendJson(res, 400, jsonError('invalid-decision', checked.errors.join('; ')));
        return;
      }
      if (checked.value.rulesHash !== rh) {
        sendJson(res, 400, jsonError('decision-mismatch', 'decision rulesHash does not match the fixed rules'));
        return;
      }
    }
    const verified = verifyJournal(journal as JournalEntry[], decisions as Decision[]);
    if (!verified.ok) {
      sendJson(res, 400, jsonError('invalid-journal', verified.errors[0] ?? 'journal is structurally invalid'));
      return;
    }
    if (!headMatchesBundle(bundle)) {
      sendJson(res, 400, jsonError('head-mismatch', 'bundle head does not match the last journal entry'));
      return;
    }
    grant.status = 'active';
    grant.revision = 1;
    grant.bundle = bundle;
    await store.save(grant);
    store.wake(grantId, grant.revision);
    sendJson(res, 200, { revision: grant.revision });
  });
}

async function appendJournal(
  store: GrantStore,
  req: IncomingMessage,
  res: ServerResponse,
  grantId: string,
): Promise<void> {
  const body = await readBody(req, res);
  if (!body) return;
  if (!hasExactKeys(body, ['baseRevision', 'bundle'])) {
    sendJson(res, 400, jsonError('invalid-request', 'body must be exactly {baseRevision, bundle}'));
    return;
  }
  if (typeof body.baseRevision !== 'number' || !Number.isSafeInteger(body.baseRevision) || body.baseRevision < 0) {
    sendJson(res, 400, jsonError('invalid-request', 'baseRevision must be a non-negative safe integer'));
    return;
  }
  const baseRevision = body.baseRevision;
  const shapeError = bundleShapeError(body.bundle);
  if (shapeError) {
    sendJson(res, 400, jsonError('invalid-bundle', shapeError));
    return;
  }
  const bundle = body.bundle as unknown as Bundle;

  await store.withLock(grantId, async () => {
    const grant = await store.load(grantId);
    if (!grant) {
      sendJson(res, 404, jsonError('not-found', 'grant not found'));
      return;
    }
    if (grant.status !== 'active' || grant.bundle === null) {
      sendJson(res, 409, jsonError('not-active', 'grant is not active'));
      return;
    }
    if (baseRevision !== grant.revision) {
      sendJson(res, 409, jsonError('stale', `baseRevision ${baseRevision} does not match the current revision`));
      return;
    }
    const stored = grant.bundle;
    const newJournal = bundle.journal;
    // Strict extension: every stored entry must be an identical canonical-form prefix.
    if (newJournal.length <= stored.journal.length) {
      sendJson(res, 409, jsonError('not-extension', 'journal must strictly extend the stored journal'));
      return;
    }
    try {
      for (let i = 0; i < stored.journal.length; i++) {
        if (canonicalJson(newJournal[i]) !== canonicalJson(stored.journal[i])) {
          sendJson(res, 409, jsonError('not-extension', 'journal must extend the stored journal without changing its entries'));
          return;
        }
      }
      // Previously published decisions must be kept unchanged (new ones may be added).
      for (const oldDecision of stored.decisions) {
        const oldCanon = canonicalJson(oldDecision);
        if (!bundle.decisions.some((d) => canonicalJson(d) === oldCanon)) {
          sendJson(res, 409, jsonError('decisions-changed', 'bundle must keep all previously published decisions unchanged'));
          return;
        }
      }
    } catch {
      sendJson(res, 409, jsonError('not-extension', 'journal must extend the stored journal without changing its entries'));
      return;
    }
    // Rules are fixed once, at activation, from the coordinator-approved draft.
    // A later rules-fixed would replace the committee, so appends may never add one.
    if (newJournal.slice(stored.journal.length).some((e) => (e as { type?: unknown })?.type === 'rules-fixed')) {
      sendJson(res, 409, jsonError('rules-immutable', 'rules are fixed at activation; appends may not add rules-fixed entries'));
      return;
    }
    const verified = verifyJournal(newJournal as JournalEntry[], bundle.decisions as Decision[]);
    if (!verified.ok) {
      sendJson(res, 400, jsonError('invalid-journal', verified.errors[0] ?? 'journal is structurally invalid'));
      return;
    }
    if (!headMatchesBundle(bundle)) {
      sendJson(res, 400, jsonError('head-mismatch', 'bundle head does not match the last journal entry'));
      return;
    }
    grant.bundle = bundle;
    grant.revision = baseRevision + 1;
    await store.save(grant);
    store.wake(grantId, grant.revision);
    sendJson(res, 200, { revision: grant.revision });
  });
}

async function events(
  store: GrantStore,
  req: IncomingMessage,
  res: ServerResponse,
  grantId: string,
  url: URL,
): Promise<void> {
  const sinceRaw = url.searchParams.get('since');
  if (sinceRaw === null || !/^\d{1,9}$/.test(sinceRaw)) {
    sendJson(res, 400, jsonError('invalid-request', 'since must be a non-negative integer'));
    return;
  }
  const since = Number(sinceRaw);
  if (!Number.isSafeInteger(since)) {
    sendJson(res, 400, jsonError('invalid-request', 'since must be a non-negative integer'));
    return;
  }
  await store.withLock(grantId, async () => {
    const grant = await store.load(grantId);
    if (!grant) {
      sendJson(res, 404, jsonError('not-found', 'grant not found'));
      return;
    }
    if (grant.revision > since) {
      sendJson(res, 200, { revision: grant.revision });
      return;
    }
    if (store.waiterCount(grantId) >= MAX_EVENT_WAITERS) {
      sendJson(res, 503, jsonError('busy', 'too many pending event streams for this grant'));
      return;
    }
    // Register under the grant lock so a concurrent mutation either wakes us
    // or happens after we observed the current revision.
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (revision: number): void => {
      if (settled) return;
      settled = true;
      store.removeWaiter(grantId, finish);
      if (timer !== undefined) clearTimeout(timer);
      sendJson(res, 200, { revision });
    };
    timer = setTimeout(() => finish(grant.revision), EVENTS_TIMEOUT_MS);
    req.on('close', () => {
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      store.removeWaiter(grantId, finish);
    });
    store.registerWaiter(grantId, finish);
  });
}

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.writeHead(405, {
    allow,
    'content-type': 'application/json; charset=utf-8',
    connection: 'close',
  });
  res.end(JSON.stringify(jsonError('method-not-allowed', `method not allowed; use ${allow}`)));
}

async function handleRequest(
  store: GrantStore,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      sendJson(res, 400, jsonError('invalid-request', 'invalid request URL'));
      return;
    }
    let segments: string[];
    try {
      segments = url.pathname.split('/').filter((s) => s.length > 0).map((s) => decodeURIComponent(s));
    } catch {
      sendJson(res, 400, jsonError('invalid-request', 'invalid URL encoding'));
      return;
    }
    const is = (i: number, expected: string): boolean => segments[i] === expected;
    if (segments.length === 2 && is(0, 'api') && is(1, 'grants')) {
      if (req.method === 'POST') return createGrant(store, req, res);
      return methodNotAllowed(res, 'POST');
    }
    if (segments.length === 3 && is(0, 'api') && is(1, 'grants')) {
      const grantId = segments[2]!;
      if (!ID_RE.test(grantId)) {
        sendJson(res, 400, jsonError('invalid-request', 'invalid grantId'));
        return;
      }
      if (req.method === 'GET') return getGrant(store, res, grantId);
      return methodNotAllowed(res, 'GET');
    }
    if (segments.length === 4 && is(0, 'api') && is(1, 'grants')) {
      const grantId = segments[2]!;
      if (!ID_RE.test(grantId)) {
        sendJson(res, 400, jsonError('invalid-request', 'invalid grantId'));
        return;
      }
      if (is(3, 'activate') && req.method === 'POST') {
        return activate(store, req, res, grantId, url.searchParams.get('coord'));
      }
      if (is(3, 'journal') && req.method === 'POST') {
        return appendJournal(store, req, res, grantId);
      }
      if (is(3, 'events') && req.method === 'GET') {
        return events(store, req, res, grantId, url);
      }
      if (is(3, 'activate') || is(3, 'journal')) return methodNotAllowed(res, 'POST');
      if (is(3, 'events')) return methodNotAllowed(res, 'GET');
    }
    if (segments.length === 6 && is(0, 'api') && is(1, 'grants') && is(3, 'members') && is(5, 'pubkey')) {
      const grantId = segments[2]!;
      const memberId = segments[4]!;
      if (!ID_RE.test(grantId)) {
        sendJson(res, 400, jsonError('invalid-request', 'invalid grantId'));
        return;
      }
      if (!ID_RE.test(memberId)) {
        sendJson(res, 400, jsonError('invalid-request', 'invalid memberId'));
        return;
      }
      if (req.method === 'POST') {
        return setPubkey(store, req, res, grantId, memberId, url.searchParams.get('invite'));
      }
      return methodNotAllowed(res, 'POST');
    }
    sendJson(res, 404, jsonError('not-found', 'unknown endpoint'));
  } catch {
    // Never log request details: URLs carry capability tokens.
    console.error('server: internal error');
    sendJson(res, 500, jsonError('internal', 'internal server error'));
  }
}

/** Creates (and returns) the grant server. Call listen() yourself; no port is bound here. */
export function createGrantServer(options: { dataDir: string }): Server {
  const store = new GrantStore(options.dataDir);
  return createServer((req, res) => {
    void handleRequest(store, req, res);
  });
}

const isMain =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (isMain) {
  const port = Number(process.env.PORT ?? 8787);
  const host = '127.0.0.1';
  const dataDir = process.env.DATA_DIR ?? join(process.cwd(), 'data');
  const server = createGrantServer({ dataDir });
  server.on('error', (error) => {
    console.error(`server: failed to listen: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.log(`grant server listening on http://${host}:${port}`);
  });
}
