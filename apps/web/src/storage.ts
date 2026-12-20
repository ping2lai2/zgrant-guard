import {
  appendEntry,
  canonicalJson,
  decisionHash,
  entryHash,
  exportBundle,
  hexToBytes,
  isHex,
  parseStrictJson,
  reconcile,
  rulesHash,
  signRules,
  verifyJournal,
  verifyRulesSignature,
} from './core.ts';
import type {
  Bundle,
  Decision,
  Hex,
  JournalEntry,
  PayoutAction,
  PayoutStatus,
  ReconcileResult,
  Rules,
} from './core.ts';
import { DEMO_DECISION, DEMO_KEYS, DEMO_RULES } from './demo-fixtures.ts';
import { en } from './i18n/en.ts';
import type { Dictionary } from './i18n/en.ts';
import { translate } from './i18n/index.ts';

export const STORAGE_KEY = 'zgg:v1';
export const EMPTY_SNAPSHOT_TOKEN = 'EMPTY';
/** UI-only draft key: never part of the journal payload or bundle format (R6-11). */
export const MILESTONE_DRAFT_KEY = 'zgg:v1:milestone-draft';

export interface JournalHead {
  seq: number;
  hash: Hex;
}

export interface StoredData {
  journal: JournalEntry[];
  decisions: Decision[];
  head: JournalHead;
}

export const EMPTY_CORRUPT_DATA: StoredData = {
  journal: [],
  decisions: [],
  head: { seq: -1, hash: '' },
};

export type StorageFailureKind = 'access' | 'corrupt' | 'head-mismatch' | 'legacy-no-head';

export type LoadResult =
  | { ok: true; data: StoredData; fresh: boolean }
  | { ok: false; kind: StorageFailureKind; error: string };

export interface StorageSnapshot {
  token: string;
  raw: string | null;
  load: LoadResult;
}

export interface SnapshotIdentity {
  token: string;
  raw: string | null;
}

export type SaveResult =
  | { ok: true; token: string; raw: string }
  | { ok: false; conflict: true; snapshot: StorageSnapshot }
  | { ok: false; conflict: false; error: string };

export type ImportPolicyErrorCode = 'closed' | 'not-extension' | 'requires-confirmation';

export type ImportPolicyResult =
  | { ok: true }
  | {
      ok: false;
      code: ImportPolicyErrorCode;
      requiresConfirmation?: boolean;
      reason: string;
    };

export interface DemoKeyCandidate {
  memberId: string;
  pubkey: Hex;
}

export interface JournalApprovalPeriodCounts {
  latestRulesSeq: number;
  currentPeriodApprovals: number;
  earlierPeriodApprovals: number;
  totalApprovals: number;
}

export function computeJournalHead(journal: JournalEntry[]): JournalHead {
  if (!Array.isArray(journal) || journal.length === 0) {
    throw new TypeError('Cannot compute head for an empty journal');
  }
  const last = journal[journal.length - 1]!;
  return { seq: last.seq, hash: entryHash(last) };
}

export function isValidJournalHead(value: unknown): value is JournalHead {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (
    keys.length !== 2 ||
    !Object.prototype.hasOwnProperty.call(obj, 'seq') ||
    !Object.prototype.hasOwnProperty.call(obj, 'hash')
  ) {
    return false;
  }
  if (typeof obj.seq !== 'number' || !Number.isSafeInteger(obj.seq) || obj.seq < 0) {
    return false;
  }
  return isHex(obj.hash, 32);
}

export function verifyHeadMatchesJournal(
  journal: JournalEntry[],
  head: unknown
): { ok: true; head: JournalHead } | { ok: false; error: string } {
  if (!isValidJournalHead(head)) {
    return {
      ok: false,
      error:
        'Stored journal head is missing or invalid (expected { seq: integer >= 0, hash: 64 lowercase hex }).',
    };
  }
  if (!Array.isArray(journal) || journal.length === 0) {
    return {
      ok: false,
      error: `Stored journal is empty but head expects seq ${head.seq} (${head.hash.slice(0, 10)}…).`,
    };
  }
  const last = journal[journal.length - 1];
  if (typeof last !== 'object' || last === null || Array.isArray(last)) {
    return {
      ok: false,
      error: 'Last journal entry is malformed and cannot match stored head.',
    };
  }
  let actualHash: Hex;
  try {
    actualHash = entryHash(last);
  } catch (err) {
    return {
      ok: false,
      error: `Cannot hash last journal entry to verify head: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
  if (last.seq !== head.seq || actualHash !== head.hash) {
    return {
      ok: false,
      error: `Stored journal head mismatch (tail truncated or modified): stored head seq ${head.seq} (${head.hash.slice(0, 10)}…) does not match last entry seq ${String(last.seq)} (${actualHash.slice(0, 10)}…).`,
    };
  }
  return { ok: true, head: { seq: head.seq, hash: head.hash } };
}

export function createInitialDemoData(): StoredData {
  const at = new Date().toISOString();
  let journal = appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, at);
  const rh = rulesHash(DEMO_RULES);
  for (const member of DEMO_RULES.members) {
    const keyFixture = DEMO_KEYS[member.id];
    if (!keyFixture) {
      throw new Error(`Missing DEMO key fixture for "${member.id}"`);
    }
    const signature = signRules(rh, member.id, hexToBytes(keyFixture.secretKey));
    if (!verifyRulesSignature(signature, DEMO_RULES)) {
      throw new Error(`Generated DEMO rules-signature failed verification for "${member.id}"`);
    }
    journal = appendEntry(journal, 'rules-signature', signature, at);
  }
  return {
    journal,
    decisions: [DEMO_DECISION],
    head: computeJournalHead(journal),
  };
}

export function computeSnapshotToken(data: StoredData): string {
  return `CANON:${canonicalJson({
    journal: data.journal,
    decisions: data.decisions,
    head: data.head,
  })}`;
}

export function readStorageSnapshot(storage?: Storage): StorageSnapshot {
  let raw: string | null;
  try {
    const store = storage ?? window.localStorage;
    raw = store.getItem(STORAGE_KEY);
  } catch (err) {
    return {
      token: 'ERROR',
      raw: null,
      load: {
        ok: false,
        kind: 'access',
        error: `Cannot access localStorage: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }

  if (raw === null) {
    return {
      token: EMPTY_SNAPSHOT_TOKEN,
      raw: null,
      load: { ok: true, data: createInitialDemoData(), fresh: true },
    };
  }

  try {
    const parsed = parseStrictJson(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      !Array.isArray((parsed as Record<string, unknown>).journal) ||
      !Array.isArray((parsed as Record<string, unknown>).decisions)
    ) {
      return {
        token: `CORRUPT:${raw}`,
        raw,
        load: {
          ok: false,
          kind: 'corrupt',
          error: 'Stored zgg:v1 payload is corrupt (expected { journal, decisions, head }).',
        },
      };
    }

    const record = parsed as Record<string, unknown>;
    const topKeys = Object.keys(record);
    const hasHeadKey = Object.prototype.hasOwnProperty.call(record, 'head');

    // Detect pre-upgrade zgg:v1 saves ({ journal, decisions } with no head field, R4-2).
    // Never manufacture a trusted head; keep actions blocked and offer raw backup before reset.
    if (!hasHeadKey && topKeys.length === 2) {
      return {
        token: `LEGACY:${raw}`,
        raw,
        load: {
          ok: false,
          kind: 'legacy-no-head',
          error:
            'Legacy pre-upgrade zgg:v1 storage detected (no saved journal head { seq, hash }). Signing, payout, and bundle export remain blocked because tail integrity cannot be verified without a stored head.',
        },
      };
    }

    const obj = parsed as {
      journal: JournalEntry[];
      decisions: Decision[];
      head?: unknown;
    };
    const headCheck = verifyHeadMatchesJournal(obj.journal, obj.head);
    if (!headCheck.ok) {
      return {
        token: `CORRUPT:${raw}`,
        raw,
        load: {
          ok: false,
          kind: isValidJournalHead(obj.head) ? 'head-mismatch' : 'corrupt',
          error: headCheck.error,
        },
      };
    }

    const data: StoredData = {
      journal: obj.journal,
      decisions: obj.decisions,
      head: headCheck.head,
    };
    let token: string;
    try {
      token = computeSnapshotToken(data);
    } catch (err) {
      return {
        token: `CORRUPT:${raw}`,
        raw,
        load: {
          ok: false,
          kind: 'corrupt',
          error: `Stored zgg:v1 contains non-canonicalizable data: ${
            err instanceof Error ? err.message : String(err)
          }`,
        },
      };
    }
    return {
      token,
      raw,
      load: { ok: true, data, fresh: false },
    };
  } catch (err) {
    return {
      token: `CORRUPT:${raw}`,
      raw,
      load: {
        ok: false,
        kind: 'corrupt',
        error: `Stored zgg:v1 JSON is corrupt: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }
}

export function buildRawBackupFile(
  raw: string | null,
  failureKind: StorageFailureKind | null
): { filename: string; content: string } | null {
  if (raw === null) return null;
  const filename =
    failureKind === 'legacy-no-head'
      ? 'zgg-v1-legacy-raw-backup.json'
      : 'zgg-v1-raw-backup.json';
  return { filename, content: raw };
}

/**
 * Verify that a handler's rendered snapshot identity is still current against both
 * any pending/latest snapshot and live localStorage (R4-3).
 */
export function checkRenderedSnapshotFresh(
  rendered: SnapshotIdentity,
  latestKnown?: SnapshotIdentity,
  storage?: Storage
): { ok: true; snapshot: StorageSnapshot } | { ok: false; snapshot: StorageSnapshot } {
  const current = readStorageSnapshot(storage);
  if (
    latestKnown &&
    (latestKnown.raw !== rendered.raw || latestKnown.token !== rendered.token)
  ) {
    return { ok: false, snapshot: current };
  }
  if (current.raw !== rendered.raw || current.token !== rendered.token) {
    return { ok: false, snapshot: current };
  }
  return { ok: true, snapshot: current };
}

/**
 * Commit a mutation bound to a specific rendered snapshot (R3-5, R4-3).
 * Rejects stale handlers if a deferred reload is already queued or if localStorage
 * no longer matches rendered.raw immediately before writing.
 */
export function commitSnapshotMutation(params: {
  rendered: SnapshotIdentity;
  latestKnown?: SnapshotIdentity;
  nextData: StoredData;
  storage?: Storage;
}): SaveResult {
  if (
    params.latestKnown &&
    (params.latestKnown.raw !== params.rendered.raw ||
      params.latestKnown.token !== params.rendered.token)
  ) {
    return {
      ok: false,
      conflict: true,
      snapshot: readStorageSnapshot(params.storage),
    };
  }
  return saveStoredData(params.nextData, params.rendered.raw, params.storage);
}

/**
 * Single compare-and-set persist path (R3-4, R3-5).
 * Validates head against the journal, then re-checks the stored raw value
 * immediately before writing to localStorage.
 */
export function saveStoredData(
  data: StoredData,
  expectedRaw: string | null,
  storage?: Storage
): SaveResult {
  const headCheck = verifyHeadMatchesJournal(data.journal, data.head);
  if (!headCheck.ok) {
    return {
      ok: false,
      conflict: false,
      error: `Refused to persist journal: ${headCheck.error}`,
    };
  }

  let token: string;
  let serialized: string;
  try {
    const normalized: StoredData = {
      journal: data.journal,
      decisions: data.decisions,
      head: headCheck.head,
    };
    token = computeSnapshotToken(normalized);
    serialized = JSON.stringify({
      journal: normalized.journal,
      decisions: normalized.decisions,
      head: normalized.head,
    });
  } catch (err) {
    return {
      ok: false,
      conflict: false,
      error: `Failed to serialize journal: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  try {
    const store = storage ?? window.localStorage;
    // Re-check freshness immediately before the localStorage write.
    const currentRaw = store.getItem(STORAGE_KEY);
    if (currentRaw !== expectedRaw) {
      return {
        ok: false,
        conflict: true,
        snapshot: readStorageSnapshot(store),
      };
    }
    store.setItem(STORAGE_KEY, serialized);
    return { ok: true, token, raw: serialized };
  } catch (err) {
    return {
      ok: false,
      conflict: false,
      error: `Failed to write localStorage (${STORAGE_KEY}): ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
}

export function isStrictExtension(local: StoredData, imported: StoredData): boolean {
  if (imported.journal.length <= local.journal.length) return false;
  try {
    for (let i = 0; i < local.journal.length; i++) {
      const localEntry = local.journal[i]!;
      const importedEntry = imported.journal[i]!;
      if (entryHash(importedEntry) !== entryHash(localEntry)) {
        return false;
      }
      if (canonicalJson(importedEntry) !== canonicalJson(localEntry)) {
        return false;
      }
    }
    const importedDecisions = new Set(imported.decisions.map((d) => canonicalJson(d)));
    for (const d of local.decisions) {
      if (!importedDecisions.has(canonicalJson(d))) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * True iff the journal currently has an outstanding `request-opened` entry that has
 * neither been cancelled nor followed by `paid-claimed` or `closed` (R6-8).
 * Works even when core sets status to `blocked` (e.g. legacy v1 request-opened under v2).
 */
export function hasUnclaimedOpenRequest(journal: JournalEntry[]): boolean {
  let requestOpen = false;
  let paidClaimed = false;
  for (const entry of journal) {
    if (!entry) continue;
    switch (entry.type) {
      case 'request-opened':
        requestOpen = true;
        paidClaimed = false;
        break;
      case 'cancelled':
        requestOpen = false;
        paidClaimed = false;
        break;
      case 'paid-claimed':
        paidClaimed = true;
        break;
      case 'closed':
        requestOpen = false;
        break;
      default:
        break;
    }
  }
  return requestOpen && !paidClaimed;
}

/**
 * True iff `localData` is the untouched pre-endorsed demo state created by
 * `createInitialDemoData()` (1 DEMO_RULES rules-fixed + 3 DEMO rules-signatures
 * stamped at the same initial timestamp + only DEMO_DECISION, R6-9).
 */
export function isUntouchedPreEndorsedDemo(localData: StoredData): boolean {
  try {
    if (localData.journal.length !== 1 + DEMO_RULES.members.length) return false;
    if (localData.decisions.length !== 1) return false;
    const first = localData.journal[0];
    if (!first || first.type !== 'rules-fixed') return false;
    const demoRulesHash = rulesHash(DEMO_RULES);
    if (rulesHash(first.payload.rules) !== demoRulesHash) return false;
    if (decisionHash(localData.decisions[0]!) !== decisionHash(DEMO_DECISION)) return false;

    const initAt = first.at;
    const expectedIds = DEMO_RULES.members.map((m) => m.id);
    for (let i = 0; i < expectedIds.length; i++) {
      const entry = localData.journal[i + 1];
      if (!entry || entry.type !== 'rules-signature') return false;
      if (entry.at !== initAt) return false;
      if (entry.payload.memberId !== expectedIds[i]) return false;
      if (entry.payload.rulesHash !== demoRulesHash) return false;
      if (!verifyRulesSignature(entry.payload, DEMO_RULES)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * True iff the local journal contains user-recorded rules-signature endorsements
 * (excluding the untouched pre-endorsed Reset demo state, R6-9).
 */
export function hasUserRecordedEndorsements(localData: StoredData): boolean {
  const hasAnyEndorsement = localData.journal.some(
    (entry) => entry && entry.type === 'rules-signature'
  );
  if (!hasAnyEndorsement) return false;
  return !isUntouchedPreEndorsedDemo(localData);
}

/**
 * Local-journal import policy (R3-3, R6-9):
 * - Closed local milestone: always refused.
 * - Once the local journal has any approval or payment request: only a strict extension
 *   (same prefix entries and hashes) is accepted; Reset demo is required to discard history.
 * - If the local journal has user-recorded rules endorsements (excluding untouched Reset demo)
 *   and the import is not a strict extension: returns `requiresConfirmation: true` so the UI
 *   offers Export bundle.json and requires explicit confirmation before replacing.
 */
export function checkImportPolicy(
  localData: StoredData,
  localStatus: PayoutStatus,
  importedData: StoredData
): ImportPolicyResult {
  if (localStatus === 'closed') {
    return {
      ok: false,
      code: 'closed',
      reason:
        'Import refused: local milestone is closed and cannot be overwritten. Use Reset demo to discard local history.',
    };
  }

  const hasApprovalLocally = localData.journal.some(
    (entry) => entry && entry.type === 'approval'
  );
  const everRequestedLocally = localData.journal.some(
    (entry) => entry && entry.type === 'request-opened'
  );

  const hasProtectedVotingOrPayout =
    localStatus === 'sent-claimed' ||
    localStatus === 'request-open' ||
    everRequestedLocally ||
    hasApprovalLocally;

  if (!hasProtectedVotingOrPayout) {
    if (hasUserRecordedEndorsements(localData) && !isStrictExtension(localData, importedData)) {
      return {
        ok: false,
        code: 'requires-confirmation',
        requiresConfirmation: true,
        reason:
          'Import would discard local rules endorsements that are not in this file. Export bundle.json first or confirm replacement.',
      };
    }
    return { ok: true };
  }

  if (isStrictExtension(localData, importedData)) {
    return { ok: true };
  }

  if (localStatus === 'sent-claimed') {
    return {
      ok: false,
      code: 'not-extension',
      reason:
        'Import refused: local status is sent-claimed; only an extension of the local journal is allowed. Use Reset demo to discard local history.',
    };
  }
  if (localStatus === 'request-open') {
    return {
      ok: false,
      code: 'not-extension',
      reason:
        'Import refused: local status is request-open (needs reconciliation); only an extension of the local journal is allowed. Use Reset demo to discard local history.',
    };
  }
  if (everRequestedLocally) {
    return {
      ok: false,
      code: 'not-extension',
      reason:
        'Import refused: a payment request was already opened locally; only an extension of the local journal is allowed. Use Reset demo to discard local history.',
    };
  }
  return {
    ok: false,
    code: 'not-extension',
    reason:
      'Import refused: local journal already has recorded approvals; only an extension of the local journal (same prefix and hashes) is allowed. Use Reset demo to discard local history.',
  };
}

export type PendingImportConfirmResult =
  | { action: 'apply' }
  | { action: 'stale' }
  | {
      action: 'refuse';
      code: 'local-corrupt' | 'closed' | 'not-extension';
      reason: string;
    };

/**
 * R7-1: Re-check a pending import replacement at confirmation time.
 * The prompt is bound to the snapshot identity captured when it was shown. If the
 * stored snapshot changed in the meantime (any successful mutation), the confirmation
 * is stale and the import must not be applied. With an unchanged snapshot the import
 * policy is re-run against the current local data; the original `requires-confirmation`
 * outcome is exactly what the explicit Replace click approves.
 */
export function evaluatePendingImportConfirmation(params: {
  current: StorageSnapshot;
  bound: SnapshotIdentity;
  importedData: StoredData;
}): PendingImportConfirmResult {
  const { current, bound, importedData } = params;
  if (current.token !== bound.token || current.raw !== bound.raw) {
    return { action: 'stale' };
  }
  if (!current.load.ok) {
    return { action: 'refuse', code: 'local-corrupt', reason: current.load.error };
  }
  const localVerify = verifyJournal(current.load.data.journal, current.load.data.decisions);
  if (!localVerify.ok || !localVerify.state) {
    return {
      action: 'refuse',
      code: 'local-corrupt',
      reason: localVerify.errors.join('; '),
    };
  }
  const policy = checkImportPolicy(current.load.data, localVerify.state.status, importedData);
  if (policy.ok) return { action: 'apply' };
  // Unchanged snapshot reproduces the original requires-confirmation outcome; the
  // explicit Replace click approves exactly that policy result.
  if (policy.requiresConfirmation) return { action: 'apply' };
  if (policy.code === 'closed' || policy.code === 'not-extension') {
    return { action: 'refuse', code: policy.code, reason: policy.reason };
  }
  return { action: 'refuse', code: 'not-extension', reason: policy.reason };
}

export interface MilestoneDraft {
  rulesHash: Hex;
  milestoneId: string;
}

/**
 * R6-11: Read the persisted first-decision milestone draft for a grant with zero
 * decisions. The draft is bound to the current rulesHash so a stale draft from a
 * different grant is never applied. Returns null when there is no usable draft.
 */
export function readMilestoneDraft(
  rules: Rules | null | undefined,
  decisions: Decision[],
  storage?: Storage
): string | null {
  if (!rules || (Array.isArray(decisions) && decisions.length > 0)) return null;
  let rh: Hex;
  try {
    rh = rulesHash(rules);
  } catch {
    return null;
  }
  try {
    const store = storage ?? window.localStorage;
    const raw = store.getItem(MILESTONE_DRAFT_KEY);
    if (!raw) return null;
    const parsed = parseStrictJson(raw) as Partial<MilestoneDraft>;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof parsed.rulesHash !== 'string' ||
      typeof parsed.milestoneId !== 'string'
    ) {
      return null;
    }
    if (parsed.rulesHash !== rh) return null;
    return parsed.milestoneId;
  } catch {
    return null;
  }
}

/** R6-11: Persist the first-decision milestone draft (best-effort UI state). */
export function saveMilestoneDraft(rulesHashValue: Hex, milestoneId: string, storage?: Storage): void {
  try {
    (storage ?? window.localStorage).setItem(
      MILESTONE_DRAFT_KEY,
      JSON.stringify({ rulesHash: rulesHashValue, milestoneId })
    );
  } catch {
    // Best-effort draft persistence; never affects the journal.
  }
}

/** R6-11: Clear the milestone draft once the first decision locks the milestone. */
export function clearMilestoneDraft(storage?: Storage): void {
  try {
    (storage ?? window.localStorage).removeItem(MILESTONE_DRAFT_KEY);
  } catch {
    // Best-effort draft persistence; never affects the journal.
  }
}

/** Strict UTF-8 decoding with fatal=true (R3-8). */
export function decodeUtf8Strict(
  buffer: ArrayBuffer | Uint8Array
): { ok: true; text: string } | { ok: false; error: string } {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    return { ok: true, text: decoder.decode(bytes) };
  } catch (err) {
    return {
      ok: false,
      error: `Malformed UTF-8 file: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Export bundle using the stored, verified journal head (R3-4). */
export function buildVerifiedExportBundle(
  data: StoredData
): { ok: true; bundle: Bundle } | { ok: false; error: string } {
  const headCheck = verifyHeadMatchesJournal(data.journal, data.head);
  if (!headCheck.ok) {
    return { ok: false, error: `Export refused: ${headCheck.error}` };
  }
  try {
    const exported = exportBundle(data.journal, data.decisions);
    if (
      exported.head.seq !== headCheck.head.seq ||
      exported.head.hash !== headCheck.head.hash
    ) {
      return {
        ok: false,
        error: 'Export refused: stored journal head does not match exported bundle head.',
      };
    }
    return {
      ok: true,
      bundle: {
        v: exported.v,
        decisions: exported.decisions,
        journal: exported.journal,
        head: { seq: headCheck.head.seq, hash: headCheck.head.hash },
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: `Export failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Signing gate enforcing rulesHash match against current journal rules (R3-7). */
export function canSignSelectedDecision(
  params: {
    journalOk: boolean;
    allowed?: readonly PayoutAction[];
    decision?: Decision;
    currentRulesHash: Hex;
  },
  dict: Dictionary = en
): { ok: true } | { ok: false; reason: string } {
  if (!params.journalOk) {
    return { ok: false, reason: translate(dict, 'common.journalInvalid') };
  }
  if (!params.allowed?.includes('approve')) {
    if (params.allowed?.includes('endorse-rules')) {
      return {
        ok: false,
        reason: translate(dict, 'signGate.endorseFirst'),
      };
    }
    return { ok: false, reason: translate(dict, 'signGate.notAllowed') };
  }
  if (!params.decision) {
    return { ok: false, reason: translate(dict, 'signGate.noDecision') };
  }
  if (!params.currentRulesHash) {
    return { ok: false, reason: translate(dict, 'signGate.noRulesHash') };
  }
  if (params.decision.rulesHash !== params.currentRulesHash) {
    return {
      ok: false,
      reason: translate(dict, 'signGate.rulesMismatch'),
    };
  }
  return { ok: true };
}

/** Endorsement gate for contract v2 (K1): rules-signatures allowed while status is rules-pending. */
export function canEndorseCurrentRules(
  params: {
    journalOk: boolean;
    allowed?: readonly PayoutAction[];
    currentRulesHash: Hex;
  },
  dict: Dictionary = en
): { ok: true } | { ok: false; reason: string } {
  if (!params.journalOk) {
    return { ok: false, reason: translate(dict, 'common.journalInvalid') };
  }
  if (!params.allowed?.includes('endorse-rules')) {
    return {
      ok: false,
      reason: translate(dict, 'endorseGate.notAllowed'),
    };
  }
  if (!params.currentRulesHash) {
    return { ok: false, reason: translate(dict, 'signGate.noRulesHash') };
  }
  return { ok: true };
}

/** Build a modified decision copy bound to the current rulesHash (R3-7). */
export function buildCopyDecision(
  original: Decision,
  currentRulesHash: Hex,
  patch: { recipient: string; amountZat: string; memo: string }
): Decision {
  return {
    ...original,
    rulesHash: currentRulesHash,
    recipient: patch.recipient,
    amountZat: patch.amountZat,
    memo: patch.memo,
  };
}

/** Require reconcile(uri, decision).ok with zero issues before writing request-opened (R3-6). */
export function checkOpenRequestReconcile(
  uri: string,
  decision: Decision
): { ok: true; result: ReconcileResult } | { ok: false; result: ReconcileResult; error: string } {
  const result = reconcile(uri, decision);
  if (!result.ok || result.problems.length > 0) {
    const details =
      result.problems.length > 0 ? result.problems.join(', ') : 'reconciliation returned ok=false';
    return {
      ok: false,
      result,
      error: `Refused to open payment request — ZIP-321 reconciliation failed: ${details}`,
    };
  }
  return { ok: true, result };
}

/** Require reconcile.ok with zero issues before showing payment link and QR (R3-6). */
export function canDisplayOpenRequest(params: {
  openedInThisSession: boolean;
  status?: PayoutStatus;
  openRequest?: { decisionHash: Hex; uri: string };
  openRequestDecision?: Decision;
  openReconcile: ReconcileResult | null;
}): boolean {
  return Boolean(
    params.openedInThisSession &&
      params.status === 'request-open' &&
      params.openRequest &&
      params.openRequestDecision &&
      params.openReconcile &&
      params.openReconcile.ok &&
      params.openReconcile.problems.length === 0
  );
}

/**
 * Require a loaded DEMO key fixture AND matching public key against the member
 * registered in the current rules before allowing signing (R4-4).
 */
export function checkMemberDemoKeyMatch(
  member: { id: string; pubkey: Hex } | undefined,
  keyFixture: DemoKeyCandidate | undefined,
  dict: Dictionary = en
): { ok: true } | { ok: false; reason: string } {
  if (!member) {
    return { ok: false, reason: translate(dict, 'demoKey.notRegistered') };
  }
  if (!keyFixture) {
    return { ok: false, reason: translate(dict, 'demoKey.missing', { member: member.id }) };
  }
  if (keyFixture.pubkey !== member.pubkey) {
    return {
      ok: false,
      reason: translate(dict, 'demoKey.mismatch', { member: member.id }),
    };
  }
  return { ok: true };
}

/**
 * Count approvals before vs after the latest rules-fixed entry (R4-5).
 */
export function countApprovalsByRulesPeriod(journal: JournalEntry[]): JournalApprovalPeriodCounts {
  let latestRulesIndex = -1;
  let latestRulesSeq = -1;
  for (let i = journal.length - 1; i >= 0; i--) {
    const entry = journal[i];
    if (entry && entry.type === 'rules-fixed') {
      latestRulesIndex = i;
      latestRulesSeq = entry.seq;
      break;
    }
  }
  let currentPeriodApprovals = 0;
  let earlierPeriodApprovals = 0;
  for (let i = 0; i < journal.length; i++) {
    const entry = journal[i];
    if (!entry || entry.type !== 'approval') continue;
    if (i > latestRulesIndex) {
      currentPeriodApprovals++;
    } else {
      earlierPeriodApprovals++;
    }
  }
  return {
    latestRulesSeq,
    currentPeriodApprovals,
    earlierPeriodApprovals,
    totalApprovals: currentPeriodApprovals + earlierPeriodApprovals,
  };
}
