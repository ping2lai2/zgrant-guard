import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import {
  MAX_MEMO_BYTES,
  appendEntry,
  buildRequest,
  checkWalletMemo,
  decisionHash,
  diffDecisions,
  entryHash,
  fingerprintOf,
  formatPaymentMemo,
  hexToBytes,
  parseStrictJson,
  paymentMemo,
  reconcile,
  rulesHash,
  signDecision,
  validateDecision,
  validateRules,
  verifyApproval,
  verifyBundle,
  verifyJournal,
} from './core.ts';
import type {
  Bundle,
  Decision,
  Hex,
  JournalEntry,
  JournalVerifyResult,
  PayoutStatus,
  ReconcileProblem,
  Rules,
  VoteStatus,
} from './core.ts';
import { DEMO_KEYS, DEMO_RULES, DEMO_TAMPERED_DECISION } from './demo-fixtures.ts';
import { QrCode } from './QrCode.tsx';
import {
  EMPTY_CORRUPT_DATA,
  EMPTY_SNAPSHOT_TOKEN,
  STORAGE_KEY,
  buildCopyDecision,
  buildRawBackupFile,
  buildVerifiedExportBundle,
  canDisplayOpenRequest,
  canEndorseCurrentRules,
  canSignSelectedDecision,
  checkImportPolicy,
  checkMemberDemoKeyMatch,
  checkOpenRequestReconcile,
  checkRenderedSnapshotFresh,
  commitSnapshotMutation,
  computeJournalHead,
  countApprovalsByRulesPeriod,
  createInitialDemoData,
  decodeUtf8Strict,
  readStorageSnapshot,
  saveStoredData,
  verifyHeadMatchesJournal,
} from './storage.ts';
import type {
  SnapshotIdentity,
  StorageFailureKind,
  StorageSnapshot,
  StoredData,
} from './storage.ts';
import {
  applyDeclareRecusal,
  applyDemoRulesEndorsement,
  applyExternalSignature,
  canDeclareRecusal,
  detectMemoPii,
  formatRecusalNotice,
  formatRulesPendingText,
  formatVerdictDisplay,
  getCurrentPeriodEndorsements,
  validateTxidInput,
} from './real-mode.ts';
import {
  DEMO_MODE_BANNER_TEXT,
  MAX_GRANT_MEMBERS,
  MIN_GRANT_MEMBERS,
  OWN_KEY_VAULT_WARNING,
  applyAddFirstDecision,
  applyOwnKeyApproval,
  applyOwnKeyRulesEndorsement,
  buildMemoPlaceholder,
  canStartNewGrant,
  createNewGrantData,
  estimatePaymentMemoBytes,
  hasAnyDemoPubkey,
  inspectOwnKey,
  isDemoModeRules,
  tazToZat,
} from './grant-flow.ts';
import type { NewGrantMemberInput, NewGrantRecusalInput } from './grant-flow.ts';

function shortHash(hex: string): string {
  if (hex.length <= 18) return hex;
  return `${hex.slice(0, 10)}…${hex.slice(-8)}`;
}

function formatTaz(amountZat: string): string {
  try {
    const zat = BigInt(amountZat);
    const whole = zat / 100_000_000n;
    const frac = (zat % 100_000_000n).toString().padStart(8, '0').replace(/0+$/, '');
    return frac.length > 0 ? `${whole.toString()}.${frac} TAZ` : `${whole.toString()} TAZ`;
  } catch {
    return `${amountZat} zat`;
  }
}

function memberShortName(name: string): string {
  return name.replace(/\s*\(DEMO\)$/i, '');
}

function voteStatusLabel(status: VoteStatus): string {
  switch (status) {
    case 'counted':
      return 'Counted';
    case 'recused':
      return 'Recused — not counted: conflict of interest';
    case 'duplicate':
      return 'Duplicate (already counted)';
    case 'rejected':
      return 'Rejected (invalid signature or unknown key)';
    case 'rules-mismatch':
      return 'Rules mismatch (old rules version)';
    case 'unknown-decision':
      return 'Unknown decision';
  }
}

function payoutBadgeInfo(
  ok: boolean,
  status: PayoutStatus | undefined,
  openedInThisSession: boolean,
  verdictStatus?: string
): { label: string; tone: string } {
  if (!ok || !status) return { label: 'Corrupt journal', tone: 'danger' };
  switch (status) {
    case 'rules-pending':
      return { label: 'Rules awaiting committee signatures', tone: 'warn' };
    case 'voting':
      return { label: 'Voting', tone: 'info' };
    case 'approved':
      return { label: 'Approved', tone: 'success' };
    case 'request-open':
      return openedInThisSession
        ? { label: 'Request open', tone: 'warn' }
        : { label: 'Needs reconciliation', tone: 'warn' };
    case 'sent-claimed':
      return { label: 'Sent (claimed)', tone: 'info' };
    case 'closed':
      return { label: 'Closed', tone: 'closed' };
    case 'blocked':
      return verdictStatus === 'unreachable'
        ? { label: 'Unreachable', tone: 'danger' }
        : { label: 'Blocked', tone: 'danger' };
  }
}

function emptyGrantMembers(): NewGrantMemberInput[] {
  return [
    { id: '', name: '', pubkey: '' },
    { id: '', name: '', pubkey: '' },
    { id: '', name: '', pubkey: '' },
  ];
}

function getLatestRules(journal: JournalEntry[]): Rules | null {
  for (let i = journal.length - 1; i >= 0; i--) {
    const entry = journal[i] as unknown;
    if (
      typeof entry === 'object' &&
      entry !== null &&
      (entry as JournalEntry).type === 'rules-fixed' &&
      typeof (entry as JournalEntry).payload === 'object' &&
      (entry as JournalEntry).payload !== null
    ) {
      const candidate = ((entry as JournalEntry).payload as { rules?: unknown }).rules;
      const checked = validateRules(candidate);
      if (checked.ok) return checked.value;
    }
  }
  return null;
}

function safeFirstDecisionHash(decisions: Decision[]): Hex {
  if (!Array.isArray(decisions)) return '';
  for (const d of decisions) {
    if (typeof d === 'object' && d !== null) {
      try {
        return decisionHash(d);
      } catch {
        // skip invalid decision
      }
    }
  }
  return '';
}

function splitPaymentMemo(memo: string): { header: string; body: string } {
  const nl = memo.indexOf('\n');
  if (nl === -1) return { header: memo, body: '' };
  return { header: memo.slice(0, nl), body: memo.slice(nl + 1) };
}

function formatJournalEntryDetails(entry: JournalEntry): string {
  switch (entry.type) {
    case 'rules-fixed':
      return `grant ${entry.payload.rules.grantId} · ${entry.payload.rules.threshold} of ${entry.payload.rules.members.length}`;
    case 'rules-signature':
      return `${entry.payload.memberId} · rules ${shortHash(entry.payload.rulesHash)}`;
    case 'approval':
      return `${entry.payload.memberId} · decision ${shortHash(entry.payload.decisionHash)}`;
    case 'request-opened':
      return `decision ${shortHash(entry.payload.decisionHash)}`;
    case 'paid-claimed':
      return `${shortHash(entry.payload.txid)}${entry.payload.demo ? ' (demo)' : ''}`;
    case 'cancelled':
      return entry.payload.reason;
    case 'closed':
      return 'milestone finalized';
  }
}

interface Notice {
  tone: 'info' | 'success' | 'warn' | 'error';
  text: string;
}

interface SnapshotViewState {
  data: StoredData;
  storageError: string | null;
  storageFailureKind: StorageFailureKind | null;
  snapshotToken: string;
  snapshotRaw: string | null;
}

function bootState(): SnapshotViewState {
  const snap = readStorageSnapshot();
  if (!snap.load.ok) {
    return {
      data: EMPTY_CORRUPT_DATA,
      storageError: snap.load.error,
      storageFailureKind: snap.load.kind,
      snapshotToken: snap.token,
      snapshotRaw: snap.raw,
    };
  }
  if (snap.load.fresh) {
    // Persist initial demo state so storage key zgg:v1 is initialized cleanly.
    const saved = saveStoredData(snap.load.data, null);
    if (saved.ok) {
      return {
        data: snap.load.data,
        storageError: null,
        storageFailureKind: null,
        snapshotToken: saved.token,
        snapshotRaw: saved.raw,
      };
    }
    if (saved.conflict) {
      const other = saved.snapshot;
      if (!other.load.ok) {
        return {
          data: EMPTY_CORRUPT_DATA,
          storageError: other.load.error,
          storageFailureKind: other.load.kind,
          snapshotToken: other.token,
          snapshotRaw: other.raw,
        };
      }
      return {
        data: other.load.data,
        storageError: null,
        storageFailureKind: null,
        snapshotToken: other.token,
        snapshotRaw: other.raw,
      };
    }
    return {
      data: snap.load.data,
      storageError: null,
      storageFailureKind: null,
      snapshotToken: EMPTY_SNAPSHOT_TOKEN,
      snapshotRaw: null,
    };
  }
  return {
    data: snap.load.data,
    storageError: null,
    storageFailureKind: null,
    snapshotToken: snap.token,
    snapshotRaw: snap.raw,
  };
}

export function App() {
  // Bind journal data and expected storage token/raw atomically to one rendered snapshot (R4-3).
  const [viewState, setViewState] = useState<SnapshotViewState>(bootState);
  const { data, storageError, storageFailureKind, snapshotToken, snapshotRaw } = viewState;
  const renderedSnapshot: SnapshotIdentity = { token: snapshotToken, raw: snapshotRaw };

  const [selectedHash, setSelectedHash] = useState<Hex>(() =>
    safeFirstDecisionHash(viewState.data.decisions)
  );

  // Tracks the latest known snapshot (including pending reloads) so stale render handlers are rejected
  // without ever supplying a newer expectedRaw to an older render's journal data (R4-3).
  const latestKnownSnapshotRef = useRef<SnapshotIdentity>({
    token: snapshotToken,
    raw: snapshotRaw,
  });

  // Session-only flag: NOT stored in localStorage. Resets to false on page reload or bundle import.
  const [openedInThisSession, setOpenedInThisSession] = useState(false);

  // Copy-to-clipboard transient state
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Bundle / action feedback notice
  const [notice, setNotice] = useState<Notice | null>(null);

  // Inline two-step reset confirmation (never use window.confirm)
  const [confirmReset, setConfirmReset] = useState(false);

  // Header "Start a new grant" inline confirmation + form state
  const [confirmNewGrant, setConfirmNewGrant] = useState(false);
  const [creatingGrant, setCreatingGrant] = useState(false);
  const [pendingMilestoneId, setPendingMilestoneId] = useState<string | null>(null);
  const [grantIdInput, setGrantIdInput] = useState('');
  const [grantMilestoneIdInput, setGrantMilestoneIdInput] = useState('m1');
  const [grantThresholdInput, setGrantThresholdInput] = useState('2');
  const [grantMembers, setGrantMembers] = useState<NewGrantMemberInput[]>(emptyGrantMembers);
  const [grantRecusals, setGrantRecusals] = useState<NewGrantRecusalInput[]>([]);
  const [grantFormErrors, setGrantFormErrors] = useState<string[]>([]);

  // First decision form state (when a newly started grant has 0 decisions)
  const [newDecisionMilestoneId, setNewDecisionMilestoneId] = useState(() => {
    const initialRules = getLatestRules(viewState.data.journal);
    return initialRules?.recusals[0]?.milestoneId ?? 'm1';
  });
  const [newDecisionRecipient, setNewDecisionRecipient] = useState('');
  const [newDecisionAmountTaz, setNewDecisionAmountTaz] = useState('');
  const [newDecisionMemo, setNewDecisionMemo] = useState('');
  const [newDecisionErrors, setNewDecisionErrors] = useState<string[]>([]);

  // Committee "Sign with my key" state (secret stays ONLY in React memory, never storage/URL)
  const [ownKeyMode, setOwnKeyMode] = useState<'json' | 'hex'>('json');
  const [ownKeySecretInput, setOwnKeySecretInput] = useState('');
  const [ownKeyMemberId, setOwnKeyMemberId] = useState('');
  const [ownKeyError, setOwnKeyError] = useState<string | null>(null);
  const [ownKeySuccess, setOwnKeySuccess] = useState<
    | {
        kind: 'approval';
        memberName: string;
        memberId: string;
        pubkey: Hex;
        decisionHash: Hex;
        isRecused: boolean;
      }
    | {
        kind: 'rules-signature';
        memberName: string;
        memberId: string;
        pubkey: Hex;
        rulesHash: Hex;
      }
    | null
  >(null);

  // Committee "Edit a copy" form state
  const [editingCopy, setEditingCopy] = useState(false);
  const [draftRecipient, setDraftRecipient] = useState('');
  const [draftAmountZat, setDraftAmountZat] = useState('');
  const [draftMemo, setDraftMemo] = useState('');
  const [editErrors, setEditErrors] = useState<string[]>([]);

  // Committee "Add external signature" (Approval or RulesSignature) form state
  const [externalApprovalText, setExternalApprovalText] = useState('');
  const [externalApprovalError, setExternalApprovalError] = useState<string | null>(null);
  const [externalApprovalSuccess, setExternalApprovalSuccess] = useState<
    | {
        kind: 'approval';
        memberName: string;
        memberId: string;
        pubkey: Hex;
        decisionHash: Hex;
        isRecused: boolean;
      }
    | {
        kind: 'rules-signature';
        memberName: string;
        memberId: string;
        pubkey: Hex;
        rulesHash: Hex;
      }
    | null
  >(null);

  // Committee "Declare recusal" form state
  const [recusalMemberId, setRecusalMemberId] = useState('');
  const [recusalError, setRecusalError] = useState<string | null>(null);

  // Treasurer inputs
  const [txidInput, setTxidInput] = useState('');
  const [isDemoTxid, setIsDemoTxid] = useState(false);
  const [txidError, setTxidError] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [treasurerError, setTreasurerError] = useState<string | null>(null);

  // Section 3: Verify memo input
  const [walletMemoInput, setWalletMemoInput] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const clearTreasurerDrafts = useCallback(() => {
    setTxidInput('');
    setIsDemoTxid(false);
    setTxidError(null);
    setCancelReason('');
    setTreasurerError(null);
  }, []);

  const applyLoadedSnapshot = useCallback(
    (snap: StorageSnapshot, reloadNotice?: string) => {
      latestKnownSnapshotRef.current = { token: snap.token, raw: snap.raw };
      setOpenedInThisSession(false);
      setEditingCopy(false);
      setEditErrors([]);
      setExternalApprovalError(null);
      setExternalApprovalSuccess(null);
      setOwnKeyError(null);
      setOwnKeySuccess(null);
      setRecusalError(null);
      setConfirmReset(false);
      setConfirmNewGrant(false);
      setCreatingGrant(false);
      setGrantFormErrors([]);
      setNewDecisionErrors([]);
      clearTreasurerDrafts();

      if (!snap.load.ok) {
        setViewState({
          data: EMPTY_CORRUPT_DATA,
          storageError: snap.load.error,
          storageFailureKind: snap.load.kind,
          snapshotToken: snap.token,
          snapshotRaw: snap.raw,
        });
        setSelectedHash('');
      } else {
        const nextData = snap.load.data;
        setViewState({
          data: nextData,
          storageError: null,
          storageFailureKind: null,
          snapshotToken: snap.token,
          snapshotRaw: snap.raw,
        });
        setSelectedHash((prev) => {
          if (prev) {
            const exists = nextData.decisions.some((d) => {
              if (typeof d !== 'object' || d === null) return false;
              try {
                return decisionHash(d) === prev;
              } catch {
                return false;
              }
            });
            if (exists) return prev;
          }
          return safeFirstDecisionHash(nextData.decisions);
        });
      }

      if (reloadNotice) {
        setNotice({ tone: 'warn', text: reloadNotice });
      }
    },
    [clearTreasurerDrafts]
  );

  // Verify that this render's bound snapshot is still current against both any pending reload
  // and live localStorage (R4-3).
  function ensureFreshBeforeMutation(): StorageSnapshot | null {
    const check = checkRenderedSnapshotFresh(renderedSnapshot, latestKnownSnapshotRef.current);
    if (!check.ok) {
      applyLoadedSnapshot(check.snapshot, 'State changed in another tab — reloaded');
      return null;
    }
    return check.snapshot;
  }

  // Cross-tab synchronization via window 'storage' event.
  useEffect(() => {
    function handleStorageEvent(e: StorageEvent) {
      if (e.key !== null && e.key !== STORAGE_KEY) return;
      const current = readStorageSnapshot();
      if (
        current.raw !== latestKnownSnapshotRef.current.raw ||
        current.token !== latestKnownSnapshotRef.current.token
      ) {
        applyLoadedSnapshot(current, 'State changed in another tab — reloaded');
      }
    }
    window.addEventListener('storage', handleStorageEvent);
    return () => window.removeEventListener('storage', handleStorageEvent);
  }, [applyLoadedSnapshot]);

  // Always derive verification & payout state strictly from the journal and verify stored head.
  const journalVerify: JournalVerifyResult = useMemo(() => {
    if (storageError) {
      return { ok: false, errors: [storageError] };
    }
    const headCheck = verifyHeadMatchesJournal(data.journal, data.head);
    if (!headCheck.ok) {
      return { ok: false, errors: [headCheck.error] };
    }
    const res = verifyJournal(data.journal, data.decisions);
    if (!res.ok) return res;
    if (
      !res.head ||
      res.head.seq !== headCheck.head.seq ||
      res.head.hash !== headCheck.head.hash
    ) {
      return {
        ok: false,
        errors: [
          `Stored journal head mismatch: stored head seq ${headCheck.head.seq} (${shortHash(headCheck.head.hash)}) does not match verified last entry seq ${res.head?.seq ?? 'none'} (${res.head ? shortHash(res.head.hash) : 'none'}).`,
        ],
      };
    }
    return res;
  }, [data.journal, data.decisions, data.head, storageError]);

  const isCorrupt = !journalVerify.ok;
  const hasSemanticErrors = journalVerify.ok && journalVerify.errors.length > 0;
  const state = journalVerify.ok ? journalVerify.state : undefined;
  const verdict = state?.verdict;

  // Reset treasurer drafts whenever open request identity (decisionHash / uri) changes.
  const openRequestIdentity = state?.openRequest
    ? `${state.openRequest.decisionHash}:${state.openRequest.uri}`
    : '';
  const prevOpenRequestIdentityRef = useRef<string>(openRequestIdentity);
  useEffect(() => {
    if (prevOpenRequestIdentityRef.current !== openRequestIdentity) {
      prevOpenRequestIdentityRef.current = openRequestIdentity;
      clearTreasurerDrafts();
    }
  }, [openRequestIdentity, clearTreasurerDrafts]);

  const latestRules = useMemo(() => {
    if (isCorrupt) return DEMO_RULES;
    return getLatestRules(data.journal) ?? DEMO_RULES;
  }, [isCorrupt, data.journal]);

  const isDemoMode = useMemo(
    () => !isCorrupt && isDemoModeRules(latestRules),
    [isCorrupt, latestRules]
  );
  const hasMixedDemoKey = useMemo(
    () => !isCorrupt && !isDemoMode && hasAnyDemoPubkey(latestRules),
    [isCorrupt, isDemoMode, latestRules]
  );

  const startGrantGate = useMemo(() => canStartNewGrant(state?.status), [state?.status]);

  const currentRulesHash = useMemo(() => {
    if (isCorrupt) return '';
    if (verdict?.rulesHash) return verdict.rulesHash;
    try {
      return rulesHash(latestRules);
    } catch {
      return '';
    }
  }, [isCorrupt, verdict, latestRules]);

  const decisionEntries = useMemo(() => {
    if (isCorrupt) return [];
    const out: { decision: Decision; hash: Hex; index: number }[] = [];
    data.decisions.forEach((decision, idx) => {
      if (typeof decision !== 'object' || decision === null) return;
      try {
        out.push({ decision, hash: decisionHash(decision), index: idx });
      } catch {
        // skip non-hashable entries defensively
      }
    });
    return out;
  }, [isCorrupt, data.decisions]);

  const originalEntry = decisionEntries[0];
  const activeEntry =
    decisionEntries.find((d) => d.hash === selectedHash) ?? originalEntry;
  const approvedEntry = verdict?.approvedHash
    ? decisionEntries.find((d) => d.hash === verdict.approvedHash)
    : undefined;
  const openRequestEntry = state?.openRequest
    ? decisionEntries.find((d) => d.hash === state.openRequest?.decisionHash)
    : undefined;

  const milestoneId =
    originalEntry?.decision.milestoneId ??
    pendingMilestoneId ??
    latestRules.recusals[0]?.milestoneId ??
    'm1';
  const recusedSet = useMemo(() => {
    return new Set(
      latestRules.recusals
        .filter((r) => r.milestoneId === milestoneId)
        .map((r) => r.memberId)
    );
  }, [latestRules, milestoneId]);

  const memberNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of latestRules.members) {
      map.set(m.id, m.name);
    }
    return map;
  }, [latestRules]);

  const tallyByHash = useMemo(() => {
    const map = new Map<Hex, { counted: number; memberIds: string[] }>();
    if (verdict) {
      for (const t of verdict.tallies) {
        map.set(t.decisionHash, { counted: t.counted, memberIds: t.memberIds });
      }
    }
    return map;
  }, [verdict]);

  const isViewingModified =
    Boolean(activeEntry && originalEntry && activeEntry.hash !== originalEntry.hash);

  // Compare selected decision hash against the APPROVED decision hash (not original).
  const isSelectedDifferentFromApproved =
    Boolean(approvedEntry && activeEntry && activeEntry.hash !== approvedEntry.hash);

  const activeDiffs = useMemo(() => {
    if (isCorrupt || !isViewingModified || !originalEntry || !activeEntry) return [];
    return diffDecisions(originalEntry.decision, activeEntry.decision);
  }, [isCorrupt, isViewingModified, originalEntry, activeEntry]);

  const endorsements = useMemo(() => {
    if (isCorrupt) return null;
    try {
      return getCurrentPeriodEndorsements(data.journal, latestRules);
    } catch {
      return null;
    }
  }, [isCorrupt, data.journal, latestRules]);

  const isRulesPending = state?.status === 'rules-pending';

  // Verdict text required by the demo script & spec
  const verdictDisplay = useMemo(
    () =>
      formatVerdictDisplay(verdict, {
        status: state?.status,
        endorsedCount: endorsements?.endorsedCount,
        threshold: endorsements?.threshold,
      }),
    [verdict, state?.status, endorsements?.endorsedCount, endorsements?.threshold]
  );

  // Reconcile the open request (when present)
  const openReconcile = useMemo(() => {
    if (isCorrupt || !state?.openRequest || !openRequestEntry) return null;
    return reconcile(state.openRequest.uri, openRequestEntry.decision);
  }, [isCorrupt, state?.openRequest, openRequestEntry]);

  const activePaymentMemo = useMemo(() => {
    if (isCorrupt) return null;
    const target = openRequestEntry ?? approvedEntry;
    if (!target) return null;
    try {
      return paymentMemo(target.decision);
    } catch {
      return null;
    }
  }, [isCorrupt, openRequestEntry, approvedEntry]);

  // Target decision for Section 3 (Verify memo)
  const verifyMemoTarget = approvedEntry ?? openRequestEntry ?? activeEntry;
  const walletMemoPlaceholder = useMemo(
    () =>
      buildMemoPlaceholder({
        targetDecision: verifyMemoTarget?.decision,
        grantId: latestRules.grantId,
        milestoneId,
        fallbackText: activeEntry?.decision.memo,
      }),
    [verifyMemoTarget, latestRules.grantId, milestoneId, activeEntry]
  );
  const walletMemoResult = useMemo(() => {
    if (isCorrupt || !verifyMemoTarget || walletMemoInput.trim().length === 0) return null;
    return checkWalletMemo(walletMemoInput, verifyMemoTarget.decision);
  }, [isCorrupt, walletMemoInput, verifyMemoTarget]);

  const signGate = useMemo(
    () =>
      canSignSelectedDecision({
        journalOk: journalVerify.ok,
        allowed: state?.allowed,
        decision: activeEntry?.decision,
        currentRulesHash,
      }),
    [journalVerify.ok, state?.allowed, activeEntry?.decision, currentRulesHash]
  );
  const endorseGate = useMemo(
    () =>
      canEndorseCurrentRules({
        journalOk: journalVerify.ok,
        allowed: state?.allowed,
        currentRulesHash,
      }),
    [journalVerify.ok, state?.allowed, currentRulesHash]
  );
  const canEndorseRules = endorseGate.ok;
  const canApprove = signGate.ok;
  const canExternalApprove =
    journalVerify.ok && Boolean(state?.allowed.includes('approve')) && Boolean(currentRulesHash);
  const canExternalSignature = canExternalApprove || canEndorseRules;
  const recusalGate = useMemo(
    () =>
      canDeclareRecusal({
        journalOk: journalVerify.ok,
        status: state?.status,
        journal: data.journal,
        currentRules: latestRules,
        milestoneId,
      }),
    [journalVerify.ok, state?.status, data.journal, latestRules, milestoneId]
  );
  const effectiveRecusalMemberId = recusalGate.ok
    ? recusalGate.eligibleForRecusal.some((m) => m.id === recusalMemberId)
      ? recusalMemberId
      : (recusalGate.eligibleForRecusal[0]?.id ?? '')
    : '';
  const activeRulesMismatch = Boolean(
    activeEntry && currentRulesHash && activeEntry.decision.rulesHash !== currentRulesHash
  );
  const canEditCopy =
    journalVerify.ok &&
    Boolean(originalEntry) &&
    Boolean(currentRulesHash) &&
    state?.status !== 'closed' &&
    state?.status !== 'request-open' &&
    state?.status !== 'sent-claimed';
  const canOpenRequest =
    journalVerify.ok &&
    journalVerify.errors.length === 0 &&
    verdict?.status === 'approved' &&
    Boolean(state?.allowed.includes('open-request')) &&
    Boolean(approvedEntry);
  const canShowOpenRequestVisual = canDisplayOpenRequest({
    openedInThisSession,
    status: state?.status,
    openRequest: state?.openRequest,
    openRequestDecision: openRequestEntry?.decision,
    openReconcile,
  });

  const effectiveOwnKeyMemberId = latestRules.members.some((m) => m.id === ownKeyMemberId)
    ? ownKeyMemberId
    : (latestRules.members[0]?.id ?? '');

  const ownKeyInspection = useMemo(() => {
    if (isCorrupt || ownKeySecretInput.trim().length === 0) return null;
    return inspectOwnKey({
      rawInput: ownKeySecretInput,
      selectedMemberId: ownKeyMode === 'hex' ? effectiveOwnKeyMemberId : undefined,
      currentRules: latestRules,
    });
  }, [isCorrupt, ownKeySecretInput, ownKeyMode, effectiveOwnKeyMemberId, latestRules]);

  const needsFirstDecision =
    journalVerify.ok && decisionEntries.length === 0 && Boolean(currentRulesHash);

  const newDecisionTazPreview = useMemo(() => {
    if (!needsFirstDecision || newDecisionAmountTaz.trim().length === 0) return null;
    return tazToZat(newDecisionAmountTaz);
  }, [needsFirstDecision, newDecisionAmountTaz]);

  const newDecisionMemoBytes = useMemo(() => {
    if (!needsFirstDecision) return 0;
    return estimatePaymentMemoBytes(
      latestRules.grantId,
      newDecisionMilestoneId.trim() || milestoneId,
      newDecisionMemo
    );
  }, [needsFirstDecision, latestRules.grantId, newDecisionMilestoneId, milestoneId, newDecisionMemo]);

  const newDecisionMemoPii = useMemo(
    () =>
      needsFirstDecision
        ? detectMemoPii(newDecisionMemo)
        : { hasWarning: false, kinds: [], message: null },
    [needsFirstDecision, newDecisionMemo]
  );

  // Close pending edit form whenever editing becomes disallowed.
  useEffect(() => {
    if (!canEditCopy && editingCopy) {
      setEditingCopy(false);
      setEditErrors([]);
    }
  }, [canEditCopy, editingCopy]);

  // Close new-grant wizard if an open request appears.
  useEffect(() => {
    if (!startGrantGate.ok && (confirmNewGrant || creatingGrant)) {
      setConfirmNewGrant(false);
      setCreatingGrant(false);
    }
  }, [startGrantGate.ok, confirmNewGrant, creatingGrant]);

  // Live memo byte length & non-blocking PII warning for Edit a copy form
  const draftMemoBytes = useMemo(() => {
    if (!editingCopy || !canEditCopy || !originalEntry) return 0;
    return estimatePaymentMemoBytes(
      originalEntry.decision.grantId,
      originalEntry.decision.milestoneId,
      draftMemo
    );
  }, [editingCopy, canEditCopy, originalEntry, draftMemo]);

  const draftMemoPii = useMemo(
    () =>
      editingCopy && canEditCopy
        ? detectMemoPii(draftMemo)
        : { hasWarning: false, kinds: [], message: null },
    [editingCopy, canEditCopy, draftMemo]
  );

  const approvalPeriodCounts = useMemo(() => {
    if (isCorrupt) {
      return {
        latestRulesSeq: -1,
        currentPeriodApprovals: 0,
        earlierPeriodApprovals: 0,
        totalApprovals: 0,
      };
    }
    return countApprovalsByRulesPeriod(data.journal);
  }, [isCorrupt, data.journal]);

  const badge = payoutBadgeInfo(
    journalVerify.ok,
    state?.status,
    openedInThisSession,
    verdict?.status
  );

  function copyText(text: string, key: string) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        setCopiedKey(key);
        window.setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? null : prev));
        }, 1600);
      });
    }
  }

  // Single persist path for every mutation (including import & reset):
  // binds journal data and expected raw to this render's snapshot (R4-3) and
  // re-checks freshness immediately before localStorage.setItem (R3-5).
  function persistMutation(
    nextData: StoredData,
    options?: { suppressNotice?: boolean }
  ): { ok: true } | { ok: false; conflict: true } | { ok: false; conflict: false; error: string } {
    const res = commitSnapshotMutation({
      rendered: renderedSnapshot,
      latestKnown: latestKnownSnapshotRef.current,
      nextData,
    });
    if (!res.ok) {
      if (res.conflict) {
        applyLoadedSnapshot(res.snapshot, 'State changed in another tab — reloaded');
        return { ok: false, conflict: true };
      }
      if (!options?.suppressNotice) {
        setNotice({ tone: 'error', text: res.error });
      }
      return { ok: false, conflict: false, error: res.error };
    }

    latestKnownSnapshotRef.current = { token: res.token, raw: res.raw };
    setViewState({
      data: nextData,
      storageError: null,
      storageFailureKind: null,
      snapshotToken: res.token,
      snapshotRaw: res.raw,
    });
    return { ok: true };
  }

  // --- Committee actions ---
  function handleEndorseRulesDemo(memberId: string) {
    setNotice(null);
    setTreasurerError(null);
    if (!ensureFreshBeforeMutation()) return;

    const result = applyDemoRulesEndorsement({
      memberId,
      isDemoMode,
      keyFixture: DEMO_KEYS[memberId],
      journalOk: journalVerify.ok,
      allowed: state?.allowed,
      currentRules: latestRules,
      currentRulesHash,
      data,
      at: new Date().toISOString(),
    });
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.reason });
      return;
    }

    const saved = persistMutation(result.nextData, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setNotice({
          tone: 'error',
          text: `Storage write failed — rules endorsement NOT saved. ${saved.error}`,
        });
      }
      return;
    }

    const becameVoting = result.verify.state?.status === 'voting';
    setNotice({
      tone: becameVoting ? 'success' : 'info',
      text: becameVoting
        ? `Rules endorsed by ${result.member.name} (${result.member.id}). Threshold reached — committee voting is now open.`
        : `Rules endorsed by ${result.member.name} (${result.member.id}).`,
    });
  }

  function handleSign(memberId: string) {
    setNotice(null);
    setTreasurerError(null);
    if (!isDemoMode) {
      setNotice({
        tone: 'error',
        text: 'DEMO signing is disabled outside demo mode. Use "Sign with my key" or "Add external approval".',
      });
      return;
    }
    if (!signGate.ok || !activeEntry) {
      if (activeRulesMismatch) {
        setNotice({ tone: 'error', text: signGate.ok ? '' : signGate.reason });
      }
      return;
    }
    if (!ensureFreshBeforeMutation()) return;

    const member = latestRules.members.find((m) => m.id === memberId);
    const keyFixture = DEMO_KEYS[memberId];
    const keyCheck = checkMemberDemoKeyMatch(member, keyFixture);
    if (!keyCheck.ok || !keyFixture) {
      setNotice({
        tone: 'error',
        text: keyCheck.ok ? `No DEMO key loaded for member "${memberId}".` : keyCheck.reason,
      });
      return;
    }
    try {
      const approval = signDecision(activeEntry.hash, memberId, hexToBytes(keyFixture.secretKey));
      if (!verifyApproval(approval, latestRules)) {
        setNotice({
          tone: 'error',
          text: `Refused to sign: generated signature did not verify against registered key for "${memberId}".`,
        });
        return;
      }
      const nextJournal = appendEntry(
        data.journal,
        'approval',
        approval,
        new Date().toISOString()
      );
      const check = verifyJournal(nextJournal, data.decisions);
      if (!check.ok) {
        setNotice({ tone: 'error', text: `Approval rejected: ${check.errors.join('; ')}` });
        return;
      }
      const head = computeJournalHead(nextJournal);
      persistMutation({ journal: nextJournal, decisions: data.decisions, head });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: `Failed to sign: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  function handleForgetOwnKey() {
    setOwnKeySecretInput('');
    setOwnKeyError(null);
    setOwnKeySuccess(null);
  }

  function handleSignWithOwnKey(e: FormEvent) {
    e.preventDefault();
    setOwnKeyError(null);
    setOwnKeySuccess(null);
    setNotice(null);
    setTreasurerError(null);
    if (!ensureFreshBeforeMutation()) return;

    if (isRulesPending) {
      const result = applyOwnKeyRulesEndorsement({
        rawInput: ownKeySecretInput,
        selectedMemberId: ownKeyMode === 'hex' ? effectiveOwnKeyMemberId : undefined,
        journalOk: journalVerify.ok,
        allowed: state?.allowed,
        currentRules: latestRules,
        currentRulesHash,
        data,
        at: new Date().toISOString(),
      });
      if (!result.ok) {
        setOwnKeyError(result.reason);
        return;
      }

      const saved = persistMutation(result.nextData, { suppressNotice: true });
      if (!saved.ok) {
        if (!saved.conflict) {
          setOwnKeyError(`Storage write failed — rules endorsement NOT saved. ${saved.error}`);
        }
        return;
      }

      setOwnKeySuccess({
        kind: 'rules-signature',
        memberName: result.member.name,
        memberId: result.member.id,
        pubkey: result.member.pubkey,
        rulesHash: result.signature.rulesHash,
      });
      return;
    }

    const result = applyOwnKeyApproval({
      rawInput: ownKeySecretInput,
      selectedMemberId: ownKeyMode === 'hex' ? effectiveOwnKeyMemberId : undefined,
      journalOk: journalVerify.ok,
      allowed: state?.allowed,
      currentRules: latestRules,
      currentRulesHash,
      decision: activeEntry?.decision,
      data,
      at: new Date().toISOString(),
    });
    if (!result.ok) {
      setOwnKeyError(result.reason);
      return;
    }

    const saved = persistMutation(result.nextData, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setOwnKeyError(`Storage write failed — approval NOT saved. ${saved.error}`);
      }
      return;
    }

    setOwnKeySuccess({
      kind: 'approval',
      memberName: result.member.name,
      memberId: result.member.id,
      pubkey: result.member.pubkey,
      decisionHash: result.decisionHash,
      isRecused: result.isRecused,
    });
  }

  // --- Start a new grant & New decision actions ---
  function handleOpenNewGrantForm() {
    setNotice(null);
    if (!startGrantGate.ok) {
      setConfirmNewGrant(false);
      setNotice({ tone: 'error', text: startGrantGate.reason });
      return;
    }
    setConfirmNewGrant(false);
    setConfirmReset(false);
    setGrantIdInput('');
    setGrantMilestoneIdInput('m1');
    setGrantThresholdInput('2');
    setGrantMembers(emptyGrantMembers());
    setGrantRecusals([]);
    setGrantFormErrors([]);
    setCreatingGrant(true);
  }

  function handleAddGrantMemberRow() {
    setGrantMembers((prev) => {
      if (prev.length >= MAX_GRANT_MEMBERS) return prev;
      return [...prev, { id: '', name: '', pubkey: '' }];
    });
  }

  function handleRemoveGrantMemberRow(index: number) {
    setGrantMembers((prev) => {
      if (prev.length <= MIN_GRANT_MEMBERS) return prev;
      const removedId = prev[index]?.id.trim();
      const next = prev.filter((_, i) => i !== index);
      if (removedId) {
        setGrantRecusals((recs) => recs.filter((r) => r.memberId.trim() !== removedId));
      }
      const parsedThreshold = Number(grantThresholdInput);
      if (Number.isSafeInteger(parsedThreshold) && parsedThreshold > next.length) {
        setGrantThresholdInput(String(next.length));
      }
      return next;
    });
  }

  function handleUpdateGrantMember(
    index: number,
    field: keyof NewGrantMemberInput,
    value: string
  ) {
    setGrantMembers((prev) =>
      prev.map((row, i) => (i === index ? { ...row, [field]: value } : row))
    );
  }

  function handleAddGrantRecusalRow() {
    const firstMemberId =
      grantMembers.map((m) => m.id.trim()).find((id) => id.length > 0) ?? '';
    setGrantRecusals((prev) => [
      ...prev,
      { milestoneId: grantMilestoneIdInput.trim() || 'm1', memberId: firstMemberId },
    ]);
  }

  function handleRemoveGrantRecusalRow(index: number) {
    setGrantRecusals((prev) => prev.filter((_, i) => i !== index));
  }

  function handleUpdateGrantRecusal(
    index: number,
    field: keyof NewGrantRecusalInput,
    value: string
  ) {
    setGrantRecusals((prev) =>
      prev.map((row, i) => (i === index ? { ...row, [field]: value } : row))
    );
  }

  function handleCreateNewGrant(e: FormEvent) {
    e.preventDefault();
    setGrantFormErrors([]);
    setNotice(null);
    setTreasurerError(null);
    if (!startGrantGate.ok) {
      setGrantFormErrors([startGrantGate.reason]);
      return;
    }
    if (!ensureFreshBeforeMutation()) return;

    const thresholdNum = Number(grantThresholdInput);
    const result = createNewGrantData(
      {
        grantId: grantIdInput,
        milestoneId: grantMilestoneIdInput,
        members: grantMembers,
        threshold: thresholdNum,
        recusals: grantRecusals,
      },
      new Date().toISOString(),
      state?.status
    );
    if (!result.ok) {
      setGrantFormErrors(result.errors);
      return;
    }

    const saved = persistMutation(result.data, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setGrantFormErrors([`Storage write failed — grant NOT created. ${saved.error}`]);
      }
      return;
    }

    setCreatingGrant(false);
    setConfirmNewGrant(false);
    setGrantFormErrors([]);
    setPendingMilestoneId(result.milestoneId);
    setSelectedHash('');
    setOpenedInThisSession(false);
    setEditingCopy(false);
    setEditErrors([]);
    setNewDecisionMilestoneId(result.milestoneId);
    setNewDecisionRecipient('');
    setNewDecisionAmountTaz('');
    setNewDecisionMemo('');
    setNewDecisionErrors([]);
    setExternalApprovalText('');
    setExternalApprovalError(null);
    setExternalApprovalSuccess(null);
    handleForgetOwnKey();
    setRecusalMemberId('');
    setRecusalError(null);
    clearTreasurerDrafts();
    setWalletMemoInput('');
    setNotice({
      tone: 'success',
      text: `Started grant "${result.rules.grantId}" (rulesHash ${shortHash(result.rulesHash)}). Rules await committee signatures (${result.rules.threshold} of ${result.rules.members.length}) before voting; add the first decision below.`,
    });
  }

  function handleCreateFirstDecision(e: FormEvent) {
    e.preventDefault();
    setNewDecisionErrors([]);
    setNotice(null);
    setTreasurerError(null);
    if (!ensureFreshBeforeMutation()) return;

    const result = applyAddFirstDecision({
      journalOk: journalVerify.ok,
      rules: latestRules,
      currentRulesHash,
      milestoneId: newDecisionMilestoneId.trim() || milestoneId,
      recipient: newDecisionRecipient,
      amountTaz: newDecisionAmountTaz,
      memo: newDecisionMemo,
      data,
    });
    if (!result.ok) {
      setNewDecisionErrors(result.errors);
      return;
    }

    const saved = persistMutation(result.nextData, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setNewDecisionErrors([`Storage write failed — decision NOT saved. ${saved.error}`]);
      }
      return;
    }

    setSelectedHash(result.decisionHash);
    setPendingMilestoneId(null);
    setNewDecisionRecipient('');
    setNewDecisionAmountTaz('');
    setNewDecisionMemo('');
    setNewDecisionErrors([]);
    setNotice({
      tone: 'success',
      text:
        result.verify.state?.status === 'rules-pending'
          ? `Created first decision ${shortHash(result.decisionHash)} (${result.decision.amountZat} zat). Committee members must endorse the rules before approvals count.`
          : `Created first decision ${shortHash(result.decisionHash)} (${result.decision.amountZat} zat). Committee members can now sign.`,
    });
  }

  function handleStartEditCopy() {
    if (!canEditCopy || !originalEntry) return;
    setDraftRecipient(originalEntry.decision.recipient);
    setDraftAmountZat(originalEntry.decision.amountZat);
    setDraftMemo(originalEntry.decision.memo);
    setEditErrors([]);
    setEditingCopy(true);
  }

  function handleSaveCopy(e: FormEvent) {
    e.preventDefault();
    if (!canEditCopy || !originalEntry || !currentRulesHash) return;
    if (!ensureFreshBeforeMutation()) return;

    // Bind new copies to the current rulesHash (R3-7).
    const candidate: Decision = buildCopyDecision(originalEntry.decision, currentRulesHash, {
      recipient: draftRecipient.trim(),
      amountZat: draftAmountZat.trim(),
      memo: draftMemo,
    });
    const checked = validateDecision(candidate, latestRules);
    if (!checked.ok) {
      setEditErrors(checked.errors);
      return;
    }
    const nextHash = decisionHash(checked.value);
    const alreadyExists = decisionEntries.some((d) => d.hash === nextHash);
    if (alreadyExists) {
      setSelectedHash(nextHash);
      setEditingCopy(false);
      setEditErrors([]);
      return;
    }
    const nextDecisions = [...data.decisions, checked.value];
    const saved = persistMutation({
      journal: data.journal,
      decisions: nextDecisions,
      head: data.head,
    });
    if (saved.ok) {
      setSelectedHash(nextHash);
      setEditingCopy(false);
      setEditErrors([]);
    }
  }

  function handleAddExternalApproval(e: FormEvent) {
    e.preventDefault();
    setExternalApprovalError(null);
    setExternalApprovalSuccess(null);
    setNotice(null);
    setTreasurerError(null);
    if (!ensureFreshBeforeMutation()) return;

    const result = applyExternalSignature({
      rawText: externalApprovalText,
      journalOk: journalVerify.ok,
      allowed: state?.allowed,
      currentRules: latestRules,
      currentRulesHash,
      data,
      at: new Date().toISOString(),
    });
    if (!result.ok) {
      setExternalApprovalError(result.reason);
      return;
    }

    const saved = persistMutation(result.nextData, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setExternalApprovalError(
          `Storage write failed — ${
            result.kind === 'rules-signature' ? 'rules endorsement' : 'approval'
          } NOT saved. ${saved.error}`
        );
      }
      return;
    }

    setExternalApprovalText('');
    if (result.kind === 'rules-signature') {
      setExternalApprovalSuccess({
        kind: 'rules-signature',
        memberName: result.member.name,
        memberId: result.member.id,
        pubkey: result.member.pubkey,
        rulesHash: result.signature.rulesHash,
      });
    } else {
      setExternalApprovalSuccess({
        kind: 'approval',
        memberName: result.member.name,
        memberId: result.member.id,
        pubkey: result.member.pubkey,
        decisionHash: result.approval.decisionHash,
        isRecused: result.isRecused,
      });
    }
  }

  function handleDeclareRecusal(e: FormEvent) {
    e.preventDefault();
    setRecusalError(null);
    setNotice(null);
    setTreasurerError(null);
    if (!ensureFreshBeforeMutation()) return;

    const targetMemberId = effectiveRecusalMemberId;
    if (!targetMemberId) {
      setRecusalError('Select a committee member to recuse.');
      return;
    }

    const result = applyDeclareRecusal({
      journalOk: journalVerify.ok,
      status: state?.status,
      currentRules: latestRules,
      memberId: targetMemberId,
      milestoneId,
      data,
      at: new Date().toISOString(),
    });
    if (!result.ok) {
      setRecusalError(result.reason);
      return;
    }

    const saved = persistMutation(result.nextData, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setRecusalError(`Storage write failed — recusal NOT saved. ${saved.error}`);
      }
      return;
    }

    setExternalApprovalSuccess(null);
    setExternalApprovalError(null);
    setOwnKeySuccess(null);
    setEditingCopy(false);
    setEditErrors([]);
    const memberLabel = memberNameById.get(targetMemberId) ?? targetMemberId;
    const isUnreachable = result.verify.state?.verdict.status === 'unreachable';
    setNotice({
      tone: isUnreachable ? 'warn' : 'info',
      text: formatRecusalNotice({
        memberLabel,
        milestoneId,
        rulesHash: result.rulesHash,
        threshold: result.rules.threshold,
        unreachable: isUnreachable,
      }),
    });
  }

  // --- Treasurer actions ---
  function handleOpenPaymentRequest() {
    setTreasurerError(null);
    setNotice(null);
    if (!canOpenRequest || !approvedEntry) return;
    if (!ensureFreshBeforeMutation()) return;

    try {
      const uri = buildRequest(approvedEntry.decision);
      // Require independent ZIP-321 reconciliation to pass with zero issues BEFORE writing (R3-6).
      const recCheck = checkOpenRequestReconcile(uri, approvedEntry.decision);
      if (!recCheck.ok) {
        setTreasurerError(recCheck.error);
        return;
      }

      const nextJournal = appendEntry(
        data.journal,
        'request-opened',
        { decisionHash: approvedEntry.hash, uri },
        new Date().toISOString()
      );
      const check = verifyJournal(nextJournal, data.decisions);
      if (!check.ok || check.state?.status !== 'request-open' || check.errors.length > 0) {
        setTreasurerError(
          `Refused to open payment request: ${
            check.errors.length > 0
              ? check.errors.join('; ')
              : `unexpected status ${check.state?.status ?? 'none'}`
          }`
        );
        return;
      }
      const head = computeJournalHead(nextJournal);
      // Persist FIRST via single persist path — only show link/QR after write succeeds (ARCHITECTURE.md §5).
      const saved = persistMutation(
        { journal: nextJournal, decisions: data.decisions, head },
        { suppressNotice: true }
      );
      if (!saved.ok) {
        if (!saved.conflict) {
          setTreasurerError(`Storage write failed — payment request NOT shown. ${saved.error}`);
        }
        return;
      }
      setEditingCopy(false);
      setEditErrors([]);
      clearTreasurerDrafts();
      setOpenedInThisSession(true);
    } catch (err) {
      setTreasurerError(
        `Failed to build payment request: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  function handleClaimPaid(e: FormEvent) {
    e.preventDefault();
    setTreasurerError(null);
    setTxidError(null);
    if (!journalVerify.ok || !state?.allowed.includes('claim-paid')) return;
    if (!ensureFreshBeforeMutation()) return;

    const checkedTxid = validateTxidInput(txidInput, isDemoTxid);
    if (!checkedTxid.ok) {
      setTxidError(checkedTxid.error);
      return;
    }
    try {
      const nextJournal = appendEntry(
        data.journal,
        'paid-claimed',
        { txid: checkedTxid.txid, demo: checkedTxid.demo },
        new Date().toISOString()
      );
      const check = verifyJournal(nextJournal, data.decisions);
      if (!check.ok || check.errors.length > 0) {
        setTxidError(`Cannot record payment: ${check.errors.join('; ')}`);
        return;
      }
      const head = computeJournalHead(nextJournal);
      const saved = persistMutation({ journal: nextJournal, decisions: data.decisions, head });
      if (saved.ok) {
        clearTreasurerDrafts();
        setOpenedInThisSession(false);
      }
    } catch (err) {
      setTxidError(
        `Failed to record paid-claimed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  function handleCancelRequest(e: FormEvent) {
    e.preventDefault();
    setTreasurerError(null);
    if (!journalVerify.ok || !state?.allowed.includes('cancel')) return;
    if (!ensureFreshBeforeMutation()) return;

    const reason = cancelReason.trim();
    if (reason.length === 0) {
      setTreasurerError('Provide a reason to cancel the open payment request.');
      return;
    }
    try {
      const nextJournal = appendEntry(
        data.journal,
        'cancelled',
        { reason },
        new Date().toISOString()
      );
      const check = verifyJournal(nextJournal, data.decisions);
      if (!check.ok || check.errors.length > 0) {
        setTreasurerError(`Cannot cancel request: ${check.errors.join('; ')}`);
        return;
      }
      const head = computeJournalHead(nextJournal);
      const saved = persistMutation({ journal: nextJournal, decisions: data.decisions, head });
      if (saved.ok) {
        clearTreasurerDrafts();
        setOpenedInThisSession(false);
      }
    } catch (err) {
      setTreasurerError(
        `Failed to cancel request: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  function handleCloseMilestone() {
    setTreasurerError(null);
    if (!journalVerify.ok || !state?.allowed.includes('close')) return;
    if (!ensureFreshBeforeMutation()) return;

    try {
      const nextJournal = appendEntry(
        data.journal,
        'closed',
        {},
        new Date().toISOString()
      );
      const check = verifyJournal(nextJournal, data.decisions);
      if (!check.ok || check.errors.length > 0) {
        setTreasurerError(`Cannot close milestone: ${check.errors.join('; ')}`);
        return;
      }
      const head = computeJournalHead(nextJournal);
      const saved = persistMutation({ journal: nextJournal, decisions: data.decisions, head });
      if (saved.ok) {
        setEditingCopy(false);
        setEditErrors([]);
        clearTreasurerDrafts();
        setOpenedInThisSession(false);
      }
    } catch (err) {
      setTreasurerError(
        `Failed to close milestone: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // --- Bundle actions ---
  function handleExportBundle() {
    setNotice(null);
    if (!journalVerify.ok) return;
    if (!ensureFreshBeforeMutation()) return;
    try {
      const built = buildVerifiedExportBundle(data);
      if (!built.ok) {
        setNotice({ tone: 'error', text: built.error });
        return;
      }
      const bundle = built.bundle;
      const json = JSON.stringify(bundle, null, 2) + '\n';
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bundle-${latestRules.grantId}-${milestoneId}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice({
        tone: 'success',
        text: `Exported bundle-${latestRules.grantId}-${milestoneId}.json (head seq ${bundle.head.seq}, ${shortHash(bundle.head.hash)}).`,
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: `Export failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  async function handleImportBundle(e: ChangeEvent<HTMLInputElement>) {
    setNotice(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    let buffer: ArrayBuffer;
    try {
      buffer = await file.arrayBuffer();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: `Failed to read ${file.name}: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    // Strict UTF-8 decoding with fatal=true (R3-8).
    const decoded = decodeUtf8Strict(buffer);
    if (!decoded.ok) {
      setNotice({
        tone: 'error',
        text: `Import rejected (${file.name}): ${decoded.error}`,
      });
      return;
    }
    const text = decoded.text;

    // Re-check rendered snapshot freshness synchronously AFTER awaiting file read (R4-3).
    const freshSnap = ensureFreshBeforeMutation();
    if (!freshSnap) return;

    try {
      const verified = verifyBundle(text);
      if (verified.code === 2) {
        setNotice({
          tone: 'error',
          text: `Import rejected (corrupt bundle, code 2): ${verified.reasons.join('; ')}`,
        });
        return;
      }

      const parsed = parseStrictJson(text) as Bundle;
      const importHeadCheck = verifyHeadMatchesJournal(parsed.journal, parsed.head);
      if (!importHeadCheck.ok) {
        setNotice({
          tone: 'error',
          text: `Import rejected: ${importHeadCheck.error}`,
        });
        return;
      }
      const importCheck = verifyJournal(parsed.journal, parsed.decisions);
      if (!importCheck.ok) {
        setNotice({
          tone: 'error',
          text: `Import rejected: ${importCheck.errors.join('; ')}`,
        });
        return;
      }

      // Enforce local-journal import policy against freshly read storage (R3-3).
      if (!freshSnap.load.ok) {
        setNotice({
          tone: 'error',
          text: 'Import refused: local storage is corrupt; use Reset demo first.',
        });
        return;
      }
      const localData = freshSnap.load.data;
      const localVerify = verifyJournal(localData.journal, localData.decisions);
      if (!localVerify.ok || !localVerify.state) {
        setNotice({
          tone: 'error',
          text: 'Import refused: local journal is corrupt; use Reset demo first.',
        });
        return;
      }

      const importedData: StoredData = {
        journal: parsed.journal,
        decisions: parsed.decisions,
        head: importHeadCheck.head,
      };
      const policy = checkImportPolicy(localData, localVerify.state.status, importedData);
      if (!policy.ok) {
        setNotice({ tone: 'error', text: policy.reason });
        return;
      }

      // Persist through the single compare-and-set path (re-checks freshness right before write, R3-5/R4-3).
      const saved = persistMutation(importedData);
      if (!saved.ok) return;

      setOpenedInThisSession(false);
      setEditingCopy(false);
      setEditErrors([]);
      setConfirmNewGrant(false);
      setCreatingGrant(false);
      setPendingMilestoneId(null);
      setNewDecisionErrors([]);
      handleForgetOwnKey();
      clearTreasurerDrafts();
      setSelectedHash(safeFirstDecisionHash(importedData.decisions));

      if (verified.code === 0) {
        setNotice({
          tone: 'success',
          text: `Imported ${file.name} (code 0: ${verified.kind}).`,
        });
      } else {
        setNotice({
          tone: 'warn',
          text: `Imported ${file.name} (code 1 — structurally intact, verification warnings: ${verified.reasons.join('; ')}).`,
        });
      }
    } catch (err) {
      setNotice({
        tone: 'error',
        text: `Import failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  function handleConfirmReset() {
    if (!ensureFreshBeforeMutation()) return;
    const fresh = createInitialDemoData();
    // Replace via single persist path and update UI ONLY after storage write succeeds.
    const saved = persistMutation(fresh, { suppressNotice: true });
    if (!saved.ok) {
      setConfirmReset(false);
      if (!saved.conflict) {
        setNotice({ tone: 'error', text: `Reset failed: ${saved.error}` });
      }
      return;
    }
    setSelectedHash(safeFirstDecisionHash(fresh.decisions));
    setOpenedInThisSession(false);
    setConfirmReset(false);
    setConfirmNewGrant(false);
    setCreatingGrant(false);
    setPendingMilestoneId(null);
    setGrantFormErrors([]);
    setNewDecisionErrors([]);
    setEditingCopy(false);
    setEditErrors([]);
    setExternalApprovalText('');
    setExternalApprovalError(null);
    setExternalApprovalSuccess(null);
    handleForgetOwnKey();
    setRecusalMemberId('');
    setRecusalError(null);
    clearTreasurerDrafts();
    setWalletMemoInput('');
    setNotice({
      tone: 'info',
      text: 'Demo journal reset with committee-endorsed demo rules (3 endorsements, status: Voting).',
    });
  }

  // Build reconcile checklist items
  const reconcileChecks = useMemo(() => {
    if (!openReconcile) return [];
    const has = (...codes: ReconcileProblem[]) =>
      codes.some((c) => openReconcile.problems.includes(c));
    return [
      {
        label: 'ZIP-321 single payment & strict parameters',
        ok: !has('uri-invalid', 'payment-count', 'extra-param'),
      },
      { label: 'Network (testnet)', ok: !has('network') },
      { label: 'Orchard receiver', ok: !has('no-orchard') },
      { label: 'Recipient matches approved decision', ok: !has('recipient') },
      { label: 'Amount matches approved decision (exact zat)', ok: !has('amount') },
      {
        label: 'Memo matches decision fingerprint & text',
        ok: !has('memo', 'memo-missing', 'memo-too-long'),
      },
    ];
  }, [openReconcile]);

  function handleDownloadRawBackup() {
    setNotice(null);
    const backup = buildRawBackupFile(snapshotRaw, storageFailureKind);
    if (!backup) {
      setNotice({ tone: 'error', text: 'No raw localStorage payload is available to back up.' });
      return;
    }
    try {
      const blob = new Blob([backup.content], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = backup.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice({
        tone: 'info',
        text: `Backup download requested (${backup.filename}). Check that the file was saved before resetting; stored data was not modified and no journal head was manufactured.`,
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: `Raw backup download failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  // SAFE RECOVERY VIEW for structurally corrupt or legacy (no-head) storage/journal
  if (isCorrupt) {
    const isLegacyStorage = storageFailureKind === 'legacy-no-head';
    const rawBackupAvailable = snapshotRaw !== null;
    return (
      <div className="app-shell">
        <header className="top-header">
          <div className="header-brand">
            <div className="brand-row">
              <h1>ZGrant Guard</h1>
              <span className="pill pill-info">TESTNET</span>
            </div>
            <div className="meta-row">
              <span className="meta-item">
                <span className="meta-label">Storage</span>
                <code className="mono">{STORAGE_KEY}</code>
              </span>
            </div>
          </div>

          <div className="header-right">
            <div className="status-cluster">
              <span
                className={`status-badge ${isLegacyStorage ? 'tone-warn' : 'tone-danger'}`}
                data-testid="header-status"
              >
                {isLegacyStorage ? 'Legacy storage (no head)' : 'Corrupt journal'}
              </span>
            </div>

            <div className="bundle-actions">
              <button type="button" className="btn btn-secondary" disabled>
                Export bundle.json
              </button>
              <button type="button" className="btn btn-secondary" disabled>
                Import bundle.json
              </button>
              {!confirmReset ? (
                <button
                  type="button"
                  className="btn btn-ghost-danger"
                  onClick={() => setConfirmReset(true)}
                >
                  Reset demo
                </button>
              ) : (
                <div className="inline-confirm" role="group" aria-label="Confirm reset demo">
                  <span className="confirm-prompt">Clear local journal?</span>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={handleConfirmReset}
                  >
                    Confirm reset
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setConfirmReset(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <div className="banner banner-danger" role="alert">
          <strong>
            {isLegacyStorage
              ? 'Legacy pre-upgrade storage (missing saved journal head) — all actions disabled'
              : 'Journal integrity failure (verifyJournal ok=false) — all actions disabled'}
          </strong>
          <ul className="error-list">
            {journalVerify.errors.map((err, i) => (
              <li key={i}>{err}</li>
            ))}
          </ul>
        </div>

        {notice && (
          <div className={`banner banner-${notice.tone}`} role="status">
            <span>{notice.text}</span>
            <button type="button" className="btn-tiny" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </div>
        )}

        <main className="card recovery-card">
          {isLegacyStorage ? (
            <>
              <h2>Legacy Storage Recovery (Pre-Upgrade Data)</h2>
              <p>
                The record in <code className="mono">{STORAGE_KEY}</code> was saved before persisted
                journal head verification (<code className="mono">head &#123; seq, hash &#125;</code>
                ) was added. Because tail truncation cannot be detected without a stored head,
                ZGrant Guard will not silently manufacture a trusted head, and all committee
                signing, decision editing, payment request, and bundle export actions remain
                blocked.
              </p>
              {rawBackupAvailable && (
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="download-raw-backup"
                    onClick={handleDownloadRawBackup}
                  >
                    Download raw backup
                  </button>
                </div>
              )}
              <p className="muted">
                <strong>Recovery steps:</strong> (1) Click <strong>Download raw backup</strong>{' '}
                above and check that the saved <code className="mono">{STORAGE_KEY}</code> backup
                file is on disk before resetting. (2) After checking the saved file, click{' '}
                <strong>Reset demo</strong> in the header to clear legacy storage and initialize
                head-protected storage. (3) To restore prior verified history, import a previously
                exported, trusted <code className="mono">bundle.json</code> (verified with{' '}
                <code className="mono">zgg verify --expect-rules</code>).
              </p>
            </>
          ) : (
            <>
              <h2>Safe Recovery Mode</h2>
              <p>
                The stored journal in <code className="mono">{STORAGE_KEY}</code> failed structural
                verification and cannot be trusted. All committee signing, decision editing, payment
                request, and export actions are disabled.
              </p>
              {rawBackupAvailable && (
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    data-testid="download-raw-backup"
                    onClick={handleDownloadRawBackup}
                  >
                    Download raw backup
                  </button>
                </div>
              )}
              <p className="muted">
                If you request a raw backup, check that the file was saved before using{' '}
                <strong>Reset demo</strong> in the header above to replace the corrupted local
                storage with a fresh demo journal.
              </p>
            </>
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="app-shell">
      {/* HEADER */}
      <header className="top-header">
        <div className="header-brand">
          <div className="brand-row">
            <h1>ZGrant Guard</h1>
            {isDemoMode ? (
              <span className="pill pill-demo">TESTNET DEMO</span>
            ) : (
              <span className="pill pill-info">TESTNET</span>
            )}
          </div>
          <div className="meta-row">
            <span className="meta-item">
              <span className="meta-label">Grant</span>
              <code className="mono">{latestRules.grantId}</code>
            </span>
            <span className="meta-sep">·</span>
            <span className="meta-item">
              <span className="meta-label">Milestone</span>
              <code className="mono">{milestoneId}</code>
            </span>
            <span className="meta-sep">·</span>
            <span className="meta-item">
              <span className="meta-label">rulesHash</span>
              <code className="mono" title={currentRulesHash}>
                {currentRulesHash ? shortHash(currentRulesHash) : '—'}
              </code>
              {currentRulesHash && (
                <button
                  type="button"
                  className="btn-tiny"
                  onClick={() => copyText(currentRulesHash, 'rulesHash')}
                >
                  {copiedKey === 'rulesHash' ? 'Copied' : 'Copy'}
                </button>
              )}
            </span>
          </div>
        </div>

        <div className="header-right">
          <div className="status-cluster">
            <span className={`status-badge tone-${badge.tone}`} data-testid="header-status">
              {badge.label}
            </span>
            {state?.claim?.demo && <span className="pill pill-warn">DEMO TXID</span>}
          </div>

          <div className="bundle-actions">
            {!confirmNewGrant ? (
              <button
                type="button"
                className="btn btn-primary"
                data-testid="start-new-grant-btn"
                disabled={!startGrantGate.ok}
                title={
                  startGrantGate.ok
                    ? 'Create a new grant with your own committee keys'
                    : startGrantGate.reason
                }
                onClick={() => {
                  setConfirmReset(false);
                  setConfirmNewGrant(true);
                }}
              >
                Start a new grant
              </button>
            ) : (
              <div
                className="inline-confirm inline-confirm-warn"
                role="group"
                aria-label="Confirm start a new grant"
                data-testid="confirm-new-grant"
              >
                <span className="confirm-prompt">Replace local journal?</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleExportBundle}
                >
                  Export bundle.json
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  data-testid="confirm-new-grant-proceed"
                  disabled={!startGrantGate.ok}
                  onClick={handleOpenNewGrantForm}
                >
                  Continue
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setConfirmNewGrant(false)}
                >
                  Cancel
                </button>
              </div>
            )}

            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleExportBundle}
            >
              Export bundle.json
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={handleImportBundle}
            />
            <button
              type="button"
              className="btn btn-secondary"
              title="Import a bundle.json file"
              onClick={() => fileInputRef.current?.click()}
            >
              Import bundle.json
            </button>

            {!confirmReset ? (
              <button
                type="button"
                className="btn btn-ghost-danger"
                onClick={() => {
                  setConfirmNewGrant(false);
                  setConfirmReset(true);
                }}
              >
                Reset demo
              </button>
            ) : (
              <div className="inline-confirm" role="group" aria-label="Confirm reset demo">
                <span className="confirm-prompt">Clear local journal?</span>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={handleConfirmReset}
                >
                  Confirm reset
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setConfirmReset(false)}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* EXPLICIT DEMO MODE BANNER */}
      {isDemoMode && (
        <div className="banner banner-demo" role="status" data-testid="demo-mode-banner">
          <strong>{DEMO_MODE_BANNER_TEXT}</strong>
          <span>
            Committee members match the public DEMO fixture keys. Use{' '}
            <strong>Start a new grant</strong> above to create a real testnet grant with your own
            ed25519 keys.
          </span>
        </div>
      )}

      {/* START A NEW GRANT WIZARD CARD */}
      {creatingGrant && (
        <section
          className="card grant-wizard-card"
          aria-labelledby="sec-new-grant"
          data-testid="new-grant-card"
        >
          <div className="section-head">
            <div>
              <span className="section-kicker">New Grant</span>
              <h2 id="sec-new-grant">Start a new grant (fix committee rules)</h2>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setCreatingGrant(false);
                setGrantFormErrors([]);
              }}
            >
              Cancel
            </button>
          </div>

          <div className="callout callout-warn">
            <strong>Replaces the local journal in this browser</strong>
            <p>
              Creating a new grant writes its first <code className="mono">rules-fixed</code> entry
              and replaces local state in <code className="mono">{STORAGE_KEY}</code>. Export the
              current <code className="mono">bundle.json</code> first if you want to keep it.
            </p>
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleExportBundle}
              >
                Export current bundle.json first
              </button>
            </div>
          </div>

          <form
            className="grant-wizard-form"
            onSubmit={handleCreateNewGrant}
            data-testid="new-grant-form"
          >
            <div className="grant-meta-grid">
              <label className="field">
                <span>Grant ID ([a-z0-9-], 1–32 chars)</span>
                <input
                  type="text"
                  className="input mono"
                  placeholder="e.g. zcg-2026-01"
                  value={grantIdInput}
                  onChange={(e) => setGrantIdInput(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>Initial Milestone ID ([a-z0-9-], 1–32 chars)</span>
                <input
                  type="text"
                  className="input mono"
                  placeholder="e.g. m1"
                  value={grantMilestoneIdInput}
                  onChange={(e) => setGrantMilestoneIdInput(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span>Quorum threshold (1–{grantMembers.length})</span>
                <input
                  type="number"
                  className="input mono"
                  min={1}
                  max={grantMembers.length}
                  step={1}
                  value={grantThresholdInput}
                  onChange={(e) => setGrantThresholdInput(e.target.value)}
                  required
                />
              </label>
            </div>

            <div className="subblock">
              <div className="subblock-head">
                <h3>
                  Committee members ({grantMembers.length} of {MIN_GRANT_MEMBERS}–{MAX_GRANT_MEMBERS}
                  )
                </h3>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={grantMembers.length >= MAX_GRANT_MEMBERS}
                  onClick={handleAddGrantMemberRow}
                >
                  + Add member
                </button>
              </div>
              <p className="muted">
                Generate committee keypairs offline with{' '}
                <code className="mono">zgg keygen &lt;memberId&gt;</code> and paste only the 64-hex
                public keys below.
              </p>

              <div className="wizard-rows">
                {grantMembers.map((row, idx) => (
                  <div key={idx} className="member-input-row">
                    <label className="field">
                      <span>Member ID</span>
                      <input
                        type="text"
                        className="input mono"
                        placeholder={`member-${idx + 1}`}
                        value={row.id}
                        onChange={(e) => handleUpdateGrantMember(idx, 'id', e.target.value)}
                        required
                      />
                    </label>
                    <label className="field">
                      <span>Display name</span>
                      <input
                        type="text"
                        className="input"
                        placeholder="e.g. Alice"
                        value={row.name}
                        onChange={(e) => handleUpdateGrantMember(idx, 'name', e.target.value)}
                        required
                      />
                    </label>
                    <label className="field">
                      <span>Ed25519 pubkey (64 lowercase hex)</span>
                      <input
                        type="text"
                        className="input mono"
                        placeholder="64 lowercase hex characters"
                        value={row.pubkey}
                        onChange={(e) => handleUpdateGrantMember(idx, 'pubkey', e.target.value)}
                        required
                      />
                    </label>
                    <button
                      type="button"
                      className="btn btn-ghost-danger btn-sm row-remove-btn"
                      disabled={grantMembers.length <= MIN_GRANT_MEMBERS}
                      onClick={() => handleRemoveGrantMemberRow(idx)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="subblock">
              <div className="subblock-head">
                <h3>Declared recusals per milestone (optional)</h3>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleAddGrantRecusalRow}
                >
                  + Add recusal
                </button>
              </div>
              {grantRecusals.length === 0 ? (
                <p className="muted">
                  No recusals declared yet. You can declare conflicts of interest per milestone now
                  or later before voting.
                </p>
              ) : (
                <div className="wizard-rows">
                  {grantRecusals.map((rec, idx) => {
                    const memberIds = grantMembers
                      .map((m) => m.id.trim())
                      .filter((id) => id.length > 0);
                    return (
                      <div key={idx} className="recusal-input-row">
                        <label className="field">
                          <span>Milestone ID</span>
                          <input
                            type="text"
                            className="input mono"
                            placeholder={grantMilestoneIdInput.trim() || 'm1'}
                            value={rec.milestoneId}
                            onChange={(e) =>
                              handleUpdateGrantRecusal(idx, 'milestoneId', e.target.value)
                            }
                            required
                          />
                        </label>
                        <label className="field">
                          <span>Recused member ID</span>
                          {memberIds.length > 0 ? (
                            <select
                              className="input mono"
                              value={rec.memberId}
                              onChange={(e) =>
                                handleUpdateGrantRecusal(idx, 'memberId', e.target.value)
                              }
                            >
                              <option value="">Select member…</option>
                              {memberIds.map((id) => (
                                <option key={id} value={id}>
                                  {id}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              className="input mono"
                              placeholder="Enter member IDs above first"
                              value={rec.memberId}
                              onChange={(e) =>
                                handleUpdateGrantRecusal(idx, 'memberId', e.target.value)
                              }
                            />
                          )}
                        </label>
                        <button
                          type="button"
                          className="btn btn-ghost-danger btn-sm row-remove-btn"
                          onClick={() => handleRemoveGrantRecusalRow(idx)}
                        >
                          Remove
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {grantFormErrors.length > 0 && (
              <div className="inline-error" role="alert" data-testid="new-grant-errors">
                {grantFormErrors.map((err, i) => (
                  <div key={i}>{err}</div>
                ))}
              </div>
            )}

            <div className="btn-row">
              <button
                type="submit"
                className="btn btn-primary"
                data-testid="create-grant-submit"
              >
                Create grant &amp; fix rules
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setCreatingGrant(false);
                  setGrantFormErrors([]);
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      {/* RED SEMANTIC ERROR BANNER */}
      {hasSemanticErrors && (
        <div className="banner banner-danger" role="alert">
          <strong>Journal semantic error — payout blocked</strong>
          <ul className="error-list">
            {journalVerify.errors.map((err, i) => (
              <li key={i}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      {/* TRANSIENT NOTICE */}
      {notice && (
        <div className={`banner banner-${notice.tone}`} role="status">
          <span>{notice.text}</span>
          <button type="button" className="btn-tiny" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}

      {/* MAIN THREE SECTIONS */}
      <main className="sections-grid">
        {/* SECTION 1: COMMITTEE */}
        <section className="card section-committee" aria-labelledby="sec-committee">
          <div className="section-head">
            <div>
              <span className="section-kicker">1 · Committee</span>
              <h2 id="sec-committee">
                Quorum &amp; Approvals ({latestRules.threshold} of {latestRules.members.length})
              </h2>
            </div>
            <div className={`verdict-pill tone-${verdictDisplay.tone}`} data-testid="verdict-text">
              {verdictDisplay.text}
            </div>
          </div>

          {/* Rules endorsement UI while status is rules-pending (contract v2, K1) */}
          {isRulesPending && endorsements && (
            <div
              className="subblock rules-endorsement-panel"
              data-testid="rules-endorsement-panel"
            >
              <div className="callout callout-warn">
                <strong data-testid="rules-endorsement-status">
                  {formatRulesPendingText(endorsements.endorsedCount, endorsements.threshold)}
                </strong>
                <p>
                  Committee members must sign the current rules (
                  <code className="mono">{shortHash(currentRulesHash)}</code>) before decision
                  approvals count. Recused members may endorse rules.
                </p>
              </div>

              <div className="members-grid">
                {endorsements.perMember.map(({ member, endorsed }) => {
                  const shortName = memberShortName(member.name);
                  const demoFixture = isDemoMode ? DEMO_KEYS[member.id] : undefined;
                  const keyCheck = isDemoMode
                    ? checkMemberDemoKeyMatch(member, demoFixture)
                    : { ok: false as const, reason: 'DEMO signing is hidden outside demo mode.' };
                  const endorseTitle = endorsed
                    ? `${member.name} has already endorsed the current rules.`
                    : !keyCheck.ok
                      ? keyCheck.reason
                      : !endorseGate.ok
                        ? endorseGate.reason
                        : undefined;
                  return (
                    <div
                      key={member.id}
                      className={`member-card ${endorsed ? 'member-endorsed' : ''}`}
                      data-testid={`endorse-member-${member.id}`}
                    >
                      <div className="member-info">
                        <div className="member-name-row">
                          <strong>{member.name}</strong>
                          <code className="mono muted">({member.id})</code>
                          {endorsed ? (
                            <span
                              className="pill pill-success"
                              data-testid={`endorse-state-${member.id}`}
                            >
                              Endorsed
                            </span>
                          ) : (
                            <span
                              className="pill pill-warn"
                              data-testid={`endorse-state-${member.id}`}
                            >
                              Awaiting signature
                            </span>
                          )}
                        </div>
                        <div className="member-key mono" title={member.pubkey}>
                          pk: {shortHash(member.pubkey)}
                        </div>
                      </div>
                      {isDemoMode && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          data-testid={`demo-endorse-${member.id}`}
                          disabled={!canEndorseRules || endorsed || !keyCheck.ok}
                          title={endorseTitle}
                          onClick={() => handleEndorseRulesDemo(member.id)}
                        >
                          {endorsed ? `Endorsed (${shortName})` : `Endorse rules as ${shortName}`}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <p className="muted">
                Endorse rules using{' '}
                {isDemoMode ? 'the DEMO buttons above, ' : ''}
                <strong>Sign with my key</strong> below, or paste a{' '}
                <code className="mono">RulesSignature</code> JSON from{' '}
                <code className="mono">zgg sign-rules</code> into{' '}
                <strong>Add external signature</strong>.
              </p>
            </div>
          )}

          {/* Committee Members (+ DEMO signing buttons only in explicit demo mode) */}
          <div className="subblock">
            <div className="subblock-head">
              <h3>Members</h3>
              <div className="btn-row">
                {!isRulesPending && endorsements && endorsements.isEndorsed && (
                  <span
                    className="pill pill-success"
                    data-testid="rules-endorsed-badge"
                    title={`Endorsed by: ${endorsements.endorsedMemberIds.join(', ')}`}
                  >
                    Rules endorsed ({endorsements.endorsedCount} of {endorsements.threshold})
                  </span>
                )}
                {isDemoMode ? (
                  <span className="demo-warning-tag">
                    DEMO keys — public test fixtures only
                  </span>
                ) : (
                  <span className="pill pill-info">Real keys · DEMO buttons hidden</span>
                )}
              </div>
            </div>
            {hasMixedDemoKey && (
              <div className="callout callout-warn" role="alert">
                <strong>Public DEMO key detected in committee</strong>
                <p>
                  At least one member uses a public DEMO fixture key. Do not rely on public test
                  keys for real governance decisions.
                </p>
              </div>
            )}
            {verdict?.status === 'unreachable' && (
              <div
                className="callout callout-danger"
                role="alert"
                data-testid="unreachable-banner"
              >
                <strong>Quorum unreachable — threshold is never lowered</strong>
                <p>
                  Only {verdict.eligibleMembers.length} eligible{' '}
                  {verdict.eligibleMembers.length === 1 ? 'member remains' : 'members remain'} on
                  milestone <code className="mono">{milestoneId}</code> (threshold{' '}
                  {verdict.threshold}). Signing and payment requests are blocked.
                </p>
              </div>
            )}
            {activeRulesMismatch && activeEntry && (
              <div
                className="callout callout-warn"
                role="alert"
                data-testid="rules-mismatch-warning"
              >
                <strong>Signing disabled — decision rulesHash does not match current rules</strong>
                <p>
                  This decision is bound to{' '}
                  <code className="mono">{shortHash(activeEntry.decision.rulesHash)}</code>, while
                  current journal rules are{' '}
                  <code className="mono">{shortHash(currentRulesHash)}</code>. Use{' '}
                  <strong>Edit a copy</strong> below to create a decision bound to the current
                  rules.
                </p>
                {canEditCopy && !editingCopy && verdict?.status !== 'unreachable' && (
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={handleStartEditCopy}
                    >
                      Edit a copy (bind to current rules)
                    </button>
                  </div>
                )}
              </div>
            )}
            <div className="members-grid">
              {latestRules.members.map((member) => {
                const isRecused = recusedSet.has(member.id);
                const shortName = memberShortName(member.name);
                const demoFixture = isDemoMode ? DEMO_KEYS[member.id] : undefined;
                const keyCheck = isDemoMode
                  ? checkMemberDemoKeyMatch(member, demoFixture)
                  : { ok: false as const, reason: 'DEMO signing is hidden outside demo mode.' };
                const isKeyMismatch = Boolean(isDemoMode && demoFixture && !keyCheck.ok);
                const hasEquivocated = Boolean(verdict?.equivocators.includes(member.id));
                const signTitle = !keyCheck.ok
                  ? keyCheck.reason
                  : !signGate.ok
                    ? signGate.reason
                    : undefined;
                return (
                  <div
                    key={member.id}
                    className={`member-card ${isRecused ? 'member-recused' : ''}`}
                  >
                    <div className="member-info">
                      <div className="member-name-row">
                        <strong>{member.name}</strong>
                        <code className="mono muted">({member.id})</code>
                        {isRecused && (
                          <span className="pill pill-warn">Recused on {milestoneId}</span>
                        )}
                        {isKeyMismatch && (
                          <span
                            className="pill pill-warn"
                            data-testid={`key-mismatch-${member.id}`}
                            title={keyCheck.ok ? undefined : keyCheck.reason}
                          >
                            DEMO key mismatch
                          </span>
                        )}
                        {hasEquivocated && (
                          <span className="pill pill-danger">Equivocation</span>
                        )}
                      </div>
                      <div className="member-key mono" title={member.pubkey}>
                        pk: {shortHash(member.pubkey)}
                      </div>
                      {isKeyMismatch && !keyCheck.ok && (
                        <div className="muted">{keyCheck.reason}</div>
                      )}
                    </div>
                    {isDemoMode && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        data-testid={`demo-sign-${member.id}`}
                        disabled={!canApprove || !keyCheck.ok}
                        title={signTitle}
                        onClick={() => handleSign(member.id)}
                      >
                        Sign as {shortName}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Decision version selector + New decision (when empty) + details + Edit a copy */}
          <div className="subblock">
            <div className="subblock-head">
              <h3>{needsFirstDecision ? 'New decision (first payout decision)' : 'Decision under review'}</h3>
              <div className="btn-row">
                {isViewingModified && originalEntry && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setSelectedHash(originalEntry.hash);
                      setEditingCopy(false);
                    }}
                  >
                    Back to original
                  </button>
                )}
                {!needsFirstDecision && !editingCopy && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={!canEditCopy}
                    onClick={handleStartEditCopy}
                  >
                    Edit a copy
                  </button>
                )}
              </div>
            </div>

            {needsFirstDecision && (
              <form
                className="edit-form"
                onSubmit={handleCreateFirstDecision}
                data-testid="new-decision-form"
              >
                <div className="edit-form-head">
                  <strong>Create the first decision for {latestRules.grantId}</strong>
                  <span className="pill pill-info">Testnet Orchard UA</span>
                </div>
                <p className="muted">
                  Validated with <code className="mono">validateDecision</code> against current rules{' '}
                  <code className="mono">{shortHash(currentRulesHash)}</code>. Later versions can
                  be created with <strong>Edit a copy</strong>.
                </p>

                <div className="field-row">
                  <label className="field">
                    <span>Milestone ID</span>
                    <input
                      type="text"
                      className="input mono"
                      value={newDecisionMilestoneId}
                      onChange={(e) => setNewDecisionMilestoneId(e.target.value)}
                      required
                    />
                  </label>

                  <label className="field">
                    <span>
                      Amount (TAZ)
                      {newDecisionTazPreview && newDecisionTazPreview.ok && (
                        <> — {newDecisionTazPreview.amountZat} zat</>
                      )}
                    </span>
                    <input
                      type="text"
                      className="input mono"
                      placeholder="e.g. 0.01"
                      value={newDecisionAmountTaz}
                      onChange={(e) => setNewDecisionAmountTaz(e.target.value)}
                      required
                    />
                    {newDecisionTazPreview && !newDecisionTazPreview.ok && (
                      <span className="field-error">{newDecisionTazPreview.error}</span>
                    )}
                  </label>
                </div>

                <label className="field">
                  <span>Recipient (testnet Orchard Unified Address, utest1…)</span>
                  <input
                    type="text"
                    className="input mono"
                    placeholder="utest1..."
                    value={newDecisionRecipient}
                    onChange={(e) => setNewDecisionRecipient(e.target.value)}
                    required
                  />
                </label>

                <label className="field">
                  <span className={newDecisionMemoBytes > MAX_MEMO_BYTES ? 'field-error' : undefined}>
                    Memo ({newDecisionMemoBytes} / {MAX_MEMO_BYTES} UTF-8 bytes including ZGG2 header)
                  </span>
                  <input
                    type="text"
                    className="input"
                    placeholder="Human-readable milestone description (no personal data)"
                    value={newDecisionMemo}
                    onChange={(e) => setNewDecisionMemo(e.target.value)}
                  />
                </label>

                {newDecisionMemoPii.hasWarning && newDecisionMemoPii.message && (
                  <div
                    className="callout callout-warn"
                    role="status"
                    data-testid="new-decision-pii-warning"
                  >
                    <strong>Personal data warning (non-blocking)</strong>
                    <p>{newDecisionMemoPii.message}</p>
                  </div>
                )}

                {newDecisionErrors.length > 0 && (
                  <div className="inline-error" role="alert" data-testid="new-decision-errors">
                    {newDecisionErrors.map((err, i) => (
                      <div key={i}>{err}</div>
                    ))}
                  </div>
                )}

                <div className="btn-row">
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    data-testid="create-first-decision-submit"
                  >
                    Add first decision
                  </button>
                </div>
              </form>
            )}

            {/* Version pills & per-version tallies */}
            {decisionEntries.length > 0 && (
              <div className="version-tabs" role="tablist" aria-label="Decision versions">
                {decisionEntries.map((entry) => {
                  const tally = tallyByHash.get(entry.hash);
                  const count = tally?.counted ?? 0;
                  const isSelected = activeEntry?.hash === entry.hash;
                  const isApproved = verdict?.approvedHash === entry.hash;
                  const isStaleRules = Boolean(
                    currentRulesHash && entry.decision.rulesHash !== currentRulesHash
                  );
                  const label = entry.index === 0 ? 'Original' : `Modified copy #${entry.index}`;
                  return (
                    <button
                      key={entry.hash}
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      className={`version-tab ${isSelected ? 'active' : ''}`}
                      onClick={() => {
                        setSelectedHash(entry.hash);
                        setEditingCopy(false);
                      }}
                    >
                      <span className="version-tab-title">{label}</span>
                      <code className="mono">{entry.hash.slice(0, 8)}</code>
                      <span className={`tally-chip ${isApproved ? 'tally-approved' : ''}`}>
                        {count} of {latestRules.threshold}
                      </span>
                      {isApproved && <span className="pill pill-success">Approved</span>}
                      {isStaleRules && <span className="pill pill-warn">Stale rules</span>}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Edit a copy inline form (strictly gated on canEditCopy) */}
            {editingCopy && canEditCopy && (
              <form className="edit-form" onSubmit={handleSaveCopy}>
                <div className="edit-form-head">
                  <strong>Create modified decision copy</strong>
                  {isDemoMode && (
                    <button
                      type="button"
                      className="btn-tiny"
                      onClick={() => setDraftRecipient(DEMO_TAMPERED_DECISION.recipient)}
                    >
                      Fill alternate testnet UA
                    </button>
                  )}
                </div>
                {originalEntry &&
                  currentRulesHash &&
                  originalEntry.decision.rulesHash !== currentRulesHash && (
                    <p className="muted">
                      New copy will be bound to current rulesHash{' '}
                      <code className="mono">{shortHash(currentRulesHash)}</code>.
                    </p>
                  )}

                <label className="field">
                  <span>Recipient (testnet Orchard UA)</span>
                  <input
                    type="text"
                    className="input mono"
                    value={draftRecipient}
                    onChange={(e) => setDraftRecipient(e.target.value)}
                    required
                  />
                </label>

                <div className="field-row">
                  <label className="field">
                    <span>Amount (zat) — {formatTaz(draftAmountZat)}</span>
                    <input
                      type="text"
                      className="input mono"
                      value={draftAmountZat}
                      onChange={(e) => setDraftAmountZat(e.target.value)}
                      required
                    />
                  </label>

                  <label className="field">
                    <span className={draftMemoBytes > MAX_MEMO_BYTES ? 'field-error' : undefined}>
                      Memo ({draftMemoBytes} / {MAX_MEMO_BYTES} UTF-8 bytes including ZGG2 header)
                    </span>
                    <input
                      type="text"
                      className="input"
                      value={draftMemo}
                      onChange={(e) => setDraftMemo(e.target.value)}
                    />
                  </label>
                </div>

                {draftMemoPii.hasWarning && draftMemoPii.message && (
                  <div
                    className="callout callout-warn"
                    role="status"
                    data-testid="memo-pii-warning"
                  >
                    <strong>Personal data warning (non-blocking)</strong>
                    <p>{draftMemoPii.message}</p>
                  </div>
                )}

                {editErrors.length > 0 && (
                  <div className="inline-error" role="alert">
                    {editErrors.map((err, i) => (
                      <div key={i}>{err}</div>
                    ))}
                  </div>
                )}

                <div className="btn-row">
                  <button type="submit" className="btn btn-primary btn-sm">
                    Add modified copy
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setEditingCopy(false);
                      setEditErrors([]);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {/* Selected decision fields */}
            {activeEntry && (
              <dl className="kv-grid">
                <div className="kv-row">
                  <dt>decisionHash</dt>
                  <dd className="mono break-all">
                    {activeEntry.hash}
                    <span className="tally-inline">
                      ({tallyByHash.get(activeEntry.hash)?.counted ?? 0} of {latestRules.threshold}{' '}
                      votes)
                    </span>
                  </dd>
                </div>
                <div className="kv-row">
                  <dt>Recipient</dt>
                  <dd className="mono break-all">{activeEntry.decision.recipient}</dd>
                </div>
                <div className="kv-row">
                  <dt>Amount</dt>
                  <dd>
                    <strong className="mono">{activeEntry.decision.amountZat} zat</strong>{' '}
                    <span className="muted">
                      ({formatTaz(activeEntry.decision.amountZat)}, network:{' '}
                      {activeEntry.decision.network})
                    </span>
                  </dd>
                </div>
                <div className="kv-row">
                  <dt>Memo</dt>
                  <dd>{activeEntry.decision.memo}</dd>
                </div>
              </dl>
            )}

            {/* Diff vs original when viewing modified copy */}
            {isViewingModified && activeEntry && (
              <div className="diff-panel">
                <div className="diff-head">
                  <strong>
                    Changes vs original decision — {tallyByHash.get(activeEntry.hash)?.counted ?? 0}{' '}
                    of {latestRules.threshold} votes
                  </strong>
                  <span className="muted">Approvals from the original hash do not transfer.</span>
                </div>
                <table className="data-table diff-table">
                  <thead>
                    <tr>
                      <th>Field</th>
                      <th>Before (original)</th>
                      <th>After (modified copy)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeDiffs.map((diff) => (
                      <tr key={diff.field}>
                        <td>
                          <code className="mono field-badge">{diff.field}</code>
                        </td>
                        <td className="mono break-all diff-before">{diff.before}</td>
                        <td className="mono break-all diff-after">{diff.after}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Sign with my key panel (in-memory only, never stored) */}
          <div className="subblock">
            <div className="subblock-head">
              <h3>Sign with my key</h3>
              <span className="pill pill-warn">In-memory only · cleared on reload</span>
            </div>
            <form
              className="panel-form"
              onSubmit={handleSignWithOwnKey}
              data-testid="own-key-form"
              autoComplete="off"
            >
              <div className="callout callout-warn" data-testid="own-key-vault-warning">
                <strong>
                  Browser is not a key vault — CLI zgg sign / zgg sign-rules is preferred
                </strong>
                <p>{OWN_KEY_VAULT_WARNING}</p>
              </div>

              <div className="mode-toggle" role="group" aria-label="Key input format">
                <button
                  type="button"
                  className={`btn btn-sm ${ownKeyMode === 'json' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => {
                    setOwnKeyMode('json');
                    setOwnKeyError(null);
                  }}
                >
                  Key JSON (zgg keygen)
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${ownKeyMode === 'hex' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => {
                    setOwnKeyMode('hex');
                    setOwnKeyError(null);
                  }}
                >
                  64-hex secret key + member
                </button>
              </div>

              {ownKeyMode === 'hex' && (
                <label className="field">
                  <span>Committee member</span>
                  <select
                    className="input"
                    data-testid="own-key-member-select"
                    value={effectiveOwnKeyMemberId}
                    onChange={(e) => {
                      setOwnKeyMemberId(e.target.value);
                      if (ownKeyError) setOwnKeyError(null);
                    }}
                  >
                    {latestRules.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.id}) — pk {shortHash(m.pubkey)}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className="field">
                <span>
                  {ownKeyMode === 'json'
                    ? 'Paste key JSON ({ memberId, secretKey, pubkey }) — masked'
                    : 'Paste 64-hex ed25519 secret key — masked'}
                </span>
                <input
                  type="password"
                  name="zgg-ephemeral-secret"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className="input mono"
                  data-testid="own-key-input"
                  placeholder={
                    ownKeyMode === 'json'
                      ? '{"memberId":"...","secretKey":"...","pubkey":"..."}'
                      : '64 lowercase hex characters'
                  }
                  value={ownKeySecretInput}
                  onChange={(e) => {
                    setOwnKeySecretInput(e.target.value);
                    if (ownKeyError) setOwnKeyError(null);
                    if (ownKeySuccess) setOwnKeySuccess(null);
                  }}
                />
              </label>

              {ownKeyInspection && (
                <div
                  className={`key-status-bar ${ownKeyInspection.ok ? 'tone-success' : 'tone-danger'}`}
                  data-testid="own-key-inspection"
                >
                  {ownKeyInspection.ok ? (
                    <span>
                      Key loaded in memory (masked) · derived pubkey{' '}
                      <code className="mono">{shortHash(ownKeyInspection.derivedPubkey)}</code>{' '}
                      matches <strong>{ownKeyInspection.member.name}</strong> (
                      <code className="mono">{ownKeyInspection.member.id}</code>).
                    </span>
                  ) : (
                    <span>{ownKeyInspection.reason}</span>
                  )}
                </div>
              )}

              {isRulesPending ? (
                <p className="muted">
                  Rules are awaiting committee signatures: submitting will endorse current rules{' '}
                  <code className="mono">{shortHash(currentRulesHash)}</code> with{' '}
                  <code className="mono">signRules</code>.
                </p>
              ) : (
                !signGate.ok && <p className="muted">{signGate.reason}</p>
              )}

              {ownKeyError && (
                <div className="inline-error" role="alert" data-testid="own-key-error">
                  {ownKeyError}
                </div>
              )}

              {ownKeySuccess && (
                <div
                  className="callout callout-success"
                  role="status"
                  data-testid="own-key-success"
                >
                  {ownKeySuccess.kind === 'rules-signature' ? (
                    <>
                      <strong>
                        Endorsed current rules as {ownKeySuccess.memberName} (
                        <code className="mono">{ownKeySuccess.memberId}</code>)
                      </strong>
                      <p>
                        Verified against registered public key:{' '}
                        <code className="mono break-all">{ownKeySuccess.pubkey}</code>
                      </p>
                      <p className="muted">
                        Rules <code className="mono">{shortHash(ownKeySuccess.rulesHash)}</code> —
                        appended to the hash-chained journal.
                      </p>
                    </>
                  ) : (
                    <>
                      <strong>
                        Signed selected decision as {ownKeySuccess.memberName} (
                        <code className="mono">{ownKeySuccess.memberId}</code>)
                      </strong>
                      <p>
                        Verified against registered public key:{' '}
                        <code className="mono break-all">{ownKeySuccess.pubkey}</code>
                      </p>
                      <p className="muted">
                        Decision{' '}
                        <code className="mono">{shortHash(ownKeySuccess.decisionHash)}</code>
                        {ownKeySuccess.isRecused
                          ? ` — member is recused on ${milestoneId} (recorded, not counted).`
                          : ' — appended to the hash-chained journal.'}
                      </p>
                    </>
                  )}
                </div>
              )}

              <div className="btn-row">
                {isRulesPending ? (
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    data-testid="own-key-endorse-submit"
                    disabled={!canEndorseRules || ownKeySecretInput.trim().length === 0}
                  >
                    Endorse rules with my key
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    data-testid="own-key-sign-submit"
                    disabled={!canApprove || ownKeySecretInput.trim().length === 0}
                  >
                    Sign selected decision
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  data-testid="own-key-forget-btn"
                  disabled={ownKeySecretInput.length === 0 && !ownKeyError && !ownKeySuccess}
                  onClick={handleForgetOwnKey}
                >
                  Forget key
                </button>
              </div>
            </form>
          </div>

          {/* Real-mode external signature panel (zgg sign-rules / zgg sign, auto-detected) */}
          <div className="subblock">
            <div className="subblock-head">
              <h3>Add external signature</h3>
              <span className="pill pill-info">Real mode · zgg sign / zgg sign-rules</span>
            </div>
            <form
              className="panel-form"
              onSubmit={handleAddExternalApproval}
              data-testid="external-approval-form"
            >
              <p className="muted">
                Paste a <code className="mono">RulesSignature</code> JSON from{' '}
                <code className="mono">zgg sign-rules</code> (
                <code className="mono">&#123;memberId, rulesHash, sig&#125;</code>) or an{' '}
                <code className="mono">Approval</code> JSON from{' '}
                <code className="mono">zgg sign</code> (
                <code className="mono">&#123;memberId, decisionHash, sig&#125;</code>). Type is
                auto-detected and verified against the member&apos;s registered public key in
                current rules.
              </p>
              <label className="field">
                <span>
                  {isRulesPending
                    ? 'RulesSignature JSON (zgg sign-rules) or Approval JSON'
                    : 'Approval JSON (zgg sign) or RulesSignature JSON'}
                </span>
                <textarea
                  className="textarea mono"
                  rows={4}
                  data-testid="external-approval-input"
                  placeholder={
                    isRulesPending
                      ? '{\n  "memberId": "boris",\n  "rulesHash": "...",\n  "sig": "..."\n}'
                      : '{\n  "memberId": "boris",\n  "decisionHash": "...",\n  "sig": "..."\n}'
                  }
                  value={externalApprovalText}
                  disabled={!canExternalSignature}
                  onChange={(e) => {
                    setExternalApprovalText(e.target.value);
                    if (externalApprovalError) setExternalApprovalError(null);
                  }}
                />
              </label>

              {!canExternalSignature && (
                <p className="muted">
                  External signatures are disabled in the current payout status ({badge.label}).
                </p>
              )}

              {externalApprovalError && (
                <div
                  className="inline-error"
                  role="alert"
                  data-testid="external-approval-error"
                >
                  {externalApprovalError}
                </div>
              )}

              {externalApprovalSuccess && (
                <div
                  className="callout callout-success"
                  role="status"
                  data-testid="external-approval-success"
                >
                  {externalApprovalSuccess.kind === 'rules-signature' ? (
                    <>
                      <strong>
                        Rules endorsement verified for {externalApprovalSuccess.memberName} (
                        <code className="mono">{externalApprovalSuccess.memberId}</code>)
                      </strong>
                      <p>
                        Matched registered public key:{' '}
                        <code className="mono break-all">{externalApprovalSuccess.pubkey}</code>
                      </p>
                      <p className="muted">
                        Rules{' '}
                        <code className="mono">
                          {shortHash(externalApprovalSuccess.rulesHash)}
                        </code>{' '}
                        — recorded in the current rules period.
                      </p>
                    </>
                  ) : (
                    <>
                      <strong>
                        External approval verified for {externalApprovalSuccess.memberName} (
                        <code className="mono">{externalApprovalSuccess.memberId}</code>)
                      </strong>
                      <p>
                        Matched registered public key:{' '}
                        <code className="mono break-all">{externalApprovalSuccess.pubkey}</code>
                      </p>
                      <p className="muted">
                        Decision{' '}
                        <code className="mono">
                          {shortHash(externalApprovalSuccess.decisionHash)}
                        </code>
                        {externalApprovalSuccess.isRecused
                          ? ` — member is recused on ${milestoneId} (recorded, not counted).`
                          : ' — recorded in the current rules period.'}
                      </p>
                    </>
                  )}
                </div>
              )}

              <div className="btn-row">
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  data-testid="external-approval-submit"
                  disabled={!canExternalSignature}
                >
                  {isRulesPending ? 'Add rules endorsement' : 'Add external signature'}
                </button>
                {externalApprovalText.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setExternalApprovalText('');
                      setExternalApprovalError(null);
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </form>
          </div>

          {/* Declare recusal (fixes new rules) */}
          <div className="subblock">
            <div className="subblock-head">
              <h3>Declare recusal</h3>
              <span className="muted">
                Milestone: <code className="mono">{milestoneId}</code>
              </span>
            </div>
            <form
              className="panel-form"
              onSubmit={handleDeclareRecusal}
              data-testid="declare-recusal-form"
            >
              <p className="muted">
                This fixes new rules; all votes and rules signatures of the current period stop
                counting. Committee members must re-sign the new rules and re-approve a decision
                bound to the new <code className="mono">rulesHash</code> (use{' '}
                <strong>Edit a copy</strong>).
              </p>

              <div className="recusal-row">
                <label className="field">
                  <span>Committee member</span>
                  <select
                    className="input"
                    data-testid="recusal-member-select"
                    value={effectiveRecusalMemberId}
                    disabled={!recusalGate.ok}
                    onChange={(e) => {
                      setRecusalMemberId(e.target.value);
                      if (recusalError) setRecusalError(null);
                    }}
                  >
                    {latestRules.members.map((m) => {
                      const alreadyRecused = recusedSet.has(m.id);
                      return (
                        <option key={m.id} value={m.id} disabled={alreadyRecused}>
                          {m.name} ({m.id})
                          {alreadyRecused ? ` — already recused on ${milestoneId}` : ''}
                        </option>
                      );
                    })}
                  </select>
                </label>

                <label className="field recusal-milestone-field">
                  <span>Current milestone</span>
                  <input
                    type="text"
                    className="input mono"
                    value={milestoneId}
                    readOnly
                    disabled
                  />
                </label>
              </div>

              {!recusalGate.ok && <p className="muted">{recusalGate.reason}</p>}

              {recusalError && (
                <div className="inline-error" role="alert" data-testid="recusal-error">
                  {recusalError}
                </div>
              )}

              <div className="btn-row">
                <button
                  type="submit"
                  className="btn btn-secondary btn-sm"
                  data-testid="declare-recusal-submit"
                  disabled={!recusalGate.ok || !effectiveRecusalMemberId}
                >
                  Declare recusal
                </button>
              </div>
            </form>
          </div>

          {/* Votes table */}
          <div className="subblock">
            <div className="subblock-head">
              <h3>Recorded votes (current rules period)</h3>
              <span className="muted">
                Eligible on {milestoneId}: {verdict?.eligibleMembers.length ?? 0} of{' '}
                {latestRules.members.length}
              </span>
            </div>
            {approvalPeriodCounts.earlierPeriodApprovals > 0 && (
              <p className="muted" data-testid="earlier-period-votes">
                Earlier rules period(s):{' '}
                <strong>
                  {approvalPeriodCounts.earlierPeriodApprovals} archived{' '}
                  {approvalPeriodCounts.earlierPeriodApprovals === 1 ? 'vote' : 'votes'}
                </strong>{' '}
                in journal (not counted under current rules).
              </p>
            )}
            <table className="data-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Member</th>
                  <th>Decision</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {!verdict || verdict.perVote.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="empty-cell">
                      {approvalPeriodCounts.earlierPeriodApprovals > 0
                        ? `No approvals recorded in the current rules period yet (${approvalPeriodCounts.earlierPeriodApprovals} earlier-period ${approvalPeriodCounts.earlierPeriodApprovals === 1 ? 'vote is' : 'votes are'} archived in the journal and not counted).`
                        : isDemoMode
                          ? 'No approvals recorded in the current rules period yet. Sign with the DEMO committee keys, Sign with my key, or add an external approval above.'
                          : 'No approvals recorded in the current rules period yet. Use Sign with my key or add an external approval above.'}
                    </td>
                  </tr>
                ) : (
                  verdict.perVote.map((vote) => {
                    const decIdx = decisionEntries.findIndex((d) => d.hash === vote.decisionHash);
                    const decLabel =
                      decIdx === 0 ? 'Original' : decIdx > 0 ? `Copy #${decIdx}` : 'Unknown';
                    return (
                      <tr key={vote.index}>
                        <td className="mono">{vote.index + 1}</td>
                        <td>{memberNameById.get(vote.memberId) ?? vote.memberId}</td>
                        <td>
                          <span>{decLabel}</span>{' '}
                          <code className="mono muted">{vote.decisionHash.slice(0, 8)}</code>
                        </td>
                        <td>
                          <span className={`vote-pill vote-${vote.status}`}>
                            {voteStatusLabel(vote.status)}
                          </span>
                          {vote.equivocation && (
                            <span className="pill pill-danger ml-xs">Equivocation</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* RIGHT COLUMN: SECTION 2 (TREASURER) + SECTION 3 (VERIFY MEMO) */}
        <div className="right-stack">
          {/* SECTION 2: TREASURER */}
          <section className="card section-treasurer" aria-labelledby="sec-treasurer">
            <div className="section-head">
              <div>
                <span className="section-kicker">2 · Treasurer</span>
                <h2 id="sec-treasurer">Payment Request &amp; Payout Status</h2>
              </div>
              <span className={`status-badge tone-${badge.tone}`}>{badge.label}</span>
            </div>

            {treasurerError && (
              <div className="inline-error" role="alert">
                {treasurerError}
              </div>
            )}

            {/* CLOSED STATE */}
            {state?.status === 'closed' && (
              <div className="treasurer-block">
                <div className="callout callout-closed" data-testid="closed-banner">
                  <strong>Milestone closed — a second request is impossible</strong>
                  <p>
                    This milestone has been finalized in the hash-chained journal. No new payment
                    request can be opened, and importing another bundle cannot overwrite a closed
                    local journal.
                  </p>
                </div>
                {state.claim && (
                  <div className="claim-summary">
                    <span className="meta-label">Recorded txid</span>
                    <div className="claim-row">
                      <code className="mono break-all">{state.claim.txid}</code>
                      {state.claim.demo && (
                        <span className="pill pill-warn">DEMO TXID (no real payment)</span>
                      )}
                    </div>
                  </div>
                )}
                {activePaymentMemo && (
                  <MemoDisplay
                    memo={activePaymentMemo}
                    copied={copiedKey === 'memo'}
                    onCopy={() => copyText(activePaymentMemo, 'memo')}
                  />
                )}
              </div>
            )}

            {/* SENT-CLAIMED STATE */}
            {state?.status === 'sent-claimed' && (
              <div className="treasurer-block">
                <div className="callout callout-info">
                  <strong>Payment sent (claimed by treasurer)</strong>
                  <p>
                    Status is based on the treasurer&apos;s claim — funds are not marked as received
                    without wallet verification (D-17).
                  </p>
                </div>

                {state.claim && (
                  <div className="claim-summary">
                    <span className="meta-label">Claimed txid</span>
                    <div className="claim-row">
                      <code className="mono break-all">{state.claim.txid}</code>
                      {state.claim.demo && (
                        <span className="pill pill-warn">DEMO TXID (no real payment)</span>
                      )}
                    </div>
                  </div>
                )}

                {activePaymentMemo && (
                  <MemoDisplay
                    memo={activePaymentMemo}
                    copied={copiedKey === 'memo'}
                    onCopy={() => copyText(activePaymentMemo, 'memo')}
                  />
                )}

                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!state.allowed.includes('close')}
                    onClick={handleCloseMilestone}
                  >
                    Close milestone
                  </button>
                </div>
              </div>
            )}

            {/* REQUEST-OPEN STATE */}
            {state?.status === 'request-open' && state.openRequest && (
              <div className="treasurer-block">
                {!openedInThisSession && (
                  <div
                    className="callout callout-warn"
                    role="alert"
                    data-testid="reconciliation-banner"
                  >
                    <strong>
                      Needs reconciliation — enter the txid or cancel with a reason; a new request
                      is not possible
                    </strong>
                    <p>
                      A payment request was already opened in the journal before this page load
                      (decision{' '}
                      <code className="mono">{shortHash(state.openRequest.decisionHash)}</code>).
                      Confirm whether it was sent or cancel it before proceeding.
                    </p>
                  </div>
                )}

                {canShowOpenRequestVisual && (
                  <>
                    <div className="request-visual">
                      <QrCode value={state.openRequest.uri} />
                      <div className="request-links">
                        <div className="btn-row">
                          <a
                            href={state.openRequest.uri}
                            className="btn btn-primary uri-cta"
                            data-testid="zcash-link"
                          >
                            Open in Zcash wallet (zcash:)
                          </a>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => copyText(state.openRequest!.uri, 'uri')}
                          >
                            {copiedKey === 'uri' ? 'Copied' : 'Copy URI'}
                          </button>
                        </div>
                        <div className="uri-box">
                          <code className="mono break-all">{state.openRequest.uri}</code>
                        </div>
                      </div>
                    </div>

                    {openReconcile && (
                      <div className="reconcile-box">
                        <div className="reconcile-head">
                          <strong>ZIP-321 independent reconciliation</strong>
                          <span
                            className="pill pill-success"
                            data-testid="reconcile-status"
                          >
                            All checks passed
                          </span>
                        </div>
                        <ul className="checklist">
                          {reconcileChecks.map((item) => (
                            <li
                              key={item.label}
                              className={item.ok ? 'check-ok' : 'check-fail'}
                            >
                              <span className="check-icon" aria-hidden="true">
                                {item.ok ? '✓' : '✗'}
                              </span>
                              <span>{item.label}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {activePaymentMemo && (
                      <MemoDisplay
                        memo={activePaymentMemo}
                        copied={copiedKey === 'memo'}
                        onCopy={() => copyText(activePaymentMemo, 'memo')}
                      />
                    )}
                  </>
                )}

                {((openedInThisSession && !canShowOpenRequestVisual) ||
                  (openReconcile && (!openReconcile.ok || openReconcile.problems.length > 0))) && (
                  <>
                    <div
                      className="callout callout-danger"
                      role="alert"
                      data-testid="reconcile-failed-banner"
                    >
                      <strong>
                        Payment link and QR hidden — ZIP-321 reconciliation failed
                      </strong>
                      <p>
                        {openReconcile && openReconcile.problems.length > 0
                          ? `Detected problems: ${openReconcile.problems.join(', ')}.`
                          : 'The open payment request could not be reconciled against the approved decision.'}
                      </p>
                    </div>
                    {openReconcile && (
                      <div className="reconcile-box">
                        <div className="reconcile-head">
                          <strong>ZIP-321 independent reconciliation</strong>
                          <span
                            className="pill pill-danger"
                            data-testid="reconcile-status"
                          >
                            Mismatch detected
                          </span>
                        </div>
                        <ul className="checklist">
                          {reconcileChecks.map((item) => (
                            <li
                              key={item.label}
                              className={item.ok ? 'check-ok' : 'check-fail'}
                            >
                              <span className="check-icon" aria-hidden="true">
                                {item.ok ? '✓' : '✗'}
                              </span>
                              <span>{item.label}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}

                {/* Record txid or cancel */}
                <div className="reconcile-forms">
                  <form className="action-form" onSubmit={handleClaimPaid}>
                    <h4>Record payment (paid-claimed)</h4>
                    <label className="field">
                      <span>Transaction ID (txid)</span>
                      <input
                        type="text"
                        className="input mono"
                        maxLength={128}
                        placeholder={
                          isDemoTxid
                            ? 'e.g. demo-tx-001'
                            : '64-character hex testnet txid (0-9, a-f)'
                        }
                        value={txidInput}
                        onChange={(e) => {
                          setTxidInput(e.target.value);
                          if (txidError) setTxidError(null);
                        }}
                      />
                    </label>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={isDemoTxid}
                        onChange={(e) => {
                          setIsDemoTxid(e.target.checked);
                          if (txidError) setTxidError(null);
                        }}
                      />
                      <span>demo txid (no real payment)</span>
                    </label>
                    {txidError && (
                      <div className="inline-error" role="alert" data-testid="txid-error">
                        {txidError}
                      </div>
                    )}
                    <button
                      type="submit"
                      className="btn btn-primary btn-sm"
                      disabled={
                        !state.allowed.includes('claim-paid') || txidInput.trim().length === 0
                      }
                    >
                      Mark as sent (paid-claimed)
                    </button>
                  </form>

                  <form className="action-form" onSubmit={handleCancelRequest}>
                    <h4>Cancel open request</h4>
                    <label className="field">
                      <span>Reason</span>
                      <input
                        type="text"
                        className="input"
                        maxLength={200}
                        placeholder="e.g. Wallet closed before broadcast"
                        value={cancelReason}
                        onChange={(e) => setCancelReason(e.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className="btn btn-secondary btn-sm"
                      disabled={
                        !state.allowed.includes('cancel') || cancelReason.trim().length === 0
                      }
                    >
                      Cancel request
                    </button>
                  </form>
                </div>
              </div>
            )}

            {/* RULES-PENDING / VOTING / BLOCKED / APPROVED (NO OPEN REQUEST YET) */}
            {(!state ||
              state.status === 'rules-pending' ||
              state.status === 'voting' ||
              state.status === 'approved' ||
              state.status === 'blocked') && (
              <div className="treasurer-block">
                {state?.status === 'approved' && approvedEntry ? (
                  <>
                    <div className="callout callout-success" data-testid="approved-summary">
                      <strong>Approved decision ready for ZIP-321 payment request</strong>
                      <div className="approved-details">
                        <div>
                          <span className="meta-label">Hash: </span>
                          <code className="mono" title={approvedEntry.hash}>
                            {shortHash(approvedEntry.hash)}
                          </code>
                        </div>
                        <div>
                          <span className="meta-label">Amount: </span>
                          <strong className="mono">{approvedEntry.decision.amountZat} zat</strong>{' '}
                          <span>({formatTaz(approvedEntry.decision.amountZat)})</span>
                        </div>
                        <div>
                          <span className="meta-label">Recipient: </span>
                          <code className="mono break-all">{approvedEntry.decision.recipient}</code>
                        </div>
                      </div>
                    </div>
                    {isSelectedDifferentFromApproved && activeEntry && (
                      <div className="callout callout-warn" data-testid="selection-mismatch-warn">
                        <strong>Selected version differs from the approved decision</strong>
                        <p>
                          Committee is currently displaying{' '}
                          <code className="mono">{shortHash(activeEntry.hash)}</code>, which is not
                          approved. Opening a payment request targets the approved decision{' '}
                          <code className="mono">{shortHash(approvedEntry.hash)}</code> shown above.
                        </p>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="muted">
                    {state?.status === 'rules-pending'
                      ? 'Rules awaiting committee signatures. Voting and payment requests are paused until the committee endorses the rules.'
                      : state?.status === 'blocked'
                        ? verdict?.status === 'unreachable'
                          ? 'Payout is blocked: quorum is unreachable — threshold is never lowered.'
                          : 'Payout is blocked. Resolve conflict or journal error before opening a request.'
                        : 'Waiting for committee quorum. Payment request opens only when one decision reaches threshold.'}
                  </p>
                )}

                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!canOpenRequest}
                    onClick={handleOpenPaymentRequest}
                  >
                    Open payment request
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* SECTION 3: VERIFY MEMO */}
          <section className="card section-verify" aria-labelledby="sec-verify">
            <div className="section-head">
              <div>
                <span className="section-kicker">3 · Verify Memo</span>
                <h2 id="sec-verify">Check Wallet Memo Fingerprint</h2>
              </div>
              {verifyMemoTarget && (
                <code className="mono muted" title={verifyMemoTarget.hash}>
                  target: {verifyMemoTarget.hash.slice(0, 10)}…
                </code>
              )}
            </div>

            <label className="field">
              <span>Paste the memo from the recipient&apos;s wallet</span>
              <textarea
                className="textarea mono"
                rows={3}
                placeholder={walletMemoPlaceholder}
                value={walletMemoInput}
                onChange={(e) => setWalletMemoInput(e.target.value)}
              />
            </label>

            {walletMemoInput.length > 0 && (
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setWalletMemoInput('')}
                >
                  Clear
                </button>
              </div>
            )}

            {walletMemoResult && (
              <div
                className={`callout ${
                  walletMemoResult.status === 'matches'
                    ? 'callout-success'
                    : walletMemoResult.status === 'text-mismatch'
                      ? 'callout-warn'
                      : 'callout-danger'
                }`}
                data-testid="memo-verify-result"
              >
                {walletMemoResult.status === 'matches' && (
                  <>
                    <strong>
                      {approvedEntry
                        ? 'Memo matches the approved decision'
                        : 'Memo matches the selected decision (not yet approved)'}
                    </strong>
                    <p>
                      Note: this does not prove that funds were received. Confirm the txid, amount,
                      and confirmations directly in the recipient&apos;s wallet.
                    </p>
                  </>
                )}
                {walletMemoResult.status === 'fingerprint-mismatch' && (
                  <>
                    <strong>Fingerprint mismatch — memo belongs to a different decision</strong>
                    <p>
                      Expected fingerprint{' '}
                      <code className="mono">
                        {verifyMemoTarget ? fingerprintOf(verifyMemoTarget.hash) : '—'}
                      </code>
                      , got{' '}
                      <code className="mono">{walletMemoResult.header?.fingerprint ?? '—'}</code>.
                    </p>
                  </>
                )}
                {walletMemoResult.status === 'text-mismatch' && (
                  <>
                    <strong>Header matches, but memo text differs</strong>
                    <p>
                      The decision fingerprint header matches, but the text body does not match.
                    </p>
                  </>
                )}
                {walletMemoResult.status === 'malformed' && (
                  <>
                    <strong>Malformed memo — no valid payment memo header found</strong>
                    <p>
                      Expected line 1 in format{' '}
                      <code className="mono">
                        {formatPaymentMemo('<grant>', '<milestone>', '<64-hex-decisionHash>', '').trimEnd()}
                      </code>
                      .
                    </p>
                  </>
                )}
                {walletMemoResult.header && (
                  <div className="header-parsed mono">
                    g={walletMemoResult.header.grantId} · m={walletMemoResult.header.milestoneId} ·
                    d={walletMemoResult.header.fingerprint}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </main>

      {/* COMPACT JOURNAL DISCLOSURE + TRUST BOUNDARIES FOOTER */}
      <footer className="app-footer">
        <details className="journal-details">
          <summary>
            Hash-chained journal ({data.journal.length}{' '}
            {data.journal.length === 1 ? 'entry' : 'entries'}
            {journalVerify.head ? ` · head ${shortHash(journalVerify.head.hash)}` : ''})
          </summary>
          <table className="data-table journal-table">
            <thead>
              <tr>
                <th>seq</th>
                <th>type</th>
                <th>details</th>
                <th>at</th>
                <th>entryHash</th>
              </tr>
            </thead>
            <tbody>
              {data.journal.map((entry, idx) => {
                let hash = '—';
                try {
                  hash = shortHash(entryHash(entry));
                } catch {
                  hash = 'invalid';
                }
                return (
                  <tr key={idx}>
                    <td className="mono">{entry.seq}</td>
                    <td>
                      <code className="mono">{entry.type}</code>
                    </td>
                    <td className="mono muted">{formatJournalEntryDetails(entry)}</td>
                    <td className="mono muted">{entry.at}</td>
                    <td className="mono">{hash}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </details>

        <p className="trust-note">
          Local-only journal (<code>localStorage</code>) · Committee signatures authorize a payment
          request, not a blockchain transaction · Memo match does not prove receipt of funds ·
          DEMO keys are public test fixtures.
        </p>
      </footer>
    </div>
  );
}

interface MemoDisplayProps {
  memo: string;
  copied: boolean;
  onCopy: () => void;
}

function MemoDisplay({ memo, copied, onCopy }: MemoDisplayProps) {
  const { header, body } = splitPaymentMemo(memo);
  return (
    <div className="memo-preview">
      <div className="memo-preview-head">
        <strong>Payment memo (bound to decision hash)</strong>
        <button type="button" className="btn-tiny" onClick={onCopy}>
          {copied ? 'Copied' : 'Copy memo'}
        </button>
      </div>
      <div className="memo-box mono" data-testid="payment-memo">
        <div className="memo-zgg-header">{header}</div>
        {body && <div className="memo-body">{body}</div>}
      </div>
    </div>
  );
}
