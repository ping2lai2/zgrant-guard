import {
  ID_RE,
  entryHash,
  isValidPublicKey,
  rulesHash,
  validateDecision,
  validateRules,
  verifyJournal,
} from './core.ts';
import type { Bundle, Rules } from './core.ts';
import type {
  CreateGrantRequest,
  CreateGrantResponse,
  GrantDraft,
  GrantStateResponse,
} from './server-api.ts';

interface StoredServerGrant {
  grantId: string;
  status: 'draft' | 'active';
  coordinatorToken: string;
  inviteTokens: Map<string, string>;
  draft: GrantDraft;
  bundle: Bundle | null;
  revision: number;
  waiters: Set<() => void>;
}

function randomToken(counter: number, prefix: string): string {
  const bytes = new Uint8Array(24);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = (counter * 31 + i * 17) & 0xff;
    }
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${prefix}_${b64}`;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function errorResponse(status: number, error: string, message: string): Response {
  return jsonResponse(status, { error, message });
}

function cloneState(record: StoredServerGrant): GrantStateResponse {
  return structuredClone({
    grantId: record.grantId,
    status: record.status,
    draft: record.draft,
    bundle: record.bundle,
    revision: record.revision,
  });
}

function notifyWaiters(record: StoredServerGrant): void {
  const list = [...record.waiters];
  record.waiters.clear();
  for (const wake of list) wake();
}

function rulesMatchDraft(rules: Rules, grantId: string, draft: GrantDraft): boolean {
  if (rules.grantId !== grantId) return false;
  if (rules.threshold !== draft.threshold) return false;
  if (rules.members.length !== draft.members.length) return false;
  for (let i = 0; i < draft.members.length; i++) {
    const dm = draft.members[i]!;
    const rm = rules.members[i]!;
    if (!dm.pubkey) return false;
    if (rm.id !== dm.id || rm.name !== dm.name || rm.pubkey !== dm.pubkey) return false;
  }
  if (rules.recusals.length !== draft.recusals.length) return false;
  for (let i = 0; i < draft.recusals.length; i++) {
    const dr = draft.recusals[i]!;
    const rr = rules.recusals[i]!;
    if (rr.milestoneId !== dr.milestoneId || rr.memberId !== dr.memberId) return false;
  }
  return true;
}

function validateBundleShapeAndHead(raw: unknown): { ok: true; bundle: Bundle } | { ok: false; message: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, message: 'bundle must be an object' };
  }
  const b = raw as Record<string, unknown>;
  if (b.v !== 1 || !Array.isArray(b.journal) || !Array.isArray(b.decisions)) {
    return { ok: false, message: 'invalid bundle structure' };
  }
  if (b.journal.length === 0) {
    return { ok: false, message: 'bundle journal is empty' };
  }
  if (typeof b.head !== 'object' || b.head === null) {
    return { ok: false, message: 'bundle head is missing' };
  }
  const bundle = b as unknown as Bundle;
  const last = bundle.journal[bundle.journal.length - 1]!;
  let lastHash: string;
  try {
    lastHash = entryHash(last);
  } catch (err) {
    return { ok: false, message: `cannot hash last entry: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (bundle.head.seq !== last.seq || bundle.head.hash !== lastHash) {
    return { ok: false, message: 'bundle head does not match journal tail' };
  }
  const check = verifyJournal(bundle.journal, bundle.decisions);
  if (!check.ok) {
    return { ok: false, message: check.errors.join('; ') || 'journal integrity check failed' };
  }
  return { ok: true, bundle };
}

export interface FakeGrantServer {
  fetch: typeof fetch;
  getGrantRecord(grantId: string): GrantStateResponse | null;
}

/**
 * Tiny in-memory implementation of docs/server-api.md (contract v1) for web tests.
 */
export function createFakeGrantServer(): FakeGrantServer {
  const grants = new Map<string, StoredServerGrant>();
  let tokenSeq = 1;

  async function handleRequest(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(rawUrl, 'http://fake.local');
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const pathname = url.pathname;

    async function readJson(): Promise<unknown> {
      const body = init?.body;
      if (typeof body === 'string') {
        return JSON.parse(body);
      }
      if (input instanceof Request) {
        return input.json();
      }
      return null;
    }

    // POST /api/grants
    if (method === 'POST' && pathname === '/api/grants') {
      let body: CreateGrantRequest;
      try {
        body = (await readJson()) as CreateGrantRequest;
      } catch {
        return errorResponse(400, 'invalid-json', 'Request body must be valid JSON.');
      }
      if (!body || !ID_RE.test(body.grantId) || !ID_RE.test(body.milestoneId)) {
        return errorResponse(400, 'invalid-draft', 'Invalid grantId or milestoneId.');
      }
      if (grants.has(body.grantId)) {
        return errorResponse(409, 'grant-exists', `Grant "${body.grantId}" already exists.`);
      }
      if (!Array.isArray(body.members) || body.members.length < 1) {
        return errorResponse(400, 'invalid-draft', 'At least one committee member is required.');
      }
      const seenIds = new Set<string>();
      for (const m of body.members) {
        if (!ID_RE.test(m.id) || seenIds.has(m.id) || typeof m.name !== 'string' || !m.name.trim()) {
          return errorResponse(400, 'invalid-draft', 'Invalid or duplicate member.');
        }
        seenIds.add(m.id);
      }
      if (!Number.isSafeInteger(body.threshold) || body.threshold < 1 || body.threshold > body.members.length) {
        return errorResponse(400, 'invalid-draft', 'Invalid threshold.');
      }

      const coordinatorToken = randomToken(tokenSeq++, 'coord');
      const inviteTokens = new Map<string, string>();
      const invites: CreateGrantResponse['invites'] = [];
      for (const m of body.members) {
        const inviteToken = randomToken(tokenSeq++, `inv_${m.id}`);
        inviteTokens.set(m.id, inviteToken);
        invites.push({ memberId: m.id, inviteToken });
      }

      const record: StoredServerGrant = {
        grantId: body.grantId,
        status: 'draft',
        coordinatorToken,
        inviteTokens,
        draft: {
          grantId: body.grantId,
          milestoneId: body.milestoneId,
          threshold: body.threshold,
          members: body.members.map((m) => ({
            id: m.id,
            name: m.name.trim(),
            pubkey: null,
          })),
          recusals: Array.isArray(body.recusals) ? body.recusals.map((r) => ({ ...r })) : [],
          decision: body.decision ? { ...body.decision } : undefined,
        },
        bundle: null,
        revision: 1,
        waiters: new Set(),
      };
      grants.set(body.grantId, record);

      return jsonResponse(201, {
        grantId: record.grantId,
        coordinatorToken,
        invites,
      } satisfies CreateGrantResponse);
    }

    // Match /api/grants/:grantId...
    const match = /^\/api\/grants\/([^/]+)(\/.*)?$/.exec(pathname);
    if (!match) {
      return errorResponse(404, 'not-found', `Unknown endpoint ${method} ${pathname}`);
    }
    const grantId = decodeURIComponent(match[1]!);
    const subPath = match[2] ?? '';
    const record = grants.get(grantId);
    if (!record) {
      return errorResponse(404, 'not-found', `Grant "${grantId}" not found.`);
    }

    // GET /api/grants/:grantId
    if (method === 'GET' && subPath === '') {
      return jsonResponse(200, cloneState(record));
    }

    // POST /api/grants/:grantId/members/:memberId/pubkey?invite=<token>
    const pubkeyMatch = /^\/members\/([^/]+)\/pubkey$/.exec(subPath);
    if (method === 'POST' && pubkeyMatch) {
      const memberId = decodeURIComponent(pubkeyMatch[1]!);
      const token = url.searchParams.get('invite');
      const expected = record.inviteTokens.get(memberId);
      if (!expected || token !== expected) {
        return errorResponse(403, 'forbidden', 'Invalid invite token.');
      }
      if (record.status !== 'draft') {
        return errorResponse(409, 'grant-active', 'Grant is already active.');
      }
      let body: { pubkey?: unknown };
      try {
        body = (await readJson()) as { pubkey?: unknown };
      } catch {
        return errorResponse(400, 'invalid-json', 'Invalid JSON body.');
      }
      if (!isValidPublicKey(body?.pubkey)) {
        return errorResponse(400, 'invalid-pubkey', 'Invalid strict ed25519 public key.');
      }
      const member = record.draft.members.find((m) => m.id === memberId);
      if (!member) {
        return errorResponse(404, 'not-found', 'Member not found.');
      }
      if (member.pubkey !== null) {
        if (member.pubkey === body.pubkey) {
          return jsonResponse(200, { ok: true, revision: record.revision });
        }
        return errorResponse(409, 'pubkey-already-set', 'A different public key is already registered for this member.');
      }
      member.pubkey = body.pubkey;
      record.revision += 1;
      notifyWaiters(record);
      return jsonResponse(200, { ok: true, revision: record.revision });
    }

    // POST /api/grants/:grantId/activate?coord=<token>
    if (method === 'POST' && subPath === '/activate') {
      const coord = url.searchParams.get('coord');
      if (!coord || coord !== record.coordinatorToken) {
        return errorResponse(403, 'forbidden', 'Invalid coordinator token.');
      }
      if (record.status !== 'draft') {
        return errorResponse(409, 'already-active', 'Grant is already active.');
      }
      let body: { bundle?: unknown };
      try {
        body = (await readJson()) as { bundle?: unknown };
      } catch {
        return errorResponse(400, 'invalid-json', 'Invalid JSON body.');
      }
      const checked = validateBundleShapeAndHead(body?.bundle);
      if (!checked.ok) {
        return errorResponse(400, 'invalid-bundle', checked.message);
      }
      const bundle = checked.bundle;
      const firstEntry = bundle.journal[0];
      if (!firstEntry || firstEntry.type !== 'rules-fixed') {
        return errorResponse(400, 'invalid-activation', 'Bundle must start with rules-fixed.');
      }
      const validatedRules = validateRules(firstEntry.payload.rules);
      if (!validatedRules.ok) {
        return errorResponse(400, 'invalid-rules', validatedRules.errors.join('; '));
      }
      if (!rulesMatchDraft(validatedRules.value, record.grantId, record.draft)) {
        return errorResponse(400, 'draft-mismatch', 'Activation rules do not match the draft.');
      }
      const rh = rulesHash(validatedRules.value);
      for (const dec of bundle.decisions) {
        const dc = validateDecision(dec, validatedRules.value);
        if (!dc.ok || dec.rulesHash !== rh) {
          return errorResponse(400, 'invalid-decision', 'Decision does not match grantId/rulesHash.');
        }
      }
      record.status = 'active';
      record.bundle = structuredClone(bundle);
      record.revision += 1;
      notifyWaiters(record);
      return jsonResponse(200, { revision: record.revision });
    }

    // POST /api/grants/:grantId/journal
    if (method === 'POST' && subPath === '/journal') {
      if (record.status !== 'active' || !record.bundle) {
        return errorResponse(409, 'not-active', 'Grant is not active yet.');
      }
      let body: { baseRevision?: unknown; bundle?: unknown };
      try {
        body = (await readJson()) as { baseRevision?: unknown; bundle?: unknown };
      } catch {
        return errorResponse(400, 'invalid-json', 'Invalid JSON body.');
      }
      if (body?.baseRevision !== record.revision) {
        return errorResponse(
          409,
          'stale',
          `Stale revision: expected ${record.revision}, got ${String(body?.baseRevision)}.`
        );
      }
      const checked = validateBundleShapeAndHead(body?.bundle);
      if (!checked.ok) {
        return errorResponse(400, 'invalid-bundle', checked.message);
      }
      const next = checked.bundle;
      const prev = record.bundle;

      // Strict extension check: previous journal entries must be an exact prefix, and
      // either journal length grew OR (for adding a decision copy) decisions grew while journal stayed prefix.
      if (next.journal.length < prev.journal.length) {
        return errorResponse(400, 'not-extension', 'Journal must strictly extend the stored journal.');
      }
      for (let i = 0; i < prev.journal.length; i++) {
        if (JSON.stringify(next.journal[i]) !== JSON.stringify(prev.journal[i])) {
          return errorResponse(400, 'not-extension', `Journal entry ${i} diverges from stored journal.`);
        }
      }
      const journalGrew = next.journal.length > prev.journal.length;
      const decisionsGrew =
        next.decisions.length > prev.decisions.length &&
        prev.decisions.every((d, i) => JSON.stringify(d) === JSON.stringify(next.decisions[i]));
      if (!journalGrew && !decisionsGrew) {
        return errorResponse(400, 'not-extension', 'Bundle must strictly extend the stored journal.');
      }

      record.bundle = structuredClone(next);
      record.revision += 1;
      notifyWaiters(record);
      return jsonResponse(200, { revision: record.revision });
    }

    // GET /api/grants/:grantId/events?since=<rev>
    if (method === 'GET' && subPath === '/events') {
      const sinceRaw = url.searchParams.get('since');
      const since = sinceRaw !== null ? Number(sinceRaw) : 0;
      if (record.revision > since) {
        return jsonResponse(200, { revision: record.revision });
      }
      const signal = init?.signal;
      return new Promise<Response>((resolve, reject) => {
        const onWake = () => {
          cleanup();
          resolve(jsonResponse(200, { revision: record.revision }));
        };
        const onAbort = () => {
          cleanup();
          reject(new DOMException('Aborted', 'AbortError'));
        };
        const cleanup = () => {
          record.waiters.delete(onWake);
          signal?.removeEventListener('abort', onAbort);
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        record.waiters.add(onWake);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }

    return errorResponse(404, 'not-found', `Unknown endpoint ${method} ${pathname}`);
  }

  return {
    fetch: handleRequest as typeof fetch,
    getGrantRecord(grantId) {
      const r = grants.get(grantId);
      return r ? cloneState(r) : null;
    },
  };
}
