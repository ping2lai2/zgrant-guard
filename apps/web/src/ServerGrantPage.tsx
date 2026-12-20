import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Checkbox,
  Container,
  CopyButton,
  Divider,
  Group,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
  ThemeIcon,
  Title,
  UnstyledButton,
} from '@mantine/core';
import type { MantineColor } from '@mantine/core';
import {
  MAX_MEMO_BYTES,
  appendEntry,
  buildRequest,
  checkWalletMemo,
  decisionHash,
  exportBundle,
  paymentMemo,
  reconcile,
  rulesHash,
  validateRules,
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
} from './core.ts';
import { QrCode } from './QrCode.tsx';
import {
  buildVerifiedExportBundle,
  canDisplayOpenRequest,
  canEndorseCurrentRules,
  canSignSelectedDecision,
  checkOpenRequestReconcile,
  computeJournalHead,
  decodeUtf8Strict,
  verifyHeadMatchesJournal,
} from './storage.ts';
import type { StoredData } from './storage.ts';
import {
  detectMemoPii,
  formatVerdictDisplay,
  getCurrentPeriodEndorsements,
  validateTxidInput,
} from './real-mode.ts';
import {
  applyAddFirstDecision,
  applyOwnKeyApproval,
  applyOwnKeyRulesEndorsement,
  buildMemoPlaceholder,
  estimatePaymentMemoBytes,
  formatFirstDecisionNotice,
  formatTaz,
  tazToZat,
  verifyOwnKeyMatchesMember,
} from './grant-flow.ts';
import {
  buildFlowStepper,
  formatApprovalSuccess,
  getCommitteeSignDisabledReason,
  getMarkSentDisabledReason,
  getOpenRequestDisabledReason,
} from './ux-guidance.ts';
import {
  formatMemoCheckFeedback,
  formatTazError,
  resolveErrorDescriptor,
} from './ux-errors.ts';
import type { ErrorDescriptor, ReadableError } from './ux-errors.ts';
import type { Dictionary } from './i18n/en.ts';
import type { Lang } from './i18n/index.ts';
import { CommitteeKeyPanel } from './CommitteeKeyPanel.tsx';
import {
  AuditorOutcomeSummary,
  CoordinatorView,
  MemberView,
  TreasurerApprovalSummary,
  buildRoleNextStepText,
  formatRoleBadgeLabel,
  roleBadgeColor,
} from './RoleViews.tsx';
import {
  committeeKeyFilename,
  generateCommitteeKey,
  parseCommitteeKeyFileText,
  serializeCommitteeKeyFile,
} from './committee-keys.ts';
import type { CommitteeKeyFile } from './committee-keys.ts';
import { readCoordinatorToken, saveCoordinatorToken } from './routes.ts';
import type { AppRoute } from './routes.ts';
import {
  GrantApiError,
  buildActivationBundle,
  submitJournalWithStaleHandling,
  subscribeGrantEvents,
} from './server-api.ts';
import type {
  GrantApiClient,
  GrantStateResponse,
  InviteRecord,
} from './server-api.ts';
import {
  DraftKeySetupCard,
  ServerShellHeader,
  triggerJsonDownload,
} from './ServerViews.tsx';
import type { ServerTranslate } from './ServerViews.tsx';
import {
  AlertTriangleIcon,
  AuditorIcon,
  CheckCircleIcon,
  CheckIcon,
  CommitteeIcon,
  CopyIcon,
  InfoCircleIcon,
  LockIcon,
  SlidersIcon,
  TerminalIcon,
  TreasurerIcon,
  XCircleIcon,
} from './Icons.tsx';

export type ServerRole = 'member' | 'treasurer' | 'auditor' | 'coordinator';

function shortHash(hex: string): string {
  if (hex.length <= 18) return hex;
  return `${hex.slice(0, 10)}…${hex.slice(-8)}`;
}

function getLatestRulesFromJournal(journal: JournalEntry[]): Rules | null {
  for (let i = journal.length - 1; i >= 0; i--) {
    const entry = journal[i];
    if (entry && entry.type === 'rules-fixed') {
      const checked = validateRules(entry.payload.rules);
      if (checked.ok) return checked.value;
    }
  }
  return null;
}

function statusBadgeTone(
  ok: boolean,
  status: PayoutStatus | undefined,
  openedInThisSession: boolean,
  verdictStatus: string | undefined,
  t: ServerTranslate
): { label: string; color: MantineColor } {
  if (!ok || !status) return { label: t('status.corruptJournal'), color: 'red' };
  switch (status) {
    case 'rules-pending':
      return { label: t('status.rulesPending'), color: 'yellow' };
    case 'voting':
      return { label: t('status.voting'), color: 'blue' };
    case 'approved':
      return { label: t('status.approved'), color: 'teal' };
    case 'request-open':
      return openedInThisSession
        ? { label: t('status.requestOpen'), color: 'yellow' }
        : { label: t('status.needsReconciliation'), color: 'yellow' };
    case 'sent-claimed':
      return { label: t('status.sentClaimed'), color: 'blue' };
    case 'closed':
      return { label: t('status.closed'), color: 'gray' };
    case 'blocked':
      return verdictStatus === 'unreachable'
        ? { label: t('status.unreachable'), color: 'red' }
        : { label: t('status.blocked'), color: 'red' };
  }
}

export interface ServerGrantPageProps {
  grantId: string;
  coordTokenFromUrl?: string | null;
  api: GrantApiClient;
  initialGrantState?: GrantStateResponse | null;
  initialRole?: ServerRole | null;
  cachedInvites?: InviteRecord[] | null;
  loadedKey: CommitteeKeyFile | null;
  rememberKey: boolean;
  onSetLoadedKey: (key: CommitteeKeyFile | null) => void;
  onToggleRememberKey: (checked: boolean) => void;
  lang: Lang;
  setLang: (next: Lang) => void;
  t: ServerTranslate;
  dict: Dictionary;
  onNavigate: (route: AppRoute) => void;
}

/**
 * Server-backed grant page (#/g/<id> and #/g/<id>/coord/<token>):
 * - Draft: live key setup status + coordinator activation ("Fix rules & start voting")
 * - Active: client-side core verification + role chooser limited to member, treasurer,
 *   recipient/auditor, and coordinator (only if coordinator token is stored).
 * - Every local mutation posts to POST /api/grants/:id/journal with baseRevision;
 *   on 409 refetches and tells the user.
 * - Subscribes to GET /api/grants/:id/events for live updates when others sign.
 */
export function ServerGrantPage({
  grantId,
  coordTokenFromUrl = null,
  api,
  initialGrantState = null,
  initialRole = null,
  cachedInvites = null,
  loadedKey,
  rememberKey,
  onSetLoadedKey,
  onToggleRememberKey,
  lang,
  setLang,
  t,
  dict,
  onNavigate,
}: ServerGrantPageProps) {
  // Persist coordinator token from URL immediately (and read any previously stored token)
  const [coordToken, setCoordToken] = useState<string | null>(() => {
    if (coordTokenFromUrl) {
      saveCoordinatorToken(grantId, coordTokenFromUrl);
      return coordTokenFromUrl;
    }
    return readCoordinatorToken(grantId);
  });

  useEffect(() => {
    if (coordTokenFromUrl) {
      saveCoordinatorToken(grantId, coordTokenFromUrl);
      setCoordToken(coordTokenFromUrl);
    } else {
      setCoordToken(readCoordinatorToken(grantId));
    }
  }, [grantId, coordTokenFromUrl]);

  const [grantState, setGrantState] = useState<GrantStateResponse | null>(initialGrantState);
  const [loading, setLoading] = useState<boolean>(!initialGrantState);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'info' | 'success' | 'warn' | 'error'; text: string } | null>(
    () =>
      coordTokenFromUrl
        ? { tone: 'success', text: t('srvGrant.coordSavedNotice', { grant: grantId }) }
        : null
  );

  // Draft activation state
  const [activating, setActivating] = useState(false);
  const [activateError, setActivateError] = useState<string | null>(null);

  // Active grant role & UI state
  const [selectedRole, setSelectedRole] = useState<ServerRole | null>(() => {
    if (initialRole) return initialRole;
    if (coordTokenFromUrl) return 'coordinator';
    return null;
  });
  const [selectedHash, setSelectedHash] = useState<Hex>('');
  const [openedInThisSession, setOpenedInThisSession] = useState(false);

  // Key panel feedback
  const [keyJustCreated, setKeyJustCreated] = useState(false);
  const [keyError, setKeyError] = useState<ErrorDescriptor | null>(null);
  const [keySuccess, setKeySuccess] = useState<{
    title: string;
    detail: string;
    memberId: string;
  } | null>(null);

  // First decision form state (only if active grant has 0 decisions)
  const [newDecisionMilestoneId, setNewDecisionMilestoneId] = useState('m1');
  const [newDecisionRecipient, setNewDecisionRecipient] = useState('');
  const [newDecisionAmountTaz, setNewDecisionAmountTaz] = useState('');
  const [newDecisionMemo, setNewDecisionMemo] = useState('');
  const [newDecisionErrors, setNewDecisionErrors] = useState<ErrorDescriptor[]>([]);

  // Treasurer state
  const [txidInput, setTxidInput] = useState('');
  const [isDemoTxid, setIsDemoTxid] = useState(false);
  const [txidError, setTxidError] = useState<ErrorDescriptor | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [treasurerError, setTreasurerError] = useState<string | null>(null);

  // Auditor memo check
  const [walletMemoInput, setWalletMemoInput] = useState('');

  const revisionRef = useRef(grantState?.revision ?? 0);
  revisionRef.current = grantState?.revision ?? 0;

  // Fetch initial grant state when not provided
  useEffect(() => {
    if (initialGrantState && initialGrantState.grantId === grantId) {
      setGrantState(initialGrantState);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    void api
      .getGrant(grantId, controller.signal)
      .then((res) => {
        if (cancelled) return;
        setGrantState(res);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(
          err instanceof GrantApiError && err.status === 404
            ? t('srvGrant.notFound', { grant: grantId })
            : t('srvGrant.loadFailed', {
                error: err instanceof Error ? err.message : String(err),
              })
        );
        setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [api, grantId, initialGrantState, t]);

  // Live updates via GET /api/grants/:id/events?since=<rev>
  useEffect(() => {
    if (!grantState || grantState.grantId !== grantId) return;
    const unsubscribe = subscribeGrantEvents({
      api,
      grantId,
      getRevision: () => revisionRef.current,
      onRevisionChanged: async () => {
        try {
          const fresh = await api.getGrant(grantId);
          setGrantState(fresh);
          setNotice({
            tone: 'info',
            text: t('srvGrant.liveRefreshed', { rev: fresh.revision }),
          });
        } catch {
          // ignore transient refresh failure; next poll will retry
        }
      },
    });
    return unsubscribe;
  }, [api, grantId, grantState?.grantId, t]);

  // Key registration does not bump the server revision: poll drafts every few seconds.
  useEffect(() => {
    if (!grantState || grantState.grantId !== grantId || grantState.status !== 'draft') return;
    const timer = setInterval(() => {
      api
        .getGrant(grantId)
        .then((fresh) => setGrantState(fresh))
        .catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [api, grantId, grantState?.grantId, grantState?.status]);

  // Verify active bundle strictly client-side
  const activeBundle: Bundle | null =
    grantState?.status === 'active' ? grantState.bundle : null;

  const storedData: StoredData | null = useMemo(() => {
    if (!activeBundle) return null;
    return {
      journal: activeBundle.journal,
      decisions: activeBundle.decisions,
      head: activeBundle.head,
    };
  }, [activeBundle]);

  const journalVerify: JournalVerifyResult = useMemo(() => {
    if (!activeBundle) return { ok: false, errors: [] };
    const headCheck = verifyHeadMatchesJournal(activeBundle.journal, activeBundle.head);
    if (!headCheck.ok) {
      return { ok: false, errors: [headCheck.error] };
    }
    return verifyJournal(activeBundle.journal, activeBundle.decisions);
  }, [activeBundle]);

  const latestRules = useMemo(() => {
    if (!activeBundle) return null;
    return getLatestRulesFromJournal(activeBundle.journal);
  }, [activeBundle]);

  const state = journalVerify.ok ? journalVerify.state : undefined;
  const verdict = state?.verdict;
  const currentRulesHash = useMemo(() => {
    if (!latestRules) return '';
    if (verdict?.rulesHash) return verdict.rulesHash;
    try {
      return rulesHash(latestRules);
    } catch {
      return '';
    }
  }, [latestRules, verdict?.rulesHash]);

  // Auto-select member role if loaded key matches a member in active rules and user hasn't picked a role yet
  const loadedKeyMatch = useMemo(() => {
    if (!loadedKey || !latestRules) return null;
    return verifyOwnKeyMatchesMember({
      memberId: loadedKey.memberId,
      derivedPubkey: loadedKey.pubkey,
      currentRules: latestRules,
    });
  }, [loadedKey, latestRules]);

  const effectiveRole: ServerRole | null = useMemo(() => {
    if (selectedRole === 'coordinator' && !coordToken) return null;
    if (selectedRole) return selectedRole;
    if (loadedKeyMatch?.ok) return 'member';
    return null;
  }, [selectedRole, coordToken, loadedKeyMatch]);

  const decisionEntries = useMemo(() => {
    if (!activeBundle) return [];
    const out: Array<{ decision: Decision; hash: Hex; index: number }> = [];
    activeBundle.decisions.forEach((decision, idx) => {
      try {
        out.push({ decision, hash: decisionHash(decision), index: idx });
      } catch {
        // skip invalid defensively
      }
    });
    return out;
  }, [activeBundle]);

  const originalEntry = decisionEntries[0] ?? null;
  const activeEntry =
    decisionEntries.find((d) => d.hash === selectedHash) ?? originalEntry;
  const approvedEntry = verdict?.approvedHash
    ? decisionEntries.find((d) => d.hash === verdict.approvedHash) ?? null
    : null;
  const openRequestEntry = state?.openRequest
    ? decisionEntries.find((d) => d.hash === state.openRequest?.decisionHash) ?? null
    : null;

  const milestoneId =
    originalEntry?.decision.milestoneId ??
    grantState?.draft.milestoneId ??
    latestRules?.recusals[0]?.milestoneId ??
    'm1';

  const endorsements = useMemo(() => {
    if (!activeBundle || !latestRules || !journalVerify.ok) return null;
    try {
      return getCurrentPeriodEndorsements(activeBundle.journal, latestRules);
    } catch {
      return null;
    }
  }, [activeBundle, latestRules, journalVerify.ok]);

  const isRulesPending = state?.status === 'rules-pending';
  const needsFirstDecision =
    journalVerify.ok && decisionEntries.length === 0 && Boolean(currentRulesHash);
  const activeRulesMismatch = Boolean(
    activeEntry && currentRulesHash && activeEntry.decision.rulesHash !== currentRulesHash
  );

  const countedMembersForActive = useMemo(() => {
    const set = new Set<string>();
    if (!activeEntry || !verdict) return set;
    for (const v of verdict.perVote) {
      if (v.decisionHash === activeEntry.hash && v.status === 'counted') {
        set.add(v.memberId);
      }
    }
    return set;
  }, [activeEntry, verdict]);

  const countedApproversForActive = useMemo(() => [...countedMembersForActive], [countedMembersForActive]);

  const summaryTargetEntry = approvedEntry ?? openRequestEntry ?? activeEntry ?? null;
  const countedApproversForSummary = useMemo(() => {
    const seen = new Set<string>();
    const ids: string[] = [];
    if (!summaryTargetEntry || !verdict) return ids;
    for (const v of verdict.perVote) {
      if (
        v.decisionHash === summaryTargetEntry.hash &&
        v.status === 'counted' &&
        !seen.has(v.memberId)
      ) {
        seen.add(v.memberId);
        ids.push(v.memberId);
      }
    }
    return ids;
  }, [summaryTargetEntry, verdict]);

  const recusedMemberIds = useMemo(() => {
    if (!latestRules) return [];
    const set = new Set(
      latestRules.recusals
        .filter((r) => r.milestoneId === milestoneId)
        .map((r) => r.memberId)
    );
    return latestRules.members.filter((m) => set.has(m.id)).map((m) => m.id);
  }, [latestRules, milestoneId]);

  const signGate = useMemo(
    () =>
      canSignSelectedDecision(
        {
          journalOk: journalVerify.ok,
          allowed: state?.allowed,
          decision: activeEntry?.decision,
          currentRulesHash,
        },
        dict
      ),
    [journalVerify.ok, state?.allowed, activeEntry?.decision, currentRulesHash, dict]
  );

  const endorseGate = useMemo(
    () =>
      canEndorseCurrentRules(
        {
          journalOk: journalVerify.ok,
          allowed: state?.allowed,
          currentRulesHash,
        },
        dict
      ),
    [journalVerify.ok, state?.allowed, currentRulesHash, dict]
  );

  const signDisabledReason = useMemo(
    () =>
      getCommitteeSignDisabledReason(
        {
          journalOk: journalVerify.ok,
          status: state?.status,
          verdictStatus: verdict?.status,
          activeRulesMismatch,
          needsFirstDecision,
          endorsements,
          canApprove: signGate.ok,
        },
        dict
      ),
    [
      journalVerify.ok,
      state?.status,
      verdict?.status,
      activeRulesMismatch,
      needsFirstDecision,
      endorsements,
      signGate.ok,
      dict,
    ]
  );

  const canOpenRequest =
    journalVerify.ok &&
    journalVerify.errors.length === 0 &&
    verdict?.status === 'approved' &&
    Boolean(state?.allowed.includes('open-request')) &&
    Boolean(approvedEntry);

  const openReconcile = useMemo(() => {
    if (!journalVerify.ok || !state?.openRequest || !openRequestEntry) return null;
    return reconcile(state.openRequest.uri, openRequestEntry.decision);
  }, [journalVerify.ok, state?.openRequest, openRequestEntry]);

  const canShowOpenRequestVisual = canDisplayOpenRequest({
    openedInThisSession,
    status: state?.status,
    openRequest: state?.openRequest,
    openRequestDecision: openRequestEntry?.decision,
    openReconcile,
  });

  const openRequestDisabledReason = useMemo(
    () =>
      getOpenRequestDisabledReason(
        {
          journalVerify,
          endorsements,
          needsFirstDecision,
          canOpenRequest,
          activeDecisionHash: activeEntry?.hash,
        },
        dict
      ),
    [journalVerify, endorsements, needsFirstDecision, canOpenRequest, activeEntry?.hash, dict]
  );

  const activePaymentMemo = useMemo(() => {
    const target = openRequestEntry ?? approvedEntry;
    if (!target) return null;
    try {
      return paymentMemo(target.decision);
    } catch {
      return null;
    }
  }, [openRequestEntry, approvedEntry]);

  const verifyMemoTarget = approvedEntry ?? openRequestEntry ?? activeEntry;
  const walletMemoPlaceholder = useMemo(
    () =>
      buildMemoPlaceholder(
        {
          targetDecision: verifyMemoTarget?.decision,
          grantId,
          milestoneId,
          fallbackText: activeEntry?.decision.memo,
        },
        dict
      ),
    [verifyMemoTarget, grantId, milestoneId, activeEntry, dict]
  );

  const walletMemoResult = useMemo(() => {
    if (!journalVerify.ok || !verifyMemoTarget || walletMemoInput.trim().length === 0) return null;
    return checkWalletMemo(walletMemoInput, verifyMemoTarget.decision);
  }, [journalVerify.ok, verifyMemoTarget, walletMemoInput]);

  const verifyCliCommand = useMemo(() => {
    const file = `bundle-${grantId}-${milestoneId}.json`;
    return currentRulesHash
      ? `node cli/zgg.ts verify ${file} --expect-rules ${currentRulesHash}`
      : `node cli/zgg.ts verify ${file}`;
  }, [grantId, milestoneId, currentRulesHash]);

  const verdictDisplay = useMemo(
    () =>
      formatVerdictDisplay(
        verdict,
        {
          status: state?.status,
          endorsedCount: endorsements?.endorsedCount,
          threshold: endorsements?.threshold,
          activeDecisionHash: activeEntry?.hash,
        },
        dict
      ),
    [verdict, state?.status, endorsements?.endorsedCount, endorsements?.threshold, activeEntry?.hash, dict]
  );

  const flowStepper = useMemo(() => {
    if (!latestRules) return null;
    return buildFlowStepper(
      {
        journalVerify,
        rules: latestRules,
        milestoneId,
        endorsements,
        openedInThisSession,
        openReconcile,
        isDemoMode: false,
        needsFirstDecision,
        activeRulesMismatch,
        activeDecisionHash: activeEntry?.hash,
      },
      dict
    );
  }, [
    latestRules,
    journalVerify,
    milestoneId,
    endorsements,
    openedInThisSession,
    openReconcile,
    needsFirstDecision,
    activeRulesMismatch,
    activeEntry?.hash,
    dict,
  ]);

  const reconcileChecks = useMemo(() => {
    if (!openReconcile) return [];
    const has = (...codes: ReconcileProblem[]) =>
      codes.some((c) => openReconcile.problems.includes(c));
    return [
      {
        label: t('treasurer.reconcileCheck1'),
        ok: !has('uri-invalid', 'payment-count', 'extra-param'),
      },
      { label: t('treasurer.reconcileCheck2'), ok: !has('network') },
      { label: t('treasurer.reconcileCheck3'), ok: !has('no-orchard') },
      { label: t('treasurer.reconcileCheck4'), ok: !has('recipient') },
      { label: t('treasurer.reconcileCheck5'), ok: !has('amount') },
      {
        label: t('treasurer.reconcileCheck6'),
        ok: !has('memo', 'memo-missing', 'memo-too-long'),
      },
    ];
  }, [openReconcile, t]);

  // --- Server journal submission with 409 stale refetch ---
  const submitNextBundle = useCallback(
    async (
      nextData: StoredData,
      successKind: 'member-signed' | 'action-saved' = 'action-saved'
    ): Promise<{ ok: true; revision: number } | { ok: false; stale: boolean; message: string }> => {
      if (!grantState) {
        return { ok: false, stale: false, message: 'Grant not loaded.' };
      }
      const bundle = exportBundle(nextData.journal, nextData.decisions);
      setSyncing(true);
      try {
        const outcome = await submitJournalWithStaleHandling({
          api,
          grantId: grantState.grantId,
          baseRevision: grantState.revision,
          bundle,
        });
        if (outcome.ok) {
          setGrantState((prev) =>
            prev
              ? {
                  ...prev,
                  status: 'active',
                  bundle: outcome.bundle,
                  revision: outcome.revision,
                }
              : prev
          );
          setNotice({
            tone: 'success',
            text:
              successKind === 'member-signed'
                ? t('srvGrant.memberSignedNotice', { rev: outcome.revision })
                : t('srvGrant.actionSavedNotice', { rev: outcome.revision }),
          });
          return { ok: true, revision: outcome.revision };
        }
        if (outcome.stale) {
          setGrantState(outcome.latest);
          setOpenedInThisSession(false);
          const msg = t('srvGrant.staleConflict', { rev: outcome.latest.revision });
          setNotice({ tone: 'warn', text: msg });
          return { ok: false, stale: true, message: msg };
        }
        const msg = t('srvGrant.syncFailed', { error: outcome.error.message });
        setNotice({ tone: 'error', text: msg });
        return { ok: false, stale: false, message: msg };
      } finally {
        setSyncing(false);
      }
    },
    [api, grantState, t]
  );

  // --- Draft activation (coordinator) ---
  async function handleActivateDraft() {
    if (!grantState || !coordToken) return;
    setActivateError(null);
    const built = buildActivationBundle(grantState.grantId, grantState.draft);
    if (!built.ok) {
      setActivateError(built.errors.join('; '));
      return;
    }
    setActivating(true);
    try {
      await api.activateGrant(grantState.grantId, coordToken, built.bundle);
      const fresh = await api.getGrant(grantState.grantId);
      setGrantState(fresh);
      setNotice({ tone: 'success', text: t('srvInviteList.activatedNotice') });
    } catch (err) {
      setActivateError(err instanceof Error ? err.message : String(err));
    } finally {
      setActivating(false);
    }
  }

  // --- Committee member key handlers ---
  function handleCreateKey(rawMemberId: string) {
    setKeyError(null);
    setKeySuccess(null);
    const created = generateCommitteeKey(rawMemberId);
    if (!created.ok) {
      setKeyError({
        kind: 'i18n',
        key:
          created.code === 'crypto-unavailable'
            ? 'myKey.cryptoUnavailable'
            : 'myKey.invalidMemberId',
        technical: `code: my-key.${created.code} · ${created.reason}`,
      });
      return;
    }
    onSetLoadedKey(created.key);
    setKeyJustCreated(true);
  }

  async function handleLoadKeyFile(file: File) {
    setKeyError(null);
    setKeySuccess(null);
    let buffer: ArrayBuffer;
    try {
      buffer = await file.arrayBuffer();
    } catch {
      setKeyError({ kind: 'i18n', key: 'myKey.loadReadFailed' });
      return;
    }
    const decoded = decodeUtf8Strict(buffer);
    if (!decoded.ok) {
      setKeyError({ kind: 'i18n', key: 'myKey.loadInvalidUtf8' });
      return;
    }
    const parsed = parseCommitteeKeyFileText(decoded.text);
    if (!parsed.ok) {
      setKeyError({ kind: 'i18n', key: 'myKey.loadInvalidJson' });
      return;
    }
    onSetLoadedKey(parsed.key);
    setKeyJustCreated(false);
  }

  function handleLoadPastedKey(rawText: string): boolean {
    setKeyError(null);
    setKeySuccess(null);
    const parsed = parseCommitteeKeyFileText(rawText);
    if (!parsed.ok) {
      setKeyError({ kind: 'i18n', key: 'myKey.loadInvalidJson' });
      return false;
    }
    onSetLoadedKey(parsed.key);
    setKeyJustCreated(false);
    return true;
  }

  function handleDownloadKey() {
    if (!loadedKey) return;
    triggerJsonDownload(
      committeeKeyFilename(loadedKey.memberId),
      serializeCommitteeKeyFile(loadedKey)
    );
  }

  function handleForgetKey() {
    onSetLoadedKey(null);
    setKeyJustCreated(false);
    setKeyError(null);
    setKeySuccess(null);
  }

  async function handleOneClickSign() {
    if (!loadedKey || !latestRules || !storedData || syncing) return;
    setKeyError(null);
    setKeySuccess(null);
    setNotice(null);

    const transientKeyJson = JSON.stringify({
      memberId: loadedKey.memberId,
      secretKey: loadedKey.secretKey,
      pubkey: loadedKey.pubkey,
    });

    if (isRulesPending) {
      const result = applyOwnKeyRulesEndorsement({
        rawInput: transientKeyJson,
        mode: 'json',
        journalOk: journalVerify.ok,
        allowed: state?.allowed,
        currentRules: latestRules,
        currentRulesHash,
        data: storedData,
        at: new Date().toISOString(),
      });
      if (!result.ok) {
        setKeyError({ kind: 'own-key', code: result.code, reason: result.reason });
        return;
      }
      const synced = await submitNextBundle(result.nextData, 'member-signed');
      if (synced.ok) {
        setKeySuccess({
          title: t('advanced.endorsedRulesTitle', { name: result.member.name }),
          detail: t('advanced.appendedJournal'),
          memberId: result.member.id,
        });
      }
      return;
    }

    const result = applyOwnKeyApproval({
      rawInput: transientKeyJson,
      mode: 'json',
      journalOk: journalVerify.ok,
      allowed: state?.allowed,
      currentRules: latestRules,
      currentRulesHash,
      decision: activeEntry?.decision,
      data: storedData,
      at: new Date().toISOString(),
    });
    if (!result.ok) {
      setKeyError({ kind: 'own-key', code: result.code, reason: result.reason });
      return;
    }
    const synced = await submitNextBundle(result.nextData, 'member-signed');
    if (synced.ok) {
      const formatted = formatApprovalSuccess(
        {
          scope: 'own-key',
          memberName: result.member.name,
          decisionHash: result.decisionHash,
          isRecused: result.isRecused,
          milestoneId,
        },
        dict
      );
      setKeySuccess({
        title: formatted.title,
        detail: formatted.detail,
        memberId: result.member.id,
      });
    }
  }

  // --- Coordinator first decision action (if active grant has 0 decisions) ---
  async function handleAddFirstDecision(e: FormEvent) {
    e.preventDefault();
    if (!latestRules || !storedData || syncing) return;
    setNewDecisionErrors([]);
    const result = applyAddFirstDecision({
      journalOk: journalVerify.ok,
      rules: latestRules,
      currentRulesHash,
      milestoneId: newDecisionMilestoneId.trim() || milestoneId,
      recipient: newDecisionRecipient,
      amountTaz: newDecisionAmountTaz,
      memo: newDecisionMemo,
      data: storedData,
    });
    if (!result.ok) {
      setNewDecisionErrors(result.errors.map((err) => ({ kind: 'decision', rawError: err })));
      return;
    }
    const synced = await submitNextBundle(result.nextData);
    if (synced.ok) {
      setSelectedHash(result.decisionHash);
      setNewDecisionRecipient('');
      setNewDecisionAmountTaz('');
      setNewDecisionMemo('');
      const msg = formatFirstDecisionNotice(
        {
          decisionHash: result.decisionHash,
          amountZat: result.decision.amountZat,
          verify: result.verify,
        },
        dict
      );
      setNotice(msg);
    }
  }

  // --- Treasurer actions ---
  async function handleOpenPaymentRequest() {
    if (!canOpenRequest || !approvedEntry || !storedData || syncing) return;
    setTreasurerError(null);
    setNotice(null);
    try {
      const uri = buildRequest(approvedEntry.decision);
      const recCheck = checkOpenRequestReconcile(uri, approvedEntry.decision);
      if (!recCheck.ok) {
        setTreasurerError(recCheck.error);
        return;
      }
      const nextJournal = appendEntry(
        storedData.journal,
        'request-opened',
        { decisionHash: approvedEntry.hash, uri },
        new Date().toISOString()
      );
      const check = verifyJournal(nextJournal, storedData.decisions);
      if (!check.ok || check.state?.status !== 'request-open' || check.errors.length > 0) {
        setTreasurerError(check.errors.join('; ') || 'Could not open payment request.');
        return;
      }
      const nextData: StoredData = {
        journal: nextJournal,
        decisions: storedData.decisions,
        head: computeJournalHead(nextJournal),
      };
      const synced = await submitNextBundle(nextData);
      if (synced.ok) {
        setOpenedInThisSession(true);
      }
    } catch (err) {
      setTreasurerError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleClaimPaid(e: FormEvent) {
    e.preventDefault();
    if (!journalVerify.ok || !state?.allowed.includes('claim-paid') || !storedData || syncing) {
      return;
    }
    setTreasurerError(null);
    setTxidError(null);
    const checkedTxid = validateTxidInput(txidInput, isDemoTxid);
    if (!checkedTxid.ok) {
      setTxidError({ kind: 'txid', rawError: checkedTxid.error });
      return;
    }
    const nextJournal = appendEntry(
      storedData.journal,
      'paid-claimed',
      { txid: checkedTxid.txid, demo: checkedTxid.demo },
      new Date().toISOString()
    );
    const check = verifyJournal(nextJournal, storedData.decisions);
    if (!check.ok || check.errors.length > 0) {
      setTxidError({ kind: 'txid', rawError: check.errors.join('; ') });
      return;
    }
    const nextData: StoredData = {
      journal: nextJournal,
      decisions: storedData.decisions,
      head: computeJournalHead(nextJournal),
    };
    const synced = await submitNextBundle(nextData);
    if (synced.ok) {
      setTxidInput('');
      setIsDemoTxid(false);
      setOpenedInThisSession(false);
    }
  }

  async function handleCancelRequest(e: FormEvent) {
    e.preventDefault();
    if (!journalVerify.ok || !state?.allowed.includes('cancel') || !storedData || syncing) return;
    setTreasurerError(null);
    const reason = cancelReason.trim();
    if (!reason) {
      setTreasurerError(t('notice.provideCancelReason'));
      return;
    }
    const nextJournal = appendEntry(
      storedData.journal,
      'cancelled',
      { reason },
      new Date().toISOString()
    );
    const check = verifyJournal(nextJournal, storedData.decisions);
    if (!check.ok || check.errors.length > 0) {
      setTreasurerError(check.errors.join('; '));
      return;
    }
    const nextData: StoredData = {
      journal: nextJournal,
      decisions: storedData.decisions,
      head: computeJournalHead(nextJournal),
    };
    const synced = await submitNextBundle(nextData);
    if (synced.ok) {
      setCancelReason('');
      setOpenedInThisSession(false);
    }
  }

  async function handleCloseMilestone() {
    if (!journalVerify.ok || !state?.allowed.includes('close') || !storedData || syncing) return;
    setTreasurerError(null);
    const nextJournal = appendEntry(
      storedData.journal,
      'closed',
      {},
      new Date().toISOString()
    );
    const check = verifyJournal(nextJournal, storedData.decisions);
    if (!check.ok || check.errors.length > 0) {
      setTreasurerError(check.errors.join('; '));
      return;
    }
    const nextData: StoredData = {
      journal: nextJournal,
      decisions: storedData.decisions,
      head: computeJournalHead(nextJournal),
    };
    const synced = await submitNextBundle(nextData);
    if (synced.ok) {
      setOpenedInThisSession(false);
    }
  }

  // --- Export bundle.json (stays for auditors / CLI) ---
  function handleExportBundle() {
    if (!storedData || !journalVerify.ok) return;
    const built = buildVerifiedExportBundle(storedData);
    if (!built.ok) {
      setNotice({ tone: 'error', text: built.error });
      return;
    }
    const filename = `bundle-${grantId}-${milestoneId}.json`;
    triggerJsonDownload(filename, `${JSON.stringify(built.bundle, null, 2)}\n`);
    setNotice({
      tone: 'success',
      text: t('notice.exported', {
        filename,
        seq: built.bundle.head.seq,
        hash: shortHash(built.bundle.head.hash),
      }),
    });
  }

  const resolvedKeyError: ReadableError | null = useMemo(
    () => (keyError ? resolveErrorDescriptor(keyError, dict) : null),
    [keyError, dict]
  );
  const resolvedTxidError: ReadableError | null = useMemo(
    () => (txidError ? resolveErrorDescriptor(txidError, dict) : null),
    [txidError, dict]
  );

  const activeBadge =
    grantState?.status === 'draft'
      ? { label: t('srvGrant.draftBadge'), color: 'yellow' as MantineColor }
      : grantState?.status === 'active'
        ? statusBadgeTone(
            journalVerify.ok,
            state?.status,
            openedInThisSession,
            verdict?.status,
            t
          )
        : null;

  const markSentDisabledReason = getMarkSentDisabledReason(
    {
      allowedClaimPaid: Boolean(state?.allowed.includes('claim-paid')),
      hasTxidInput: txidInput.trim().length > 0,
      isDemoTxid,
    },
    dict
  );

  const memberAlreadyEndorsed = Boolean(
    loadedKey &&
      loadedKeyMatch?.ok &&
      endorsements?.endorsedMemberIds.includes(loadedKey.memberId)
  );
  const memberAlreadyApproved = Boolean(
    loadedKey && loadedKeyMatch?.ok && countedMembersForActive.has(loadedKey.memberId)
  );
  const memberIsRecused = Boolean(
    loadedKey && loadedKeyMatch?.ok && recusedMemberIds.includes(loadedKey.memberId)
  );

  const roleNextStep = useMemo(() => {
    if (!effectiveRole || !latestRules) return null;
    return buildRoleNextStepText(
      {
        role: effectiveRole,
        status: state?.status,
        isDemoMode: false,
        isServerGrant: true,
        needsFirstDecision,
        isRulesPending,
        hasLoadedKey: Boolean(loadedKey),
        loadedMemberId: loadedKey?.memberId ?? null,
        loadedKeyMatchesGrant: Boolean(loadedKeyMatch?.ok),
        memberIsRecused,
        memberAlreadyEndorsed,
        memberAlreadyApproved,
        openedInThisSession,
        canShowOpenRequestVisual,
        requestFailedReconcile: Boolean(openReconcile && !openReconcile.ok),
        memoMatches: walletMemoResult?.status === 'matches',
      },
      t
    );
  }, [
    effectiveRole,
    latestRules,
    state?.status,
    needsFirstDecision,
    isRulesPending,
    loadedKey,
    loadedKeyMatch?.ok,
    memberIsRecused,
    memberAlreadyEndorsed,
    memberAlreadyApproved,
    openedInThisSession,
    canShowOpenRequestVisual,
    openReconcile,
    walletMemoResult?.status,
    t,
  ]);

  const roleOptions: Array<{
    role: ServerRole;
    title: string;
    desc: string;
    color: MantineColor;
    icon: React.ReactNode;
  }> = useMemo(() => {
    const base: Array<{
      role: ServerRole;
      title: string;
      desc: string;
      color: MantineColor;
      icon: React.ReactNode;
    }> = [
      {
        role: 'member',
        title: t('srvGrant.roleMember'),
        desc:
          loadedKey && loadedKeyMatch?.ok
            ? t('srvGrant.roleMemberMatched', { id: loadedKey.memberId })
            : t('srvGrant.roleMemberUnloaded'),
        color: 'teal',
        icon: <CommitteeIcon size={20} />,
      },
      {
        role: 'treasurer',
        title: t('srvGrant.roleTreasurer'),
        desc: t('entry.treasurerDesc'),
        color: 'orange',
        icon: <TreasurerIcon size={20} />,
      },
      {
        role: 'auditor',
        title: t('srvGrant.roleAuditor'),
        desc: t('entry.auditorDesc'),
        color: 'grape',
        icon: <AuditorIcon size={20} />,
      },
    ];
    if (coordToken) {
      base.push({
        role: 'coordinator',
        title: t('srvGrant.roleCoordinator'),
        desc: t('roleView.coordinator.helper'),
        color: 'blue',
        icon: <SlidersIcon size={20} />,
      });
    }
    return base;
  }, [coordToken, loadedKey, loadedKeyMatch?.ok, t]);

  const newDecisionTazPreview = useMemo(() => {
    if (!needsFirstDecision || newDecisionAmountTaz.trim().length === 0) return null;
    return tazToZat(newDecisionAmountTaz);
  }, [needsFirstDecision, newDecisionAmountTaz]);

  const newDecisionMemoBytes = useMemo(() => {
    if (!needsFirstDecision) return 0;
    return estimatePaymentMemoBytes(
      grantId,
      newDecisionMilestoneId.trim() || milestoneId,
      newDecisionMemo
    );
  }, [needsFirstDecision, grantId, newDecisionMilestoneId, milestoneId, newDecisionMemo]);

  const newDecisionMemoPii = useMemo(
    () =>
      needsFirstDecision
        ? detectMemoPii(newDecisionMemo, dict)
        : { hasWarning: false, kinds: [], message: null },
    [needsFirstDecision, newDecisionMemo, dict]
  );

  const firstDecisionFormNode = needsFirstDecision ? (
    <Paper withBorder p="md" radius="md">
      <form onSubmit={handleAddFirstDecision} data-testid="srv-first-decision-form">
        <Stack gap="sm">
          <Text fw={700} size="sm">
            {t('newDecision.title', { grant: grantId })}
          </Text>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <TextInput
              label={t('newDecision.milestoneLabel')}
              classNames={{ input: 'mono' }}
              value={newDecisionMilestoneId}
              onChange={(e) => setNewDecisionMilestoneId(e.currentTarget.value)}
              required
            />
            <TextInput
              label={t('newDecision.amountLabel')}
              placeholder={t('newDecision.amountPlaceholder')}
              classNames={{ input: 'mono' }}
              value={newDecisionAmountTaz}
              onChange={(e) => setNewDecisionAmountTaz(e.currentTarget.value)}
              error={
                newDecisionTazPreview && !newDecisionTazPreview.ok
                  ? formatTazError(newDecisionTazPreview.error, dict).message
                  : undefined
              }
              required
            />
          </SimpleGrid>
          <TextInput
            label={t('newDecision.recipientLabel')}
            placeholder={t('newDecision.recipientPlaceholder')}
            classNames={{ input: 'mono' }}
            value={newDecisionRecipient}
            onChange={(e) => setNewDecisionRecipient(e.currentTarget.value)}
            required
          />
          <TextInput
            label={t('newDecision.memoLabel', {
              bytes: newDecisionMemoBytes,
              max: MAX_MEMO_BYTES,
            })}
            value={newDecisionMemo}
            onChange={(e) => setNewDecisionMemo(e.currentTarget.value)}
          />
          {newDecisionMemoPii.hasWarning && newDecisionMemoPii.message && (
            <Alert color="yellow" variant="light" title={t('newDecision.piiTitle')}>
              <Text size="sm">{newDecisionMemoPii.message}</Text>
            </Alert>
          )}
          {newDecisionErrors.length > 0 && (
            <Alert color="red" variant="light" role="alert">
              <Stack gap={4}>
                {newDecisionErrors.map((err, i) => (
                  <Text key={i} size="sm">
                    {resolveErrorDescriptor(err, dict).message}
                  </Text>
                ))}
              </Stack>
            </Alert>
          )}
          <Group>
            <Button type="submit" size="xs" variant="filled" disabled={syncing}>
              {t('newDecision.submit')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Paper>
  ) : null;

  return (
    <Container
      size={1120}
      py="md"
      px="md"
      className="zgg-app-container"
      data-testid="server-grant-page"
    >
      <Stack gap="md">
        <ServerShellHeader
          lang={lang}
          setLang={setLang}
          t={t}
          onNavigate={onNavigate}
          subtitle={
            <Group gap="xs" wrap="wrap">
              <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                {t('header.grantLabel')}
              </Text>
              <code className="mono">{grantId}</code>
              {grantState && (
                <Badge color="gray" variant="light" size="xs" data-testid="server-revision-badge">
                  {t('srvGrant.activeBadge', { rev: grantState.revision })}
                </Badge>
              )}
              {effectiveRole && (
                <Badge
                  color={roleBadgeColor(effectiveRole)}
                  variant="light"
                  size="sm"
                  data-testid="server-role-badge"
                >
                  {formatRoleBadgeLabel(
                    effectiveRole,
                    loadedKeyMatch?.ok ? loadedKey?.memberId ?? null : null,
                    t
                  )}
                </Badge>
              )}
            </Group>
          }
          rightSlot={
            <Group gap="xs" wrap="wrap">
              {activeBadge && (
                <Badge
                  color={activeBadge.color}
                  variant="light"
                  size="md"
                  data-testid="server-grant-status"
                >
                  {activeBadge.label}
                </Badge>
              )}
              {grantState?.status === 'active' && journalVerify.ok && (
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  data-testid="server-export-bundle-btn"
                  onClick={handleExportBundle}
                >
                  {t('action.exportBundle')}
                </Button>
              )}
            </Group>
          }
        />

        {notice && (
          <Alert
            color={
              notice.tone === 'success'
                ? 'teal'
                : notice.tone === 'warn'
                  ? 'yellow'
                  : notice.tone === 'error'
                    ? 'red'
                    : 'blue'
            }
            variant="light"
            role="status"
            withCloseButton
            closeButtonLabel={t('common.dismiss')}
            onClose={() => setNotice(null)}
            data-testid="server-grant-notice"
          >
            <Text size="sm">{notice.text}</Text>
          </Alert>
        )}

        {loading ? (
          <Card padding="lg" withBorder radius="lg">
            <Text size="sm" c="dimmed">
              {t('srvGrant.loading', { grant: grantId })}
            </Text>
          </Card>
        ) : loadError ? (
          <Alert color="red" variant="light" role="alert" data-testid="server-grant-load-error">
            <Text size="sm">{loadError}</Text>
          </Alert>
        ) : !grantState ? null : grantState.status === 'draft' ? (
          <DraftKeySetupCard
            grantState={grantState}
            invites={cachedInvites}
            coordToken={coordToken}
            isActivating={activating}
            activateError={activateError}
            onActivate={() => {
              void handleActivateDraft();
            }}
            t={t}
          />
        ) : !journalVerify.ok || !latestRules ? (
          <Alert
            color="red"
            variant="light"
            role="alert"
            icon={<XCircleIcon size={18} />}
            title={t('srvGrant.corruptBundle')}
            data-testid="server-corrupt-bundle"
          >
            <Stack gap={4}>
              {journalVerify.errors.map((err, i) => (
                <Text key={i} size="sm">
                  {err}
                </Text>
              ))}
            </Stack>
          </Alert>
        ) : (
          <Stack gap="md">
            {/* Role chooser limited to: Committee member, Treasurer, Recipient & auditor, Coordinator (if token stored) */}
            <Card padding="md" withBorder radius="lg" data-testid="server-role-chooser">
              <Stack gap="sm">
                <Stack gap={2}>
                  <Title order={2} size="h5">
                    {t('srvGrant.chooseRoleHeading')}
                  </Title>
                  <Text size="xs" c="dimmed">
                    {t('srvGrant.chooseRoleSubline')}
                  </Text>
                </Stack>
                <SimpleGrid cols={{ base: 1, sm: 2, md: roleOptions.length }} spacing="xs">
                  {roleOptions.map((opt) => {
                    const isActive = effectiveRole === opt.role;
                    return (
                      <UnstyledButton
                        key={opt.role}
                        type="button"
                        data-testid={`server-role-card-${opt.role}`}
                        aria-pressed={isActive}
                        onClick={() => setSelectedRole(opt.role)}
                        style={{ width: '100%', display: 'flex' }}
                      >
                        <Paper
                          withBorder
                          p="sm"
                          radius="md"
                          className="zgg-role-card"
                          data-active={isActive ? 'true' : undefined}
                          style={{ width: '100%' }}
                        >
                          <Group align="flex-start" gap="xs" wrap="nowrap">
                            <ThemeIcon color={opt.color} variant="light" size={34} radius="md">
                              {opt.icon}
                            </ThemeIcon>
                            <Stack gap={2} style={{ minWidth: 0 }}>
                              <Text fw={600} size="sm">
                                {opt.title}
                              </Text>
                              <Text size="xs" c="dimmed">
                                {opt.desc}
                              </Text>
                            </Stack>
                          </Group>
                        </Paper>
                      </UnstyledButton>
                    );
                  })}
                </SimpleGrid>
              </Stack>
            </Card>

            {/* Progress stepper + role-aware next step */}
            {flowStepper && (
              <Paper withBorder p="sm" radius="md" data-testid="server-progress-stepper">
                <Stack gap="xs">
                  <Group gap="xs" wrap="wrap">
                    {flowStepper.steps.map((step) => (
                      <Badge
                        key={step.id}
                        color={
                          step.state === 'done'
                            ? 'teal'
                            : step.state === 'current'
                              ? 'zcash'
                              : step.state === 'blocked'
                                ? 'red'
                                : 'gray'
                        }
                        variant={step.state === 'upcoming' ? 'outline' : 'light'}
                        size="sm"
                      >
                        {step.label}
                      </Badge>
                    ))}
                  </Group>
                  {roleNextStep && (
                    <Text size="xs" fw={500} data-testid="server-next-step">
                      {roleNextStep}
                    </Text>
                  )}
                </Stack>
              </Paper>
            )}

            {/* === Committee member view === */}
            {effectiveRole === 'member' && (
              <MemberView
                rules={latestRules}
                milestoneId={milestoneId}
                isRulesPending={isRulesPending}
                endorsedMemberIds={endorsements?.endorsedMemberIds ?? []}
                countedApproverIds={countedApproversForActive}
                recusedMemberIds={recusedMemberIds}
                loadedMemberId={loadedKey?.memberId ?? null}
                loadedKeyMatchesGrant={Boolean(loadedKeyMatch?.ok)}
                memberAlreadyDone={
                  isRulesPending ? memberAlreadyEndorsed : memberAlreadyApproved
                }
                needsFirstDecision={needsFirstDecision}
                activeEntry={activeEntry}
                decisionEntries={decisionEntries}
                isServerGrant
                onExportBundle={handleExportBundle}
                onSelectVersion={setSelectedHash}
                t={t}
                committeeKeyPanelNode={
                  <Stack gap="xs">
                    {!loadedKey && (
                      <Alert
                        color="blue"
                        variant="light"
                        icon={<InfoCircleIcon size={16} />}
                      >
                        <Text size="xs">{t('srvGrant.memberNoKeyHint')}</Text>
                      </Alert>
                    )}
                    <CommitteeKeyPanel
                      loadedKey={loadedKey}
                      justCreated={keyJustCreated}
                      rememberOnDevice={rememberKey}
                      currentRules={latestRules}
                      isRulesPending={isRulesPending}
                      canEndorseRules={endorseGate.ok && !syncing}
                      canApprove={signGate.ok && !syncing}
                      alreadyEndorsed={memberAlreadyEndorsed}
                      alreadyApproved={memberAlreadyApproved}
                      signDisabledReason={signDisabledReason}
                      endorseDisabledReason={endorseGate.ok ? null : endorseGate.reason}
                      isDemoMode={false}
                      highlightCreateWhenEmpty={false}
                      panelError={resolvedKeyError}
                      panelSuccess={keySuccess}
                      onCreateKey={handleCreateKey}
                      onLoadKeyFile={(file) => {
                        void handleLoadKeyFile(file);
                      }}
                      onLoadPastedKey={handleLoadPastedKey}
                      onDownloadKey={handleDownloadKey}
                      onToggleRemember={onToggleRememberKey}
                      onForgetKey={handleForgetKey}
                      onOneClickSign={() => {
                        void handleOneClickSign();
                      }}
                      t={t}
                      dict={dict}
                    />
                    <Text size="xs" c="dimmed">
                      {t('srvGrant.memberOtherSigned')}
                    </Text>
                  </Stack>
                }
              />
            )}

            {/* === Treasurer view === */}
            {effectiveRole === 'treasurer' && (
              <Card padding="lg" withBorder radius="lg" data-testid="server-role-view-treasurer">
                <Stack gap="lg">
                  <TreasurerApprovalSummary
                    rules={latestRules}
                    milestoneId={milestoneId}
                    status={state?.status}
                    countedApproverIds={countedApproversForSummary}
                    recusedMemberIds={recusedMemberIds}
                    targetDecision={summaryTargetEntry?.decision ?? null}
                    onExportBundle={handleExportBundle}
                    t={t}
                  />

                  {treasurerError && (
                    <Alert color="red" variant="light" role="alert">
                      <Text size="sm">{treasurerError}</Text>
                    </Alert>
                  )}

                  {/* Open payment request */}
                  <Stack gap="xs">
                    <Group gap="xs" wrap="wrap">
                      <Button
                        type="button"
                        size="sm"
                        variant={canOpenRequest ? 'filled' : 'default'}
                        disabled={!canOpenRequest || syncing}
                        data-testid="srv-open-payment-request-btn"
                        onClick={() => {
                          void handleOpenPaymentRequest();
                        }}
                      >
                        {t('action.openPaymentRequest')}
                      </Button>
                    </Group>
                    {!canOpenRequest && openRequestDisabledReason && (
                      <Text size="xs" c="dimmed">
                        {openRequestDisabledReason}
                      </Text>
                    )}
                  </Stack>

                  {/* Reconciliation notice if request-open was not opened in this session */}
                  {state?.status === 'request-open' && !canShowOpenRequestVisual && (
                    <Alert
                      color="yellow"
                      variant="light"
                      icon={<AlertTriangleIcon size={16} />}
                      data-testid="srv-reconciliation-banner"
                      title={t('treasurer.reconcileTitle')}
                    >
                      <Text size="sm">{t('treasurer.reconcileText')}</Text>
                    </Alert>
                  )}

                  {/* Checked ZIP-321 link & QR when opened in this session */}
                  {canShowOpenRequestVisual && state?.openRequest && (
                    <Paper withBorder p="md" radius="md" data-testid="srv-open-request-visual">
                      <Stack gap="md">
                        <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
                          <Stack gap="xs" style={{ flex: '1 1 280px', minWidth: 0 }}>
                            <Title order={3} size="h5">
                              {t('treasurer.approvedTitle')}
                            </Title>
                            <Group gap="xs" wrap="wrap">
                              <Button
                                component="a"
                                href={state.openRequest.uri}
                                size="sm"
                                variant="filled"
                                data-testid="srv-zcash-link"
                              >
                                {t('action.openWallet')}
                              </Button>
                              <CopyButton value={state.openRequest.uri} timeout={1600}>
                                {({ copied, copy }) => (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="default"
                                    leftSection={
                                      copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />
                                    }
                                    onClick={copy}
                                  >
                                    {copied ? t('common.copied') : t('action.copyUri')}
                                  </Button>
                                )}
                              </CopyButton>
                            </Group>
                            {activePaymentMemo && (
                              <Text size="xs" c="dimmed" className="mono break-all">
                                {activePaymentMemo}
                              </Text>
                            )}
                            <Stack gap={2}>
                              {reconcileChecks.map((chk, idx) => (
                                <Group key={idx} gap={6}>
                                  {chk.ok ? (
                                    <CheckCircleIcon size={13} />
                                  ) : (
                                    <XCircleIcon size={13} />
                                  )}
                                  <Text size="xs">{chk.label}</Text>
                                </Group>
                              ))}
                            </Stack>
                          </Stack>
                          <Box>
                            <QrCode value={state.openRequest.uri} />
                          </Box>
                        </Group>
                      </Stack>
                    </Paper>
                  )}

                  {/* Mark as sent (paid-claimed) & Cancel request */}
                  {state?.status === 'request-open' && (
                    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
                      <Paper withBorder p="md" radius="md">
                        <form onSubmit={handleClaimPaid} data-testid="srv-claim-paid-form">
                          <Stack gap="sm">
                            <Title order={3} size="h5">
                              {t('treasurer.recordPayment')}
                            </Title>
                            <TextInput
                              size="xs"
                              label={t('treasurer.txidLabel')}
                              placeholder={t('treasurer.txidPlaceholder')}
                              classNames={{ input: 'mono' }}
                              data-testid="srv-txid-input"
                              value={txidInput}
                              onChange={(e) => setTxidInput(e.currentTarget.value)}
                            />
                            <Checkbox
                              size="xs"
                              checked={isDemoTxid}
                              onChange={(e) => setIsDemoTxid(e.currentTarget.checked)}
                              label={t('treasurer.demoTxidCheckbox')}
                            />
                            {resolvedTxidError && (
                              <Alert color="red" variant="light" role="alert">
                                <Text size="xs">{resolvedTxidError.message}</Text>
                              </Alert>
                            )}
                            <Button
                              type="submit"
                              size="xs"
                              variant="filled"
                              disabled={Boolean(markSentDisabledReason) || syncing}
                              data-testid="srv-mark-sent-btn"
                            >
                              {t('action.markSent')}
                            </Button>
                            {markSentDisabledReason && (
                              <Text size="xs" c="dimmed">
                                {markSentDisabledReason}
                              </Text>
                            )}
                          </Stack>
                        </form>
                      </Paper>

                      <Paper withBorder p="md" radius="md">
                        <form onSubmit={handleCancelRequest} data-testid="srv-cancel-request-form">
                          <Stack gap="sm">
                            <Title order={3} size="h5">
                              {t('action.cancelRequest')}
                            </Title>
                            <TextInput
                              size="xs"
                              label={t('treasurer.reasonLabel')}
                              placeholder={t('treasurer.reasonPlaceholder')}
                              value={cancelReason}
                              onChange={(e) => setCancelReason(e.currentTarget.value)}
                            />
                            <Button
                              type="submit"
                              size="xs"
                              variant="light"
                              color="red"
                              disabled={cancelReason.trim().length === 0 || syncing}
                            >
                              {t('action.cancelRequest')}
                            </Button>
                          </Stack>
                        </form>
                      </Paper>
                    </SimpleGrid>
                  )}

                  {/* Close milestone */}
                  {state?.status === 'sent-claimed' && (
                    <Group>
                      <Button
                        type="button"
                        size="sm"
                        variant="filled"
                        disabled={syncing}
                        data-testid="srv-close-milestone-btn"
                        onClick={() => {
                          void handleCloseMilestone();
                        }}
                      >
                        {t('action.closeMilestone')}
                      </Button>
                    </Group>
                  )}
                </Stack>
              </Card>
            )}

            {/* === Recipient & auditor view === */}
            {effectiveRole === 'auditor' && (
              <Stack gap="md" data-testid="server-role-view-auditor">
                <AuditorOutcomeSummary
                  rules={latestRules}
                  milestoneId={milestoneId}
                  status={state?.status}
                  statusLabel={activeBadge?.label ?? ''}
                  statusColor={activeBadge?.color ?? 'blue'}
                  countedApproverIds={countedApproversForSummary}
                  recusedMemberIds={recusedMemberIds}
                  claim={state?.claim}
                  targetDecision={summaryTargetEntry?.decision ?? null}
                  t={t}
                />

                <Card padding="lg" withBorder radius="lg">
                  <Stack gap="md">
                    <Title order={3} size="h4">
                      {t('verify.heading')}
                    </Title>
                    <Textarea
                      autosize
                      minRows={3}
                      label={t('verify.label')}
                      placeholder={walletMemoPlaceholder}
                      classNames={{ input: 'mono' }}
                      data-testid="srv-wallet-memo-input"
                      value={walletMemoInput}
                      onChange={(e) => setWalletMemoInput(e.currentTarget.value)}
                    />
                    {walletMemoResult && verifyMemoTarget && (
                      <Alert
                        color={walletMemoResult.status === 'matches' ? 'teal' : 'red'}
                        variant="light"
                        role="status"
                        title={
                          formatMemoCheckFeedback(
                            walletMemoResult,
                            verifyMemoTarget.hash,
                            dict
                          ).title
                        }
                      >
                        <Text size="sm">
                          {
                            formatMemoCheckFeedback(
                              walletMemoResult,
                              verifyMemoTarget.hash,
                              dict
                            ).guidance
                          }
                        </Text>
                      </Alert>
                    )}

                    <Divider />

                    <Paper withBorder p="md" radius="md" data-testid="srv-auditor-cli-card">
                      <Stack gap="xs">
                        <Group justify="space-between" align="center" wrap="wrap">
                          <Group gap="xs">
                            <TerminalIcon size={16} />
                            <Text fw={700} size="sm">
                              {t('auditor.cliHeading')}
                            </Text>
                          </Group>
                          <Group gap="xs">
                            <Button
                              type="button"
                              size="xs"
                              variant="filled"
                              onClick={handleExportBundle}
                            >
                              {t('action.exportBundle')}
                            </Button>
                            <CopyButton value={verifyCliCommand} timeout={1600}>
                              {({ copied, copy }) => (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="default"
                                  leftSection={
                                    copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />
                                  }
                                  onClick={copy}
                                >
                                  {copied ? t('common.copied') : t('common.copy')}
                                </Button>
                              )}
                            </CopyButton>
                          </Group>
                        </Group>
                        <code className="mono break-all" style={{ fontSize: '0.82rem' }}>
                          {verifyCliCommand}
                        </code>
                      </Stack>
                    </Paper>
                  </Stack>
                </Card>
              </Stack>
            )}

            {/* === Coordinator view (ONLY available when coordToken is stored) === */}
            {effectiveRole === 'coordinator' && coordToken && (
              <CoordinatorView
                rules={latestRules}
                milestoneId={milestoneId}
                status={state?.status}
                verdict={verdict}
                verdictBadgeText={verdictDisplay.text}
                verdictBadgeColor={
                  verdictDisplay.tone === 'success'
                    ? 'teal'
                    : verdictDisplay.tone === 'danger'
                      ? 'red'
                      : verdictDisplay.tone === 'warn'
                        ? 'yellow'
                        : 'blue'
                }
                endorsedMemberIds={endorsements?.endorsedMemberIds ?? []}
                countedApproverIds={countedApproversForActive}
                recusedMemberIds={recusedMemberIds}
                needsFirstDecision={needsFirstDecision}
                creatingGrant={false}
                canStartNewGrant={true}
                activeEntry={activeEntry}
                decisionEntries={decisionEntries}
                tallyCountForActive={countedApproversForActive.length}
                firstDecisionFormNode={firstDecisionFormNode}
                onStartNewGrant={() => onNavigate({ kind: 'create' })}
                onExportBundle={handleExportBundle}
                onSelectVersion={setSelectedHash}
                t={t}
              />
            )}
          </Stack>
        )}
      </Stack>
    </Container>
  );
}
