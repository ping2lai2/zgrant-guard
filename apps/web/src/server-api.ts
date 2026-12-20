import {
  ID_RE,
  MAX_MEMO_BYTES,
  appendEntry,
  decisionHash,
  exportBundle,
  isOrchardTestnetUA,
  isValidPublicKey,
  rulesHash,
  validateDecision,
  validateRules,
  verifyJournal,
} from './core.ts';
import type { Bundle, Decision, Hex, Rules } from './core.ts';
import {
  MAX_GRANT_MEMBERS,
  MIN_GRANT_MEMBERS,
  estimatePaymentMemoBytes,
  tazToZat,
} from './grant-flow.ts';

export interface DraftMemberInput {
  id: string;
  name: string;
}

export interface DraftMemberState {
  id: string;
  name: string;
  pubkey: Hex | null;
}

export interface DraftRecusal {
  milestoneId: string;
  memberId: string;
}

export interface DraftDecision {
  recipient: string;
  amountZat: string;
  memo: string;
}

export interface GrantDraft {
  grantId?: string;
  milestoneId: string;
  threshold: number;
  members: DraftMemberState[];
  recusals: DraftRecusal[];
  decision?: DraftDecision | null;
}

export interface CreateGrantRequest {
  grantId: string;
  milestoneId: string;
  threshold: number;
  members: DraftMemberInput[];
  recusals: DraftRecusal[];
  decision?: DraftDecision;
}

export interface InviteRecord {
  memberId: string;
  inviteToken: string;
}

export interface CreateGrantResponse {
  grantId: string;
  coordinatorToken: string;
  invites: InviteRecord[];
}

export interface GrantStateResponse {
  grantId: string;
  status: 'draft' | 'active';
  draft: GrantDraft;
  bundle: Bundle | null;
  revision: number;
}

export class GrantApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'GrantApiError';
    this.status = status;
    this.code = code;
  }
}

export interface GrantApiClient {
  createGrant(req: CreateGrantRequest): Promise<CreateGrantResponse>;
  getGrant(grantId: string, signal?: AbortSignal): Promise<GrantStateResponse>;
  submitMemberPubkey(
    grantId: string,
    memberId: string,
    inviteToken: string,
    pubkey: Hex
  ): Promise<void>;
  activateGrant(
    grantId: string,
    coordToken: string,
    bundle: Bundle
  ): Promise<{ revision: number }>;
  postJournal(
    grantId: string,
    baseRevision: number,
    bundle: Bundle
  ): Promise<{ revision: number }>;
  pollEvents(
    grantId: string,
    since: number,
    signal?: AbortSignal
  ): Promise<{ revision: number }>;
}

export interface CreateGrantApiClientOptions {
  fetchImpl?: typeof fetch;
  basePath?: string;
}

async function parseResponseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { error: 'invalid-json', message: text };
  }
}

async function expectJson<T>(res: Response): Promise<T> {
  const body = await parseResponseBody(res);
  if (!res.ok) {
    const obj =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const code = typeof obj.error === 'string' ? obj.error : `http-${res.status}`;
    const message =
      typeof obj.message === 'string' && obj.message.trim().length > 0
        ? obj.message
        : `Request failed with HTTP ${res.status}`;
    throw new GrantApiError(res.status, code, message);
  }
  return body as T;
}

export function createGrantApiClient(
  options: CreateGrantApiClientOptions = {}
): GrantApiClient {
  const doFetch: typeof fetch = (input, init) => {
    const fn = options.fetchImpl ?? globalThis.fetch;
    if (typeof fn !== 'function') {
      throw new GrantApiError(0, 'no-fetch', 'fetch is unavailable in this environment');
    }
    return fn(input, init);
  };
  const base = (options.basePath ?? '/api').replace(/\/+$/, '');

  return {
    async createGrant(req) {
      const res = await doFetch(`${base}/grants`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(req),
      });
      return expectJson<CreateGrantResponse>(res);
    },

    async getGrant(grantId, signal) {
      const res = await doFetch(`${base}/grants/${encodeURIComponent(grantId)}`, {
        method: 'GET',
        signal,
      });
      return expectJson<GrantStateResponse>(res);
    },

    async submitMemberPubkey(grantId, memberId, inviteToken, pubkey) {
      const url = `${base}/grants/${encodeURIComponent(grantId)}/members/${encodeURIComponent(memberId)}/pubkey?invite=${encodeURIComponent(inviteToken)}`;
      const res = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pubkey }),
      });
      await expectJson<unknown>(res);
    },

    async activateGrant(grantId, coordToken, bundle) {
      const url = `${base}/grants/${encodeURIComponent(grantId)}/activate?coord=${encodeURIComponent(coordToken)}`;
      const res = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bundle }),
      });
      return expectJson<{ revision: number }>(res);
    },

    async postJournal(grantId, baseRevision, bundle) {
      const url = `${base}/grants/${encodeURIComponent(grantId)}/journal`;
      const res = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ baseRevision, bundle }),
      });
      return expectJson<{ revision: number }>(res);
    },

    async pollEvents(grantId, since, signal) {
      const url = `${base}/grants/${encodeURIComponent(grantId)}/events?since=${encodeURIComponent(String(since))}`;
      const res = await doFetch(url, {
        method: 'GET',
        signal,
      });
      return expectJson<{ revision: number }>(res);
    },
  };
}

export interface CreateDraftFormInput {
  grantId: string;
  milestoneId: string;
  threshold: number;
  members: DraftMemberInput[];
  recusals: DraftRecusal[];
  recipient: string;
  amountTaz: string;
  memo: string;
}

export type ValidateCreateDraftResult =
  | { ok: true; payload: CreateGrantRequest }
  | { ok: false; errors: string[] };

/**
 * Validate the Create a grant (server draft) wizard form before POST /api/grants.
 * Members have ONLY id + display name (NO keys).
 */
export function validateCreateDraftForm(
  input: CreateDraftFormInput
): ValidateCreateDraftResult {
  const errors: string[] = [];
  const grantId = input.grantId.trim();
  const milestoneId = input.milestoneId.trim();

  if (!ID_RE.test(grantId)) {
    errors.push('rules: invalid grantId');
  }
  if (!ID_RE.test(milestoneId)) {
    errors.push('Milestone ID must match [a-z0-9-]{1,32} (e.g. m1).');
  }

  const rawMembers = Array.isArray(input.members) ? input.members : [];
  if (rawMembers.length < MIN_GRANT_MEMBERS || rawMembers.length > MAX_GRANT_MEMBERS) {
    errors.push(
      `Committee must have between ${MIN_GRANT_MEMBERS} and ${MAX_GRANT_MEMBERS} members.`
    );
  }

  const ids = new Set<string>();
  const normalizedMembers: DraftMemberInput[] = [];
  rawMembers.forEach((m, i) => {
    const id = m.id.trim();
    const name = m.name.trim();
    if (!ID_RE.test(id)) {
      errors.push(`rules.members[${i}]: invalid id`);
    } else if (ids.has(id)) {
      errors.push(`rules.members[${i}]: duplicate id`);
    } else {
      ids.add(id);
    }
    if (name.length === 0 || name.length > 64 || !name.isWellFormed()) {
      errors.push(`rules.members[${i}]: invalid name`);
    }
    normalizedMembers.push({ id, name });
  });

  if (
    !Number.isSafeInteger(input.threshold) ||
    input.threshold < 1 ||
    input.threshold > rawMembers.length
  ) {
    errors.push('rules: threshold must be an integer in 1..members.length');
  }

  const seenRecusals = new Set<string>();
  const normalizedRecusals: DraftRecusal[] = [];
  (Array.isArray(input.recusals) ? input.recusals : []).forEach((r, i) => {
    const rMilestone = r.milestoneId.trim();
    const rMember = r.memberId.trim();
    if (!ID_RE.test(rMilestone)) {
      errors.push(`rules.recusals[${i}]: invalid milestoneId`);
    }
    if (!ids.has(rMember)) {
      errors.push(`rules.recusals[${i}]: unknown memberId`);
    }
    const key = `${rMilestone}/${rMember}`;
    if (seenRecusals.has(key)) {
      errors.push(`rules.recusals[${i}]: duplicate recusal`);
    } else {
      seenRecusals.add(key);
    }
    normalizedRecusals.push({ milestoneId: rMilestone, memberId: rMember });
  });

  const recipient = input.recipient.trim();
  if (!isOrchardTestnetUA(recipient)) {
    errors.push(
      'decision: recipient must be a testnet unified address with an Orchard receiver'
    );
  }

  const converted = tazToZat(input.amountTaz);
  if (!converted.ok) {
    errors.push(converted.error);
  }

  const memo = input.memo;
  if (typeof memo !== 'string' || !memo.isWellFormed()) {
    errors.push('decision: memo must be a well-formed string');
  } else if (ID_RE.test(grantId) && ID_RE.test(milestoneId)) {
    const memoBytes = estimatePaymentMemoBytes(grantId, milestoneId, memo);
    if (memoBytes > MAX_MEMO_BYTES) {
      errors.push(`decision: payment memo exceeds ${MAX_MEMO_BYTES} UTF-8 bytes`);
    }
  }

  if (errors.length > 0 || !converted.ok) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    payload: {
      grantId,
      milestoneId,
      threshold: input.threshold,
      members: normalizedMembers,
      recusals: normalizedRecusals,
      decision: {
        recipient,
        amountZat: converted.amountZat,
        memo,
      },
    },
  };
}

export type BuildActivationBundleResult =
  | { ok: true; bundle: Bundle; rules: Rules; rulesHash: Hex; decisionHash?: Hex }
  | { ok: false; errors: string[] };

/**
 * Build the initial activation bundle from a complete draft (every member has a valid pubkey):
 * - validates Rules via core `validateRules`
 * - creates journal with single `rules-fixed` entry via `appendEntry`
 * - creates first Decision (if draft.decision is present) bound to `rulesHash(rules)`
 * - verifies journal via core `verifyJournal` and exports canonical Bundle
 */
export function buildActivationBundle(
  grantId: string,
  draft: GrantDraft,
  at: string = new Date().toISOString()
): BuildActivationBundleResult {
  const missing = draft.members.filter((m) => !m.pubkey);
  if (missing.length > 0) {
    return {
      ok: false,
      errors: [
        `Waiting for public keys from: ${missing.map((m) => m.id).join(', ')}`,
      ],
    };
  }

  const invalidPubkeys = draft.members.filter((m) => !isValidPublicKey(m.pubkey));
  if (invalidPubkeys.length > 0) {
    return {
      ok: false,
      errors: [
        `Invalid ed25519 public key for: ${invalidPubkeys.map((m) => m.id).join(', ')}`,
      ],
    };
  }

  const candidateRules: Rules = {
    version: 1,
    grantId,
    members: draft.members.map((m) => ({
      id: m.id,
      name: m.name,
      pubkey: m.pubkey!,
    })),
    threshold: draft.threshold,
    recusals: draft.recusals.map((r) => ({
      milestoneId: r.milestoneId,
      memberId: r.memberId,
    })),
  };

  const checkedRules = validateRules(candidateRules);
  if (!checkedRules.ok) {
    return { ok: false, errors: checkedRules.errors };
  }

  const rh = rulesHash(checkedRules.value);
  const decisions: Decision[] = [];
  let firstDecisionHash: Hex | undefined;

  if (draft.decision) {
    const candidateDecision: Decision = {
      v: 1,
      grantId,
      milestoneId: draft.milestoneId,
      rulesHash: rh,
      network: 'test',
      recipient: draft.decision.recipient,
      amountZat: draft.decision.amountZat,
      memo: draft.decision.memo,
    };
    const checkedDecision = validateDecision(candidateDecision, checkedRules.value);
    if (!checkedDecision.ok) {
      return { ok: false, errors: checkedDecision.errors };
    }
    decisions.push(checkedDecision.value);
    firstDecisionHash = decisionHash(checkedDecision.value);
  }

  const journal = appendEntry([], 'rules-fixed', { rules: checkedRules.value }, at);
  const verified = verifyJournal(journal, decisions);
  if (!verified.ok) {
    return {
      ok: false,
      errors: verified.errors.length > 0 ? verified.errors : ['Journal verification failed.'],
    };
  }

  const bundle = exportBundle(journal, decisions);
  return {
    ok: true,
    bundle,
    rules: checkedRules.value,
    rulesHash: rh,
    decisionHash: firstDecisionHash,
  };
}

export type SubmitJournalOutcome =
  | { ok: true; revision: number; bundle: Bundle }
  | { ok: false; stale: true; latest: GrantStateResponse }
  | { ok: false; stale: false; error: GrantApiError };

/**
 * POST /api/grants/:grantId/journal with baseRevision.
 * On HTTP 409 (stale), immediately refetches GET /api/grants/:grantId so the UI can
 * render the latest server state and inform the user.
 */
export async function submitJournalWithStaleHandling(params: {
  api: GrantApiClient;
  grantId: string;
  baseRevision: number;
  bundle: Bundle;
}): Promise<SubmitJournalOutcome> {
  try {
    const res = await params.api.postJournal(
      params.grantId,
      params.baseRevision,
      params.bundle
    );
    return { ok: true, revision: res.revision, bundle: params.bundle };
  } catch (err) {
    if (err instanceof GrantApiError && err.status === 409) {
      const latest = await params.api.getGrant(params.grantId);
      return { ok: false, stale: true, latest };
    }
    if (err instanceof GrantApiError) {
      return { ok: false, stale: false, error: err };
    }
    return {
      ok: false,
      stale: false,
      error: new GrantApiError(
        0,
        'network-error',
        err instanceof Error ? err.message : String(err)
      ),
    };
  }
}

/**
 * Subscribe to GET /api/grants/:grantId/events?since=<rev> long-poll loop.
 * Returns an unsubscribe function that aborts any in-flight poll immediately.
 */
export function subscribeGrantEvents(params: {
  api: GrantApiClient;
  grantId: string;
  getRevision: () => number;
  onRevisionChanged: (nextRevision: number) => void | Promise<void>;
  retryDelayMs?: number;
}): () => void {
  const controller = new AbortController();
  const retryDelayMs = params.retryDelayMs ?? 1500;
  let stopped = false;
  let lastSeen = params.getRevision();

  void (async () => {
    while (!stopped && !controller.signal.aborted) {
      const since = Math.max(lastSeen, params.getRevision());
      try {
        const res = await params.api.pollEvents(
          params.grantId,
          since,
          controller.signal
        );
        if (stopped || controller.signal.aborted) break;
        if (typeof res?.revision === 'number' && res.revision > since) {
          lastSeen = res.revision;
          await params.onRevisionChanged(res.revision);
        }
      } catch {
        if (stopped || controller.signal.aborted) break;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, retryDelayMs);
          controller.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
      }
    }
  })();

  return () => {
    stopped = true;
    controller.abort();
  };
}
