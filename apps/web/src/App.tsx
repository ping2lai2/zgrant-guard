import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ClipboardEvent, DragEvent, FormEvent, ReactNode } from 'react';
import {
  Accordion,
  ActionIcon,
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
  MantineProvider,
  Modal,
  NativeSelect,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Tabs,
  Text,
  Textarea,
  TextInput,
  ThemeIcon,
  Title,
  UnstyledButton,
  useComputedColorScheme,
  useMantineColorScheme,
} from '@mantine/core';
import type { MantineColor } from '@mantine/core';
import { zggCssVariablesResolver, zggTheme } from './theme.ts';
import {
  MAX_MEMO_BYTES,
  appendEntry,
  buildRequest,
  checkWalletMemo,
  decisionHash,
  diffDecisions,
  entryHash,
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
  clearMilestoneDraft,
  commitSnapshotMutation,
  computeJournalHead,
  countApprovalsByRulesPeriod,
  createInitialDemoData,
  decodeUtf8Strict,
  evaluatePendingImportConfirmation,
  readMilestoneDraft,
  readStorageSnapshot,
  saveMilestoneDraft,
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
  classifyCurrentPeriodApprovals,
  detectMemoPii,
  formatPendingImportNotice,
  formatRecusalNotice,
  formatRulesPendingText,
  formatVerdictDisplay,
  getCurrentPeriodEndorsements,
  hasRecordedApprovalInCurrentPeriod,
  validateTxidInput,
} from './real-mode.ts';
import {
  MAX_GRANT_MEMBERS,
  MIN_GRANT_MEMBERS,
  applyAddFirstDecision,
  applyOwnKeyApproval,
  applyOwnKeyRulesEndorsement,
  buildMemoPlaceholder,
  canStartNewGrant,
  createNewGrantData,
  estimatePaymentMemoBytes,
  formatFirstDecisionNotice,
  formatTaz,
  hasAnyDemoPubkey,
  inspectOwnKey,
  isDemoModeRules,
  tazToZat,
  verifyOwnKeyMatchesMember,
  zatToTaz,
} from './grant-flow.ts';
import type { NewGrantMemberInput, NewGrantRecusalInput } from './grant-flow.ts';
import {
  buildFlowStepper,
  formatCommitteePlainSummary,
  formatApprovalSuccess,
  formatRulesEndorsedLabel,
  getCommitteeSignDisabledReason,
  getEditCopyDisabledReason,
  getEditCopySource,
  getMarkSentDisabledReason,
  getOpenRequestDisabledReason,
  getPrimaryAction,
} from './ux-guidance.ts';
import type { StepId } from './ux-guidance.ts';
import {
  formatMemoCheckFeedback,
  formatOwnKeyInspectionError,
  formatTazError,
  resolveErrorDescriptor,
} from './ux-errors.ts';
import type { ErrorDescriptor, ReadableError } from './ux-errors.ts';
import { en as enDict } from './i18n/en.ts';
import {
  DICTIONARIES,
  LANG_AUTONYMS,
  SUPPORTED_LANGS,
  applyHtmlLang,
  isLang,
  readStoredLang,
  saveStoredLang,
  translate,
} from './i18n/index.ts';
import type { I18nArgs, Lang } from './i18n/index.ts';
import type { Key } from './i18n/en.ts';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  AuditorIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  CommitteeIcon,
  CopyIcon,
  GlobeIcon,
  InfoCircleIcon,
  LockIcon,
  MoonIcon,
  PlayIcon,
  ShieldIcon,
  SlidersIcon,
  SunIcon,
  TerminalIcon,
  TreasurerIcon,
  XCircleIcon,
} from './Icons.tsx';
import {
  createSafeColorSchemeManager,
  entryRoleToTab,
  getRecommendedRole,
  getRoleForStep,
  readIntroCollapsed,
  readStoredEntryRole,
  saveIntroCollapsed,
  saveStoredEntryRole,
} from './ui-prefs.ts';
import type { EntryRole, RoleTab } from './ui-prefs.ts';
import { syncThemeColorMeta } from './pwa.ts';
import { CommitteeKeyPanel } from './CommitteeKeyPanel.tsx';
import {
  RoleChecklistCard,
  RoleEntryChooser,
  SendToNextButton,
  buildRoleChecklist,
} from './RoleEntry.tsx';
import {
  AuditorOutcomeSummary,
  CoordinatorView,
  MemberView,
  TreasurerApprovalSummary,
  buildRoleNextStepText,
  formatRoleBadgeLabel,
  roleBadgeColor,
  roleOwnsStep,
} from './RoleViews.tsx';
import {
  clearRememberedCommitteeKey,
  committeeKeyFilename,
  generateCommitteeKey,
  parseCommitteeKeyFileText,
  parseCoordinatorPubkeyInput,
  readRememberedCommitteeKey,
  saveRememberedCommitteeKey,
  serializeCommitteeKeyFile,
} from './committee-keys.ts';
import type { CommitteeKeyFile } from './committee-keys.ts';
import {
  clearShareLinkFragment,
  decodeBundleLink,
  encodeBundleLink,
  readShareLinkHash,
} from './share-link.ts';
import type { ShareRole, ShareTarget } from './share-link.ts';
import { navigateToRoute, readCurrentRoute } from './routes.ts';
import type { AppRoute } from './routes.ts';
import { createGrantApiClient } from './server-api.ts';
import type { GrantApiClient, InviteRecord } from './server-api.ts';
import { CreateGrantPage, InvitePage, LandingPage } from './ServerViews.tsx';
import { ServerGrantPage } from './ServerGrantPage.tsx';

function shortHash(hex: string): string {
  if (hex.length <= 18) return hex;
  return `${hex.slice(0, 10)}…${hex.slice(-8)}`;
}

function memberShortName(name: string): string {
  return name.replace(/\s*\(DEMO\)$/i, '');
}

// Last share-link fragment that started an import on this page load. Prevents a
// double import when React StrictMode re-runs mount effects in development.
let lastHandledShareHash: string | null = null;

type AppTranslate = (key: Key, args?: I18nArgs) => string;

/**
 * Role tabs that cannot act yet are locked until the flow reaches them:
 * Treasurer opens after quorum, Recipient & auditor after payment is sent.
 * Blocked (error) states keep every role reachable so their banners stay accessible.
 */
function getLockedRoles(status: PayoutStatus | undefined): ReadonlySet<RoleTab> {
  switch (status) {
    case 'approved':
    case 'request-open':
    case 'sent-claimed':
      return new Set(['auditor']);
    case 'closed':
    case 'blocked':
      return new Set();
    default:
      return new Set(['treasurer', 'auditor']);
  }
}

/** Tooltip for a locked stepper step: which earlier step must finish first. */
function lockedStepHint(stepId: StepId, t: AppTranslate): string {
  switch (stepId) {
    case 'votes':
      return t('stepper.lockedAfterRules');
    case 'request':
      return t('stepper.lockedAfterVotes');
    case 'sent':
      return t('stepper.lockedAfterRequest');
    case 'closed':
      return t('stepper.lockedAfterSent');
    default:
      return '';
  }
}

function voteStatusLabel(status: VoteStatus, t: AppTranslate): string {
  switch (status) {
    case 'counted':
      return t('votes.status.counted');
    case 'recused':
      return t('votes.status.recused');
    case 'duplicate':
      return t('votes.status.duplicate');
    case 'rejected':
      return t('votes.status.rejected');
    case 'rules-mismatch':
      return t('votes.status.rulesMismatch');
    case 'unknown-decision':
      return t('votes.status.unknownDecision');
  }
}

function payoutBadgeInfo(
  ok: boolean,
  status: PayoutStatus | undefined,
  openedInThisSession: boolean,
  verdictStatus: string | undefined,
  t: AppTranslate
): { label: string; tone: string } {
  if (!ok || !status) return { label: t('status.corruptJournal'), tone: 'danger' };
  switch (status) {
    case 'rules-pending':
      return { label: t('status.rulesPending'), tone: 'warn' };
    case 'voting':
      return { label: t('status.voting'), tone: 'info' };
    case 'approved':
      return { label: t('status.approved'), tone: 'success' };
    case 'request-open':
      return openedInThisSession
        ? { label: t('status.requestOpen'), tone: 'warn' }
        : { label: t('status.needsReconciliation'), tone: 'warn' };
    case 'sent-claimed':
      return { label: t('status.sentClaimed'), tone: 'info' };
    case 'closed':
      return { label: t('status.closed'), tone: 'closed' };
    case 'blocked':
      return verdictStatus === 'unreachable'
        ? { label: t('status.unreachable'), tone: 'danger' }
        : { label: t('status.blocked'), tone: 'danger' };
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

function formatJournalEntryDetails(entry: JournalEntry, t: AppTranslate): string {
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
      return t('journal.closed');
  }
}

interface Notice {
  tone: 'info' | 'success' | 'warn' | 'error';
  text?: string;
  technical?: string;
  /** R8-4: language-independent descriptor translated against the active dictionary at render time. */
  descriptor?: ErrorDescriptor;
}

interface PendingImportReplacement {
  fileName: string;
  data: StoredData;
  verifiedCode: 0 | 1;
  verifiedKind: string;
  verifiedReasons: string[];
  reason: string;
  /** Share link origin (set when the import came from #zgg=...). */
  linkRole: ShareRole | null;
  linkMember: string | null;
  /** R7-1: snapshot identity captured when the confirmation prompt was shown. */
  boundToken: string;
  boundRaw: string | null;
}

interface ImportFromTextParams {
  text: string;
  fileName: string;
  /** Set when the import came from a share link (#zgg=...). */
  linkRole?: ShareRole | null;
  linkMember?: string | null;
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

/** UI language state: defaults to English, persists under its own localStorage key. */
function useI18n(): {
  t: AppTranslate;
  lang: Lang;
  setLang: (next: Lang) => void;
} {
  const [lang, setLangState] = useState<Lang>(readStoredLang);

  useEffect(() => {
    applyHtmlLang(lang);
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    saveStoredLang(next);
  }, []);

  const t = useCallback<AppTranslate>(
    (key, args) => translate(DICTIONARIES[lang], key, args),
    [lang]
  );

  return { t, lang, setLang };
}

function LangSwitcher({
  lang,
  onSelect,
  ariaLabel,
}: {
  lang: Lang;
  onSelect: (next: Lang) => void;
  ariaLabel: string;
}) {
  const options = useMemo(
    () => SUPPORTED_LANGS.map((l) => ({ value: l, label: LANG_AUTONYMS[l] })),
    []
  );
  return (
    <Select
      size="xs"
      w={132}
      className="zgg-lang-select"
      value={lang}
      onChange={(val) => {
        if (val && isLang(val)) onSelect(val);
      }}
      data={options}
      allowDeselect={false}
      searchable={false}
      checkIconPosition="right"
      leftSection={<GlobeIcon size={14} />}
      aria-label={ariaLabel}
      data-testid="lang-select"
      comboboxProps={{ shadow: 'md' }}
    />
  );
}

function ThemeToggle({ t }: { t: AppTranslate }) {
  const { setColorScheme } = useMantineColorScheme();
  const computedColorScheme = useComputedColorScheme('dark', { getInitialValueInEffect: true });
  const isDark = computedColorScheme === 'dark';
  const label = isDark ? t('theme.switchToLight') : t('theme.switchToDark');

  useEffect(() => {
    syncThemeColorMeta(isDark ? 'dark' : 'light');
  }, [isDark]);

  return (
    <ActionIcon
      variant="default"
      size="md"
      className="zgg-theme-toggle"
      aria-label={label}
      title={label}
      data-testid="theme-toggle"
      onClick={() => setColorScheme(isDark ? 'light' : 'dark')}
    >
      {isDark ? <SunIcon size={16} /> : <MoonIcon size={16} />}
    </ActionIcon>
  );
}

function StatusToneIcon({ tone }: { tone: string }) {
  switch (tone) {
    case 'success':
      return <CheckCircleIcon size={14} />;
    case 'warn':
      return <AlertTriangleIcon size={14} />;
    case 'danger':
      return <XCircleIcon size={14} />;
    case 'closed':
      return <LockIcon size={14} />;
    default:
      return <InfoCircleIcon size={14} />;
  }
}

function toneToColor(tone: string): MantineColor {
  switch (tone) {
    case 'success':
      return 'teal';
    case 'warn':
      return 'yellow';
    case 'danger':
    case 'error':
      return 'red';
    case 'closed':
      return 'gray';
    default:
      return 'blue';
  }
}

function voteStatusColor(status: VoteStatus): MantineColor {
  switch (status) {
    case 'counted':
      return 'teal';
    case 'recused':
      return 'orange';
    case 'duplicate':
      return 'gray';
    case 'rules-mismatch':
      return 'yellow';
    case 'rejected':
    case 'unknown-decision':
      return 'red';
  }
}

function CopyActionButton({
  value,
  label,
  copiedLabel,
  size = 'xs',
  compact = false,
  className,
}: {
  value: string;
  label: string;
  copiedLabel: string;
  size?: 'xs' | 'sm';
  compact?: boolean;
  className?: string;
}) {
  return (
    <CopyButton value={value} timeout={1600}>
      {({ copied, copy }) => (
        <Button
          type="button"
          variant="default"
          size={compact ? 'compact-xs' : size}
          className={className}
          leftSection={copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
          onClick={copy}
        >
          {copied ? copiedLabel : label}
        </Button>
      )}
    </CopyButton>
  );
}

function TechnicalDetailsAccordion({
  label,
  testId,
  children,
}: {
  label: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <Accordion
      variant="contained"
      radius="sm"
      keepMounted
      keepMountedMode="display-none"
      className="tech-details"
      data-testid={testId}
    >
      <Accordion.Item value="details">
        <Accordion.Control>
          <Text size="xs" fw={600} c="dimmed">
            {label}
          </Text>
        </Accordion.Control>
        <Accordion.Panel>
          <Stack gap="sm">{children}</Stack>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}

function getSafeRootElement(): HTMLElement | undefined {
  return typeof document !== 'undefined' ? document.documentElement : undefined;
}

export function App({ apiClient }: { apiClient?: GrantApiClient } = {}) {
  const colorSchemeManager = useMemo(() => createSafeColorSchemeManager(), []);
  return (
    <MantineProvider
      theme={zggTheme}
      cssVariablesResolver={zggCssVariablesResolver}
      defaultColorScheme="auto"
      colorSchemeManager={colorSchemeManager}
      getRootElement={getSafeRootElement}
    >
      <AppRouter apiClient={apiClient} />
    </MantineProvider>
  );
}

function AppRouter({ apiClient }: { apiClient?: GrantApiClient }) {
  const { t, lang, setLang } = useI18n();
  const dict = DICTIONARIES[lang];
  const api = useMemo(() => apiClient ?? createGrantApiClient(), [apiClient]);

  const [route, setRoute] = useState<AppRoute>(readCurrentRoute);
  const [serverLoadedKey, setServerLoadedKey] = useState<CommitteeKeyFile | null>(() =>
    readRememberedCommitteeKey()
  );
  const [serverRememberKey, setServerRememberKey] = useState<boolean>(
    () => readRememberedCommitteeKey() !== null
  );
  const [createdInvitesByGrant, setCreatedInvitesByGrant] = useState<
    Record<string, InviteRecord[]>
  >({});

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return undefined;
    }
    const onHashChange = () => {
      setRoute(readCurrentRoute());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const handleNavigate = useCallback((next: AppRoute) => {
    setRoute(next);
    navigateToRoute(next);
  }, []);

  const handleSetServerLoadedKey = useCallback(
    (key: CommitteeKeyFile | null) => {
      setServerLoadedKey(key);
      if (!key) {
        setServerRememberKey(false);
        clearRememberedCommitteeKey();
      } else if (serverRememberKey) {
        saveRememberedCommitteeKey(key);
      }
    },
    [serverRememberKey]
  );

  const handleToggleServerRememberKey = useCallback(
    (checked: boolean) => {
      setServerRememberKey(checked);
      if (checked && serverLoadedKey) {
        saveRememberedCommitteeKey(serverLoadedKey);
      } else if (!checked) {
        clearRememberedCommitteeKey();
      }
    },
    [serverLoadedKey]
  );

  const handleStoreCreatedInvites = useCallback(
    (grantId: string, invites: InviteRecord[]) => {
      setCreatedInvitesByGrant((prev) => ({ ...prev, [grantId]: invites }));
    },
    []
  );

  switch (route.kind) {
    case 'landing':
      return (
        <LandingPage
          lang={lang}
          setLang={setLang}
          t={t}
          onNavigate={handleNavigate}
        />
      );
    case 'create':
      return (
        <CreateGrantPage
          api={api}
          lang={lang}
          setLang={setLang}
          t={t}
          dict={dict}
          onNavigate={handleNavigate}
          onStoreCreatedInvites={handleStoreCreatedInvites}
        />
      );
    case 'invite':
      return (
        <InvitePage
          grantId={route.grantId}
          memberId={route.memberId}
          inviteToken={route.inviteToken}
          api={api}
          loadedKey={serverLoadedKey}
          rememberKey={serverRememberKey}
          onSetLoadedKey={(key) => handleSetServerLoadedKey(key)}
          onToggleRememberKey={handleToggleServerRememberKey}
          lang={lang}
          setLang={setLang}
          t={t}
          onNavigate={handleNavigate}
        />
      );
    case 'grant':
      return (
        <ServerGrantPage
          grantId={route.grantId}
          api={api}
          cachedInvites={createdInvitesByGrant[route.grantId] ?? null}
          loadedKey={serverLoadedKey}
          rememberKey={serverRememberKey}
          onSetLoadedKey={handleSetServerLoadedKey}
          onToggleRememberKey={handleToggleServerRememberKey}
          lang={lang}
          setLang={setLang}
          t={t}
          dict={dict}
          onNavigate={handleNavigate}
        />
      );
    case 'coord':
      return (
        <ServerGrantPage
          grantId={route.grantId}
          coordTokenFromUrl={route.coordToken}
          api={api}
          cachedInvites={createdInvitesByGrant[route.grantId] ?? null}
          loadedKey={serverLoadedKey}
          rememberKey={serverRememberKey}
          onSetLoadedKey={handleSetServerLoadedKey}
          onToggleRememberKey={handleToggleServerRememberKey}
          lang={lang}
          setLang={setLang}
          t={t}
          dict={dict}
          onNavigate={handleNavigate}
        />
      );
    case 'demo': {
      const hasBrowserLocation =
        typeof window !== 'undefined' &&
        Boolean(window.location) &&
        typeof window.location.hash === 'string';
      return (
        <AppContent
          onGoHome={
            hasBrowserLocation ? () => handleNavigate({ kind: 'landing' }) : undefined
          }
        />
      );
    }
  }
}

function AppContent({ onGoHome }: { onGoHome?: () => void } = {}) {
  const { t, lang, setLang } = useI18n();
  const dict = DICTIONARIES[lang];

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

  // Bundle / action feedback notice
  const [notice, setNotice] = useState<Notice | null>(null);

  // R6-9: Pending import confirmation when an import would discard user-recorded rules endorsements
  const [pendingImport, setPendingImport] = useState<PendingImportReplacement | null>(null);

  // "Send to next person" share link (URL fragment copy modal)
  const [shareLink, setShareLink] = useState<{ url: string; targetLabel: string } | null>(null);

  // Inline two-step reset confirmation (never use window.confirm)
  const [confirmReset, setConfirmReset] = useState(false);

  // Header "Start a new grant" inline confirmation + form state
  const [confirmNewGrant, setConfirmNewGrant] = useState(false);
  const [creatingGrant, setCreatingGrant] = useState(false);
  const [grantIdInput, setGrantIdInput] = useState('');
  const [grantMilestoneIdInput, setGrantMilestoneIdInput] = useState('m1');
  const [grantThresholdInput, setGrantThresholdInput] = useState('2');
  const [grantMembers, setGrantMembers] = useState<NewGrantMemberInput[]>(emptyGrantMembers);
  const [grantMemberPubkeyErrors, setGrantMemberPubkeyErrors] = useState<
    Record<number, ErrorDescriptor>
  >({});
  const [grantRecusals, setGrantRecusals] = useState<NewGrantRecusalInput[]>([]);
  const [grantFormErrors, setGrantFormErrors] = useState<ErrorDescriptor[]>([]);

  // Prominent "My committee key" panel state (default in-memory only; optional separate localStorage key)
  const [loadedCommitteeKey, setLoadedCommitteeKey] = useState<CommitteeKeyFile | null>(() =>
    readRememberedCommitteeKey()
  );
  const [rememberCommitteeKey, setRememberCommitteeKey] = useState<boolean>(
    () => readRememberedCommitteeKey() !== null
  );
  const [committeeKeyJustCreated, setCommitteeKeyJustCreated] = useState(false);
  const [committeeKeyError, setCommitteeKeyError] = useState<ErrorDescriptor | null>(null);
  const [committeeKeySuccess, setCommitteeKeySuccess] = useState<
    | {
        kind: 'approval';
        memberName: string;
        memberId: string;
        decisionHash: Hex;
        isRecused: boolean;
      }
    | {
        kind: 'rules-signature';
        memberName: string;
        memberId: string;
        rulesHash: Hex;
      }
    | null
  >(null);

  // First decision form state (when a newly started grant has 0 decisions; R6-11 single milestone source)
  const [newDecisionMilestoneId, setNewDecisionMilestoneId] = useState(() => {
    const initialRules = getLatestRules(viewState.data.journal);
    // R6-11: restore the persisted first-decision milestone draft across reloads
    // (bound to the current rulesHash so a stale draft is never applied).
    return (
      readMilestoneDraft(initialRules, viewState.data.decisions) ??
      initialRules?.recusals[0]?.milestoneId ??
      'm1'
    );
  });
  const [newDecisionRecipient, setNewDecisionRecipient] = useState('');
  const [newDecisionAmountTaz, setNewDecisionAmountTaz] = useState('');
  const [newDecisionMemo, setNewDecisionMemo] = useState('');
  const [newDecisionErrors, setNewDecisionErrors] = useState<ErrorDescriptor[]>([]);

  // Committee "Sign with my key" state (secret stays ONLY in React memory, never storage/URL)
  const [ownKeyMode, setOwnKeyMode] = useState<'json' | 'hex'>('json');
  const [ownKeySecretInput, setOwnKeySecretInput] = useState('');
  const [ownKeyMemberId, setOwnKeyMemberId] = useState('');
  const [ownKeyError, setOwnKeyError] = useState<ErrorDescriptor | null>(null);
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
  const [draftAmountTaz, setDraftAmountTaz] = useState('');
  const [draftMemo, setDraftMemo] = useState('');
  const [editErrors, setEditErrors] = useState<ErrorDescriptor[]>([]);

  // Committee "Add external signature" (Approval or RulesSignature) form state
  const [externalApprovalText, setExternalApprovalText] = useState('');
  const [externalApprovalError, setExternalApprovalError] = useState<ErrorDescriptor | null>(null);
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
  const [recusalError, setRecusalError] = useState<ErrorDescriptor | null>(null);

  // Treasurer inputs
  const [txidInput, setTxidInput] = useState('');
  const [isDemoTxid, setIsDemoTxid] = useState(false);
  const [txidError, setTxidError] = useState<ErrorDescriptor | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [treasurerError, setTreasurerError] = useState<ErrorDescriptor | null>(null);

  // Section 3: Verify memo input
  const [walletMemoInput, setWalletMemoInput] = useState('');

  // Intro / Hero collapsible state (persisted in its own UI localStorage key, separate from journal)
  const [introCollapsed, setIntroCollapsed] = useState<boolean>(readIntroCollapsed);
  const guidedStartRef = useRef<HTMLElement | null>(null);

  // Top-level role chooser ("What do you want to do?"), persisted in its own UI-only storage key
  const [entryRole, setEntryRole] = useState<EntryRole | null>(readStoredEntryRole);
  const [showRoleChooser, setShowRoleChooser] = useState<boolean>(
    () => readStoredEntryRole() === null
  );

  // Active role tab: initialized from chosen entry role or verified status so reloads open the right panel
  const [activeRole, setActiveRole] = useState<RoleTab>(() => {
    const savedEntry = readStoredEntryRole();
    if (savedEntry) return entryRoleToTab(savedEntry);
    if (viewState.storageError) return 'committee';
    const v = verifyJournal(viewState.data.journal, viewState.data.decisions);
    const s = v.ok ? v.state : undefined;
    return getRecommendedRole({
      status: s?.status,
      hasBlockedOpenRequest: Boolean(s?.status === 'blocked' && s.openRequest && !s.claim),
    });
  });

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
      setPendingImport(null);
      setEditingCopy(false);
      setDraftRecipient('');
      setDraftAmountTaz('');
      setDraftMemo('');
      setEditErrors([]);
      // R6-12: Clear previous signature feedback, drafts, and in-memory key on cross-tab reload
      setExternalApprovalText('');
      setExternalApprovalError(null);
      setExternalApprovalSuccess(null);
      setOwnKeySecretInput('');
      setOwnKeyError(null);
      setOwnKeySuccess(null);
      setCommitteeKeyError(null);
      setCommitteeKeySuccess(null);
      setRecusalMemberId('');
      setRecusalError(null);
      setConfirmReset(false);
      setConfirmNewGrant(false);
      setCreatingGrant(false);
      setGrantFormErrors([]);
      setGrantMemberPubkeyErrors({});
      setNewDecisionRecipient('');
      setNewDecisionAmountTaz('');
      setNewDecisionMemo('');
      setNewDecisionErrors([]);
      setWalletMemoInput('');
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
        const nextRules = getLatestRules(nextData.journal);
        setNewDecisionMilestoneId(
          nextData.decisions[0]?.milestoneId ??
            readMilestoneDraft(nextRules, nextData.decisions) ??
            nextRules?.recusals[0]?.milestoneId ??
            'm1'
        );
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
      applyLoadedSnapshot(check.snapshot, t('notice.reloaded'));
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
        applyLoadedSnapshot(current, t('notice.reloaded'));
      }
    }
    window.addEventListener('storage', handleStorageEvent);
    return () => window.removeEventListener('storage', handleStorageEvent);
  }, [applyLoadedSnapshot, t]);

  // Share links (#zgg=...): keep the latest import implementation reachable from
  // the one-time hash effect below without re-running it on every render.
  const importFromTextRef = useRef<((params: ImportFromTextParams) => void) | null>(null);
  useEffect(() => {
    importFromTextRef.current = importFromText;
  });

  // Open a grant from a share link on load and on hashchange: decode the fragment,
  // then run the EXISTING import path (same verification, extension policy and
  // confirmation prompts as Import bundle.json — no bypass). The fragment is
  // cleared only after a successful import so a reload does not re-import.
  useEffect(() => {
    function handleShareHash() {
      if (
        typeof window === 'undefined' ||
        !window.location ||
        typeof window.location.hash !== 'string'
      ) {
        return;
      }
      const hash = readShareLinkHash(window.location.hash);
      if (!hash || lastHandledShareHash === hash) return;
      lastHandledShareHash = hash;
      void (async () => {
        try {
          const decoded = await decodeBundleLink(hash);
          if (!decoded.ok) {
            setNotice({
              tone: 'error',
              text: t('share.importFailed', { error: decoded.error }),
            });
            return;
          }
          importFromTextRef.current?.({
            text: JSON.stringify(decoded.bundle),
            fileName: t('share.linkName'),
            linkRole: decoded.role,
            linkMember: decoded.member,
          });
        } finally {
          lastHandledShareHash = null;
        }
      })();
    }
    handleShareHash();
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('hashchange', handleShareHash);
      return () => window.removeEventListener('hashchange', handleShareHash);
    }
    return undefined;
  }, [t]);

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

  // Committee members offered in the "Send to next person → Committee member…" submenu.
  const shareMemberOptions = useMemo(
    () => latestRules.members.map((member) => ({ id: member.id, name: member.name })),
    [latestRules]
  );

  const isDemoMode = useMemo(
    () => !isCorrupt && isDemoModeRules(latestRules),
    [isCorrupt, latestRules]
  );
  const hasMixedDemoKey = useMemo(
    () => !isCorrupt && !isDemoMode && hasAnyDemoPubkey(latestRules),
    [isCorrupt, isDemoMode, latestRules]
  );

  const startGrantGate = useMemo(
    () =>
      canStartNewGrant(
        state?.status,
        {
          openRequest: state?.openRequest,
          claim: state?.claim,
          journal: data.journal,
        },
        dict
      ),
    [state?.status, state?.openRequest, state?.claim, data.journal, dict]
  );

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

  // Pre-existing fix: "Edit a copy" seeds from the SELECTED entry and labels its source.
  const editCopySource = useMemo(
    () => getEditCopySource(decisionEntries, selectedHash, dict),
    [decisionEntries, selectedHash, dict]
  );

  // R6-11: Single milestone source for header, first decision, and recusal.
  const milestoneId =
    originalEntry?.decision.milestoneId ??
    (newDecisionMilestoneId.trim() || latestRules.recusals[0]?.milestoneId || 'm1');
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

  // R7-3: approval success feedback names the actual signed version (short hash).
  const ownKeyApprovalFeedback = useMemo(
    () =>
      ownKeySuccess?.kind === 'approval'
        ? formatApprovalSuccess(
            {
              scope: 'own-key',
              memberName: ownKeySuccess.memberName,
              decisionHash: ownKeySuccess.decisionHash,
              isRecused: ownKeySuccess.isRecused,
              milestoneId,
            },
            dict
          )
        : null,
    [ownKeySuccess, milestoneId, dict]
  );
  const committeeKeySuccessDisplay = useMemo(() => {
    if (!committeeKeySuccess) return null;
    if (committeeKeySuccess.kind === 'rules-signature') {
      return {
        title: t('advanced.endorsedRulesTitle', { name: committeeKeySuccess.memberName }),
        detail: t('advanced.appendedJournal'),
        memberId: committeeKeySuccess.memberId,
      };
    }
    const formatted = formatApprovalSuccess(
      {
        scope: 'own-key',
        memberName: committeeKeySuccess.memberName,
        decisionHash: committeeKeySuccess.decisionHash,
        isRecused: committeeKeySuccess.isRecused,
        milestoneId,
      },
      dict
    );
    return {
      title: formatted.title,
      detail: formatted.detail,
      memberId: committeeKeySuccess.memberId,
    };
  }, [committeeKeySuccess, milestoneId, dict, t]);

  const externalApprovalFeedback = useMemo(
    () =>
      externalApprovalSuccess?.kind === 'approval'
        ? formatApprovalSuccess(
            {
              scope: 'external',
              memberName: externalApprovalSuccess.memberName,
              decisionHash: externalApprovalSuccess.decisionHash,
              isRecused: externalApprovalSuccess.isRecused,
              milestoneId,
            },
            dict
          )
        : null,
    [externalApprovalSuccess, milestoneId, dict]
  );

  const tallyByHash = useMemo(() => {
    const map = new Map<Hex, { counted: number; memberIds: string[] }>();
    if (verdict) {
      for (const tl of verdict.tallies) {
        map.set(tl.decisionHash, { counted: tl.counted, memberIds: tl.memberIds });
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

  // Verdict text required by the demo script & spec (R7-2: use active decision hash while pending)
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
    [
      verdict,
      state?.status,
      endorsements?.endorsedCount,
      endorsements?.threshold,
      activeEntry?.hash,
      dict,
    ]
  );

  // R8-4: resolve language-independent error descriptors against the active dictionary at render time
  const resolvedNotice = useMemo(() => {
    if (!notice) return null;
    if (notice.descriptor) {
      const mapped = resolveErrorDescriptor(notice.descriptor, dict);
      return {
        tone: notice.tone,
        text: mapped.message,
        technical: mapped.technical || notice.technical,
      };
    }
    return {
      tone: notice.tone,
      text: notice.text ?? '',
      technical: notice.technical,
    };
  }, [notice, dict]);

  const resolvedCommitteeKeyError = useMemo<ReadableError | null>(
    () => (committeeKeyError ? resolveErrorDescriptor(committeeKeyError, dict) : null),
    [committeeKeyError, dict]
  );
  const resolvedOwnKeyError = useMemo<ReadableError | null>(
    () => (ownKeyError ? resolveErrorDescriptor(ownKeyError, dict) : null),
    [ownKeyError, dict]
  );
  const resolvedExternalApprovalError = useMemo<ReadableError | null>(
    () => (externalApprovalError ? resolveErrorDescriptor(externalApprovalError, dict) : null),
    [externalApprovalError, dict]
  );
  const resolvedTxidError = useMemo<ReadableError | null>(
    () => (txidError ? resolveErrorDescriptor(txidError, dict) : null),
    [txidError, dict]
  );
  const resolvedNewDecisionErrors = useMemo<ReadableError[]>(
    () => newDecisionErrors.map((e) => resolveErrorDescriptor(e, dict)),
    [newDecisionErrors, dict]
  );
  const resolvedEditErrors = useMemo<ReadableError[]>(
    () => editErrors.map((e) => resolveErrorDescriptor(e, dict)),
    [editErrors, dict]
  );
  const resolvedGrantFormErrors = useMemo<string[]>(
    () => grantFormErrors.map((e) => resolveErrorDescriptor(e, dict).message),
    [grantFormErrors, dict]
  );
  const resolvedGrantMemberPubkeyErrors = useMemo<Record<number, string>>(() => {
    const out: Record<number, string> = {};
    for (const [k, v] of Object.entries(grantMemberPubkeyErrors)) {
      out[Number(k)] = resolveErrorDescriptor(v, dict).message;
    }
    return out;
  }, [grantMemberPubkeyErrors, dict]);
  const resolvedRecusalError = useMemo<string | null>(
    () => (recusalError ? resolveErrorDescriptor(recusalError, dict).message : null),
    [recusalError, dict]
  );
  const resolvedTreasurerError = useMemo<string | null>(
    () => (treasurerError ? resolveErrorDescriptor(treasurerError, dict).message : null),
    [treasurerError, dict]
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
      buildMemoPlaceholder(
        {
          targetDecision: verifyMemoTarget?.decision,
          grantId: latestRules.grantId,
          milestoneId,
          fallbackText: activeEntry?.decision.memo,
        },
        dict
      ),
    [verifyMemoTarget, latestRules.grantId, milestoneId, activeEntry, dict]
  );
  const walletMemoResult = useMemo(() => {
    if (isCorrupt || !verifyMemoTarget || walletMemoInput.trim().length === 0) return null;
    return checkWalletMemo(walletMemoInput, verifyMemoTarget.decision);
  }, [isCorrupt, walletMemoInput, verifyMemoTarget]);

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
  const canEndorseRules = endorseGate.ok;
  const canApprove = signGate.ok;
  const canExternalApprove =
    journalVerify.ok && Boolean(state?.allowed.includes('approve')) && Boolean(currentRulesHash);
  const canExternalSignature = canExternalApprove || canEndorseRules;
  const recusalGate = useMemo(
    () =>
      canDeclareRecusal(
        {
          journalOk: journalVerify.ok,
          status: state?.status,
          journal: data.journal,
          currentRules: latestRules,
          milestoneId,
          hasDecisions: decisionEntries.length > 0,
        },
        dict
      ),
    [journalVerify.ok, state?.status, data.journal, latestRules, milestoneId, decisionEntries.length, dict]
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
      mode: ownKeyMode,
      currentRules: latestRules,
    });
  }, [isCorrupt, ownKeySecretInput, ownKeyMode, effectiveOwnKeyMemberId, latestRules]);

  // M5: the member identified by the in-memory key must not re-sign a decision
  // they already recorded (counted or recused) in the current period.
  const ownKeyAlreadySigned = useMemo(() => {
    if (!ownKeyInspection?.ok || !activeEntry || !verdict) return false;
    return verdict.perVote.some(
      (v) =>
        v.memberId === ownKeyInspection.member.id &&
        v.decisionHash === activeEntry.hash &&
        (v.status === 'counted' || v.status === 'recused')
    );
  }, [ownKeyInspection, activeEntry, verdict]);

  const classifiedApprovals = useMemo(() => {
    if (isCorrupt) return { activeVotes: [], excludedRecords: [] };
    return classifyCurrentPeriodApprovals(
      {
        journal: data.journal,
        currentRules: latestRules,
        verdict,
      },
      dict
    );
  }, [isCorrupt, data.journal, latestRules, verdict, dict]);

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

  // M5: members with ANY recorded approval (counted or recused) for the active
  // decision — both must block appending another identical approval.
  const recordedApprovalsForActive = useMemo(() => {
    const set = new Set<string>();
    if (!activeEntry || !verdict) return set;
    for (const v of verdict.perVote) {
      if (
        v.decisionHash === activeEntry.hash &&
        (v.status === 'counted' || v.status === 'recused')
      ) {
        set.add(v.memberId);
      }
    }
    return set;
  }, [activeEntry, verdict]);

  const recusedVotesForActive = useMemo(() => {
    const set = new Set<string>();
    if (!activeEntry || !verdict) return set;
    for (const v of verdict.perVote) {
      if (v.decisionHash === activeEntry.hash && v.status === 'recused') {
        set.add(v.memberId);
      }
    }
    return set;
  }, [activeEntry, verdict]);

  // M4/M5: the loaded member's OWN recorded approval for the active decision
  // (counted or recused) — the only source of truth for personal "Done" states.
  const loadedKeyHasRecordedApproval = useMemo(
    () => Boolean(loadedCommitteeKey && recordedApprovalsForActive.has(loadedCommitteeKey.memberId)),
    [loadedCommitteeKey, recordedApprovalsForActive]
  );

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

  const countedApproversForActive = useMemo(() => {
    const seen = new Set<string>();
    const ids: string[] = [];
    if (!activeEntry || !verdict) return ids;
    for (const v of verdict.perVote) {
      if (
        v.decisionHash === activeEntry.hash &&
        v.status === 'counted' &&
        !seen.has(v.memberId)
      ) {
        seen.add(v.memberId);
        ids.push(v.memberId);
      }
    }
    return ids;
  }, [activeEntry, verdict]);

  const recusedMemberIds = useMemo(
    () => latestRules.members.filter((m) => recusedSet.has(m.id)).map((m) => m.id),
    [latestRules, recusedSet]
  );

  const hasBlockedOpenRequest = Boolean(
    state?.status === 'blocked' && state.openRequest && !state.claim
  );

  const recommendedRole: RoleTab = getRecommendedRole({
    status: state?.status,
    hasBlockedOpenRequest,
  });

  const roleLabelByTab: Record<RoleTab, string> = {
    committee: t('roles.committee.title'),
    treasurer: t('roles.treasurer.title'),
    auditor: t('roles.auditor.title'),
  };

  const verifyCliCommand = useMemo(() => {
    const file = `bundle-${latestRules.grantId}-${milestoneId}.json`;
    if (currentRulesHash) {
      return `node cli/zgg.ts verify ${file} --expect-rules ${currentRulesHash}`;
    }
    return `node cli/zgg.ts verify ${file}`;
  }, [latestRules.grantId, milestoneId, currentRulesHash]);

  const flowStepper = useMemo(
    () =>
      buildFlowStepper(
        {
          journalVerify,
          rules: latestRules,
          milestoneId,
          endorsements,
          openedInThisSession,
          openReconcile,
          isDemoMode,
          needsFirstDecision: journalVerify.ok && decisionEntries.length === 0 && Boolean(currentRulesHash),
          activeRulesMismatch,
          activeDecisionHash: activeEntry?.hash,
        },
        dict
      ),
    [
      journalVerify,
      latestRules,
      milestoneId,
      endorsements,
      openedInThisSession,
      openReconcile,
      isDemoMode,
      decisionEntries.length,
      currentRulesHash,
      activeRulesMismatch,
      activeEntry?.hash,
      dict,
    ]
  );

  const primaryAction = useMemo(
    () =>
      getPrimaryAction({
        journalOk: journalVerify.ok,
        status: state?.status,
        needsFirstDecision: journalVerify.ok && decisionEntries.length === 0 && Boolean(currentRulesHash),
        activeRulesMismatch,
        canOpenRequest,
        openedInThisSession,
        canShowOpenRequestVisual,
        hasTxidInput: txidInput.trim().length > 0,
      }),
    [
      journalVerify.ok,
      state?.status,
      decisionEntries.length,
      currentRulesHash,
      activeRulesMismatch,
      canOpenRequest,
      openedInThisSession,
      canShowOpenRequestVisual,
      txidInput,
    ]
  );

  const lockedRoles = useMemo(() => getLockedRoles(state?.status), [state?.status]);

  const committeePlainSummary = useMemo(
    () =>
      formatCommitteePlainSummary(
        {
          rules: latestRules,
          verdict,
          milestoneId,
          activeDecisionHash: activeEntry?.hash,
        },
        dict
      ),
    [latestRules, verdict, milestoneId, activeEntry?.hash, dict]
  );

  const openRequestDisabledReason = useMemo(
    () =>
      getOpenRequestDisabledReason(
        {
          journalVerify,
          endorsements,
          needsFirstDecision: journalVerify.ok && decisionEntries.length === 0 && Boolean(currentRulesHash),
          canOpenRequest,
          // R7-2: vote counts follow the selected decision version while voting.
          activeDecisionHash: activeEntry?.hash,
        },
        dict
      ),
    [
      journalVerify,
      endorsements,
      decisionEntries.length,
      currentRulesHash,
      canOpenRequest,
      activeEntry?.hash,
      dict,
    ]
  );

  const signDisabledReason = useMemo(
    () =>
      getCommitteeSignDisabledReason(
        {
          journalOk: journalVerify.ok,
          status: state?.status,
          verdictStatus: verdict?.status,
          activeRulesMismatch,
          needsFirstDecision: journalVerify.ok && decisionEntries.length === 0 && Boolean(currentRulesHash),
          endorsements,
          canApprove,
        },
        dict
      ),
    [
      journalVerify.ok,
      state?.status,
      verdict?.status,
      activeRulesMismatch,
      decisionEntries.length,
      currentRulesHash,
      endorsements,
      canApprove,
      dict,
    ]
  );

  const editCopyDisabledReason = useMemo(
    () => getEditCopyDisabledReason({ canEditCopy, status: state?.status }, dict),
    [canEditCopy, state?.status, dict]
  );

  const rawBundlePreview = useMemo(() => {
    if (isCorrupt) return '';
    try {
      const built = buildVerifiedExportBundle(data);
      if (!built.ok) return '';
      return JSON.stringify(built.bundle, null, 2);
    } catch {
      return '';
    }
  }, [isCorrupt, data]);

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
        ? detectMemoPii(newDecisionMemo, dict)
        : { hasWarning: false, kinds: [], message: null },
    [needsFirstDecision, newDecisionMemo, dict]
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

  // Live amount validation, memo byte length & non-blocking PII warning for Edit a copy form
  const draftAmountTazPreview = useMemo(() => {
    if (!editingCopy || !canEditCopy || draftAmountTaz.trim().length === 0) return null;
    return tazToZat(draftAmountTaz);
  }, [editingCopy, canEditCopy, draftAmountTaz]);

  const draftMemoBytes = useMemo(() => {
    if (!editingCopy || !canEditCopy || !editCopySource) return 0;
    return estimatePaymentMemoBytes(
      editCopySource.decision.grantId,
      editCopySource.decision.milestoneId,
      draftMemo
    );
  }, [editingCopy, canEditCopy, editCopySource, draftMemo]);

  const draftMemoPii = useMemo(
    () =>
      editingCopy && canEditCopy
        ? detectMemoPii(draftMemo, dict)
        : { hasWarning: false, kinds: [], message: null },
    [editingCopy, canEditCopy, draftMemo, dict]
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
    verdict?.status,
    t
  );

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
        applyLoadedSnapshot(res.snapshot, t('notice.reloaded'));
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
    // R7-1: any successful mutation invalidates a pending import confirmation.
    setPendingImport(null);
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
      setNotice({
        tone: 'error',
        descriptor: { kind: 'demo-endorse', code: result.code, reason: result.reason },
      });
      return;
    }

    const saved = persistMutation(result.nextData, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setNotice({
          tone: 'error',
          text: t('notice.storageWriteFailedEndorse', { error: saved.error }),
        });
      }
      return;
    }

    const becameVoting = result.verify.state?.status === 'voting';
    setNotice({
      tone: becameVoting ? 'success' : 'info',
      text: becameVoting
        ? t('notice.endorsedThreshold', { name: result.member.name, id: result.member.id })
        : t('notice.endorsedSimple', { name: result.member.name, id: result.member.id }),
    });
  }

  function handleSign(memberId: string) {
    setNotice(null);
    setTreasurerError(null);
    if (!isDemoMode) {
      setNotice({
        tone: 'error',
        text: t('notice.demoSignDisabled'),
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
    setPendingImport(null);

    const member = latestRules.members.find((m) => m.id === memberId);
    const keyFixture = DEMO_KEYS[memberId];
    const keyCheck = checkMemberDemoKeyMatch(member, keyFixture, dict);
    if (!keyCheck.ok || !keyFixture) {
      setNotice({
        tone: 'error',
        text: keyCheck.ok ? t('notice.noDemoKey', { member: memberId }) : keyCheck.reason,
      });
      return;
    }
    // R6-1 & R6-14: Refuse appending duplicate votes in demo mode.
    // M5: a recorded approval (counted OR recused) blocks another identical one.
    const recordedKind = hasRecordedApprovalInCurrentPeriod({
      journal: data.journal,
      decisions: data.decisions,
      currentRules: latestRules,
      memberId,
      decisionHash: activeEntry.hash,
      verdict,
    });
    if (recordedKind) {
      const name = memberShortName(member?.name ?? memberId);
      setNotice({
        tone: 'info',
        text:
          recordedKind === 'recused'
            ? t('notice.alreadySignedDecisionMember', { name })
            : t('notice.alreadyVoted', { name }),
      });
      return;
    }
    try {
      const approval = signDecision(activeEntry.hash, memberId, hexToBytes(keyFixture.secretKey));
      if (!verifyApproval(approval, latestRules)) {
        setNotice({
          tone: 'error',
          text: t('notice.refusedSign', { member: memberId }),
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
        setNotice({ tone: 'error', text: t('notice.approvalRejected', { errors: check.errors.join('; ') }) });
        return;
      }
      const head = computeJournalHead(nextJournal);
      persistMutation({ journal: nextJournal, decisions: data.decisions, head });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: t('notice.failedSign', { error: err instanceof Error ? err.message : String(err) }),
      });
    }
  }

  function handleForgetOwnKey() {
    setOwnKeySecretInput('');
    setOwnKeyError(null);
    setOwnKeySuccess(null);
  }

  // R7-3: signature success messages are scoped to the version they signed.
  function handleSelectVersion(hash: Hex) {
    setExternalApprovalSuccess(null);
    setExternalApprovalError(null);
    setOwnKeySuccess(null);
    setOwnKeyError(null);
    setCommitteeKeySuccess(null);
    setCommitteeKeyError(null);
    setSelectedHash(hash);
    setEditingCopy(false);
  }

  function handleSwitchOwnKeyMode(nextMode: 'json' | 'hex') {
    // R6-7: Clear key input and previous feedback when switching format modes.
    setOwnKeyMode(nextMode);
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
    setPendingImport(null);
    if (!ensureFreshBeforeMutation()) return;

    if (isRulesPending) {
      const result = applyOwnKeyRulesEndorsement({
        rawInput: ownKeySecretInput,
        selectedMemberId: ownKeyMode === 'hex' ? effectiveOwnKeyMemberId : undefined,
        mode: ownKeyMode,
        journalOk: journalVerify.ok,
        allowed: state?.allowed,
        currentRules: latestRules,
        currentRulesHash,
        data,
        at: new Date().toISOString(),
      });
      if (!result.ok) {
        setOwnKeyError({ kind: 'own-key', code: result.code, reason: result.reason });
        return;
      }

      const saved = persistMutation(result.nextData, { suppressNotice: true });
      if (!saved.ok) {
        if (!saved.conflict) {
          setOwnKeyError({
            kind: 'i18n',
            key: 'notice.ownKeySaveEndorseFailed',
            technical: `code: storage.write-failed · ${saved.error}`,
          });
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
      mode: ownKeyMode,
      journalOk: journalVerify.ok,
      allowed: state?.allowed,
      currentRules: latestRules,
      currentRulesHash,
      decision: activeEntry?.decision,
      data,
      at: new Date().toISOString(),
    });
    if (!result.ok) {
      setOwnKeyError({ kind: 'own-key', code: result.code, reason: result.reason });
      return;
    }

    const saved = persistMutation(result.nextData, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setOwnKeyError({
          kind: 'i18n',
          key: 'notice.ownKeySaveApprovalFailed',
          technical: `code: storage.write-failed · ${saved.error}`,
        });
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

  // --- Prominent "My committee key" panel actions ---
  function handleCreateCommitteeKey(rawMemberId: string) {
    setCommitteeKeyError(null);
    setCommitteeKeySuccess(null);
    setNotice(null);
    const created = generateCommitteeKey(rawMemberId);
    if (!created.ok) {
      setCommitteeKeyError({
        kind: 'i18n',
        key:
          created.code === 'crypto-unavailable'
            ? 'myKey.cryptoUnavailable'
            : 'myKey.invalidMemberId',
        technical: `code: my-key.${created.code} · ${created.reason}`,
      });
      return;
    }
    setLoadedCommitteeKey(created.key);
    setCommitteeKeyJustCreated(true);
    if (rememberCommitteeKey) {
      saveRememberedCommitteeKey(created.key);
    }
    setNotice({
      tone: 'success',
      text: t('myKey.createdNotice', {
        id: created.key.memberId,
        filename: created.filename,
      }),
    });
  }

  async function handleLoadCommitteeKeyFile(file: File) {
    setCommitteeKeyError(null);
    setCommitteeKeySuccess(null);
    setNotice(null);
    let buffer: ArrayBuffer;
    try {
      buffer = await file.arrayBuffer();
    } catch {
      setCommitteeKeyError({
        kind: 'i18n',
        key: 'myKey.loadReadFailed',
        technical: 'code: my-key.read-failed',
      });
      return;
    }
    const decoded = decodeUtf8Strict(buffer);
    if (!decoded.ok) {
      setCommitteeKeyError({
        kind: 'i18n',
        key: 'myKey.loadInvalidUtf8',
        technical: 'code: my-key.invalid-utf8',
      });
      return;
    }
    const parsed = parseCommitteeKeyFileText(decoded.text);
    if (!parsed.ok) {
      setCommitteeKeyError({
        kind: 'i18n',
        key: 'myKey.loadInvalidJson',
        technical: `code: my-key.${parsed.code} · ${parsed.reason}`,
      });
      return;
    }
    setLoadedCommitteeKey(parsed.key);
    setCommitteeKeyJustCreated(false);
    if (rememberCommitteeKey) {
      saveRememberedCommitteeKey(parsed.key);
    }
  }

  function handleLoadPastedCommitteeKey(rawText: string): boolean {
    setCommitteeKeyError(null);
    setCommitteeKeySuccess(null);
    setNotice(null);
    const parsed = parseCommitteeKeyFileText(rawText);
    if (!parsed.ok) {
      setCommitteeKeyError({
        kind: 'i18n',
        key: 'myKey.loadInvalidJson',
        technical: `code: my-key.${parsed.code} · ${parsed.reason}`,
      });
      return false;
    }
    setLoadedCommitteeKey(parsed.key);
    setCommitteeKeyJustCreated(false);
    if (rememberCommitteeKey) {
      saveRememberedCommitteeKey(parsed.key);
    }
    return true;
  }

  function handleDownloadCommitteeKey() {
    if (!loadedCommitteeKey) return;
    try {
      const content = serializeCommitteeKeyFile(loadedCommitteeKey);
      const blob = new Blob([content], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = committeeKeyFilename(loadedCommitteeKey.memberId);
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setCommitteeKeyError({
        kind: 'i18n',
        key: 'myKey.loadReadFailed',
        technical: 'code: my-key.download-failed',
      });
    }
  }

  function handleToggleRememberCommitteeKey(checked: boolean) {
    setRememberCommitteeKey(checked);
    if (checked && loadedCommitteeKey) {
      saveRememberedCommitteeKey(loadedCommitteeKey);
    } else if (!checked) {
      clearRememberedCommitteeKey();
    }
  }

  function handleForgetCommitteeKey() {
    setLoadedCommitteeKey(null);
    setCommitteeKeyJustCreated(false);
    setRememberCommitteeKey(false);
    setCommitteeKeyError(null);
    setCommitteeKeySuccess(null);
    clearRememberedCommitteeKey();
  }

  function handleOneClickCommitteeKeySign() {
    if (!loadedCommitteeKey) return;
    setCommitteeKeyError(null);
    setCommitteeKeySuccess(null);
    setNotice(null);
    setTreasurerError(null);
    setPendingImport(null);
    if (!ensureFreshBeforeMutation()) return;

    const transientKeyJson = JSON.stringify({
      memberId: loadedCommitteeKey.memberId,
      secretKey: loadedCommitteeKey.secretKey,
      pubkey: loadedCommitteeKey.pubkey,
    });

    if (isRulesPending) {
      const result = applyOwnKeyRulesEndorsement({
        rawInput: transientKeyJson,
        mode: 'json',
        journalOk: journalVerify.ok,
        allowed: state?.allowed,
        currentRules: latestRules,
        currentRulesHash,
        data,
        at: new Date().toISOString(),
      });
      if (!result.ok) {
        setCommitteeKeyError({ kind: 'own-key', code: result.code, reason: result.reason });
        return;
      }

      const saved = persistMutation(result.nextData, { suppressNotice: true });
      if (!saved.ok) {
        if (!saved.conflict) {
          setCommitteeKeyError({
            kind: 'i18n',
            key: 'notice.ownKeySaveEndorseFailed',
            technical: `code: storage.write-failed · ${saved.error}`,
          });
        }
        return;
      }

      setCommitteeKeySuccess({
        kind: 'rules-signature',
        memberName: result.member.name,
        memberId: result.member.id,
        rulesHash: result.signature.rulesHash,
      });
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
      data,
      at: new Date().toISOString(),
    });
    if (!result.ok) {
      setCommitteeKeyError({ kind: 'own-key', code: result.code, reason: result.reason });
      return;
    }

    const saved = persistMutation(result.nextData, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setCommitteeKeyError({
          kind: 'i18n',
          key: 'notice.ownKeySaveApprovalFailed',
          technical: `code: storage.write-failed · ${saved.error}`,
        });
      }
      return;
    }

    setCommitteeKeySuccess({
      kind: 'approval',
      memberName: result.member.name,
      memberId: result.member.id,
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
    setGrantMemberPubkeyErrors({});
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
    setGrantMemberPubkeyErrors({});
  }

  function handleUpdateGrantMember(
    index: number,
    field: keyof NewGrantMemberInput,
    value: string
  ) {
    if (field === 'pubkey') {
      applyCoordinatorMemberPubkey(index, value);
      return;
    }
    setGrantMembers((prev) =>
      prev.map((row, i) => (i === index ? { ...row, [field]: value } : row))
    );
  }

  function applyCoordinatorMemberPubkey(index: number, raw: string) {
    const parsed = parseCoordinatorPubkeyInput(raw);
    if (!parsed.ok && parsed.code === 'secret-key-refused') {
      // Never retain a pasted or dropped secret key in form state or DOM.
      setGrantMembers((prev) =>
        prev.map((row, i) => (i === index ? { ...row, pubkey: '' } : row))
      );
      setGrantMemberPubkeyErrors((prev) => ({
        ...prev,
        [index]: { kind: 'i18n', key: 'rulesErr.secretKeyRefused' },
      }));
      return;
    }
    setGrantMemberPubkeyErrors((prev) => {
      if (!(index in prev)) return prev;
      const next = { ...prev };
      delete next[index];
      return next;
    });
    if (parsed.ok) {
      setGrantMembers((prev) =>
        prev.map((row, i) => {
          if (i !== index) return row;
          const nextId =
            row.id.trim().length === 0 && parsed.memberIdHint ? parsed.memberIdHint : row.id;
          return { ...row, id: nextId, pubkey: parsed.pubkey };
        })
      );
      return;
    }
    setGrantMembers((prev) =>
      prev.map((row, i) => (i === index ? { ...row, pubkey: parsed.value } : row))
    );
  }

  function handleCoordinatorPubkeyPaste(index: number, e: ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!text) return;
    const parsed = parseCoordinatorPubkeyInput(text);
    if ((!parsed.ok && parsed.code === 'secret-key-refused') || parsed.ok) {
      e.preventDefault();
      applyCoordinatorMemberPubkey(index, text);
    }
  }

  async function handleCoordinatorPubkeyDrop(index: number, e: DragEvent<HTMLElement>) {
    e.preventDefault();
    const droppedFile = e.dataTransfer?.files?.[0];
    if (droppedFile) {
      try {
        const buffer = await droppedFile.arrayBuffer();
        const decoded = decodeUtf8Strict(buffer);
        if (decoded.ok) {
          applyCoordinatorMemberPubkey(index, decoded.text);
        }
      } catch {
        // ignore unreadable drop
      }
      return;
    }
    const text = e.dataTransfer?.getData('text/plain') ?? '';
    if (text) {
      applyCoordinatorMemberPubkey(index, text);
    }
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
      setGrantFormErrors([{ kind: 'raw', message: startGrantGate.reason }]);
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
      state?.status,
      { openRequest: state?.openRequest, claim: state?.claim, journal: data.journal },
      enDict
    );
    if (!result.ok) {
      setGrantFormErrors(result.errors.map((err) => ({ kind: 'rules', rawError: err })));
      return;
    }

    const saved = persistMutation(result.data, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setGrantFormErrors([
          { kind: 'i18n', key: 'notice.grantStorageFailed', args: { error: saved.error } },
        ]);
      }
      return;
    }

    setCreatingGrant(false);
    setActiveRole('committee');
    setConfirmNewGrant(false);
    setPendingImport(null);
    setGrantFormErrors([]);
    setGrantMemberPubkeyErrors({});
    setCommitteeKeyError(null);
    setCommitteeKeySuccess(null);
    setSelectedHash('');
    setOpenedInThisSession(false);
    setEditingCopy(false);
    setEditErrors([]);
    setNewDecisionMilestoneId(result.milestoneId);
    // R6-11: persist the milestone draft so it survives reloads until the first decision.
    saveMilestoneDraft(result.rulesHash, result.milestoneId);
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
      text: t('notice.grantCreated', {
        grant: result.rules.grantId,
        hash: shortHash(result.rulesHash),
        threshold: result.rules.threshold,
        members: result.rules.members.length,
      }),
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
      setNewDecisionErrors(result.errors.map((err) => ({ kind: 'decision', rawError: err })));
      return;
    }

    const saved = persistMutation(result.nextData, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setNewDecisionErrors([
          {
            kind: 'i18n',
            key: 'notice.decisionSaveFailed',
            technical: `code: storage.write-failed · ${saved.error}`,
          },
        ]);
      }
      return;
    }

    setSelectedHash(result.decisionHash);
    // R6-11: the first decision locks the milestone; the draft is no longer needed.
    clearMilestoneDraft();
    setNewDecisionRecipient('');
    setNewDecisionAmountTaz('');
    setNewDecisionMemo('');
    setNewDecisionErrors([]);
    // R6-11: Notice strictly follows actual verified status & allowed actions.
    const nextNotice = formatFirstDecisionNotice(
      {
        decisionHash: result.decisionHash,
        amountZat: result.decision.amountZat,
        verify: result.verify,
      },
      dict
    );
    setNotice(nextNotice);
  }

  function handleStartEditCopy() {
    // Pre-existing fix: seed from the SELECTED entry, not always the original.
    if (!canEditCopy || !editCopySource) return;
    setDraftRecipient(editCopySource.decision.recipient);
    setDraftAmountTaz(zatToTaz(editCopySource.decision.amountZat));
    setDraftMemo(editCopySource.decision.memo);
    setEditErrors([]);
    setEditingCopy(true);
  }

  function handleSaveCopy(e: FormEvent) {
    e.preventDefault();
    if (!canEditCopy || !editCopySource || !currentRulesHash) return;
    if (!ensureFreshBeforeMutation()) return;

    const convertedAmount = tazToZat(draftAmountTaz);
    if (!convertedAmount.ok) {
      setEditErrors([{ kind: 'taz', rawError: convertedAmount.error }]);
      return;
    }

    // Bind new copies to the current rulesHash (R3-7).
    const candidate: Decision = buildCopyDecision(editCopySource.decision, currentRulesHash, {
      recipient: draftRecipient.trim(),
      amountZat: convertedAmount.amountZat,
      memo: draftMemo,
    });
    const checked = validateDecision(candidate, latestRules);
    if (!checked.ok) {
      setEditErrors(checked.errors.map((err) => ({ kind: 'decision', rawError: err })));
      return;
    }
    const nextHash = decisionHash(checked.value);
    const alreadyExists = decisionEntries.some((d) => d.hash === nextHash);
    if (alreadyExists) {
      handleSelectVersion(nextHash);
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
      handleSelectVersion(nextHash);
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
      setExternalApprovalError({
        kind: 'external-sig',
        sigKind: result.kind,
        code: result.code,
        reason: result.reason,
      });
      return;
    }

    const saved = persistMutation(result.nextData, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setExternalApprovalError({
          kind: 'i18n',
          key:
            result.kind === 'rules-signature'
              ? 'notice.externalSaveEndorseFailed'
              : 'notice.externalSaveApprovalFailed',
          technical: `code: storage.write-failed · ${saved.error}`,
        });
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
      setRecusalError({ kind: 'i18n', key: 'notice.recusalSelectMember' });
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
      setRecusalError({ kind: 'raw', message: result.reason });
      return;
    }

    const saved = persistMutation(result.nextData, { suppressNotice: true });
    if (!saved.ok) {
      if (!saved.conflict) {
        setRecusalError({
          kind: 'i18n',
          key: 'notice.recusalStorageFailed',
          args: { error: saved.error },
        });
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
      text: formatRecusalNotice(
        {
          memberLabel,
          milestoneId,
          rulesHash: result.rulesHash,
          threshold: result.rules.threshold,
          unreachable: isUnreachable,
        },
        dict
      ),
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
        setTreasurerError({ kind: 'raw', message: recCheck.error });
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
        setTreasurerError({
          kind: 'i18n',
          key: 'notice.openRequestRefused',
          args: {
            detail:
              check.errors.length > 0
                ? check.errors.join('; ')
                : t('notice.openRequestUnexpectedStatus', { status: check.state?.status ?? 'none' }),
          },
        });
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
          setTreasurerError({
            kind: 'i18n',
            key: 'notice.paymentRequestStorageFailed',
            args: { error: saved.error },
          });
        }
        return;
      }
      setEditingCopy(false);
      setEditErrors([]);
      clearTreasurerDrafts();
      setOpenedInThisSession(true);
    } catch (err) {
      setTreasurerError({
        kind: 'i18n',
        key: 'notice.buildRequestFailed',
        args: { error: err instanceof Error ? err.message : String(err) },
      });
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
      setTxidError({ kind: 'txid', rawError: checkedTxid.error });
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
        setTxidError({
          kind: 'txid',
          rawError: t('notice.cannotRecordPayment', { errors: check.errors.join('; ') }),
        });
        return;
      }
      const head = computeJournalHead(nextJournal);
      const saved = persistMutation({ journal: nextJournal, decisions: data.decisions, head });
      if (saved.ok) {
        clearTreasurerDrafts();
        setOpenedInThisSession(false);
      }
    } catch (err) {
      setTxidError({
        kind: 'txid',
        rawError: t('notice.failedRecordPaid', {
          error: err instanceof Error ? err.message : String(err),
        }),
      });
    }
  }

  function handleCancelRequest(e: FormEvent) {
    e.preventDefault();
    setTreasurerError(null);
    if (!journalVerify.ok || !state?.allowed.includes('cancel')) return;
    if (!ensureFreshBeforeMutation()) return;

    const reason = cancelReason.trim();
    if (reason.length === 0) {
      setTreasurerError({ kind: 'i18n', key: 'notice.provideCancelReason' });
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
        setTreasurerError({
          kind: 'i18n',
          key: 'notice.cannotCancel',
          args: { errors: check.errors.join('; ') },
        });
        return;
      }
      const head = computeJournalHead(nextJournal);
      const saved = persistMutation({ journal: nextJournal, decisions: data.decisions, head });
      if (saved.ok) {
        clearTreasurerDrafts();
        setOpenedInThisSession(false);
      }
    } catch (err) {
      setTreasurerError({
        kind: 'i18n',
        key: 'notice.failedCancel',
        args: { error: err instanceof Error ? err.message : String(err) },
      });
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
        setTreasurerError({
          kind: 'i18n',
          key: 'notice.cannotClose',
          args: { errors: check.errors.join('; ') },
        });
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
      setTreasurerError({
        kind: 'i18n',
        key: 'notice.failedClose',
        args: { error: err instanceof Error ? err.message : String(err) },
      });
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
      // N5: store a language-independent descriptor so the notice re-translates
      // when the user switches language after the export.
      setNotice({
        tone: 'success',
        descriptor: {
          kind: 'i18n',
          key: 'notice.exported',
          args: {
            filename: `bundle-${latestRules.grantId}-${milestoneId}.json`,
            seq: bundle.head.seq,
            hash: shortHash(bundle.head.hash),
          },
        },
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: t('notice.exportFailed', { error: err instanceof Error ? err.message : String(err) }),
      });
    }
  }

  // "Send to next person": same verified export as Export bundle.json, but as a
  // URL fragment copied to the clipboard (the bundle never leaves the browser).
  async function handlePickShareTarget(target: ShareTarget) {
    setNotice(null);
    if (!journalVerify.ok) return;
    if (!ensureFreshBeforeMutation()) return;
    const built = buildVerifiedExportBundle(data);
    if (!built.ok) {
      setNotice({ tone: 'error', text: built.error });
      return;
    }
    try {
      const url = await encodeBundleLink(built.bundle, target.kind, {
        member: target.kind === 'member' ? target.memberId : null,
      });
      const targetLabel =
        target.kind === 'member'
          ? t('share.forMember', { id: target.memberId })
          : t(`share.target.${target.kind}`);
      setShareLink({ url, targetLabel });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: t('notice.exportFailed', { error: err instanceof Error ? err.message : String(err) }),
      });
    }
  }

  function finalizeImportedData(params: {
    fileName: string;
    importedData: StoredData;
    verifiedCode: 0 | 1;
    verifiedKind: string;
    verifiedReasons: string[];
    linkRole?: ShareRole | null;
    linkMember?: string | null;
  }) {
    // Persist through the single compare-and-set path (re-checks freshness right before write, R3-5/R4-3).
    const saved = persistMutation(params.importedData);
    if (!saved.ok) return;

    const importedRules = getLatestRules(params.importedData.journal);
    setPendingImport(null);
    // R6-11: import replaces the grant; a stale milestone draft must not leak in.
    clearMilestoneDraft();
    setOpenedInThisSession(false);
    setEditingCopy(false);
    setEditErrors([]);
    setConfirmNewGrant(false);
    setCreatingGrant(false);
    setNewDecisionMilestoneId(
      params.importedData.decisions[0]?.milestoneId ??
        importedRules?.recusals[0]?.milestoneId ??
        'm1'
    );
    setNewDecisionRecipient('');
    setNewDecisionAmountTaz('');
    setNewDecisionMemo('');
    setNewDecisionErrors([]);
    // R6-12: Clear external signature feedback, drafts, and in-memory key on import.
    setExternalApprovalText('');
    setExternalApprovalError(null);
    setExternalApprovalSuccess(null);
    setCommitteeKeyError(null);
    setCommitteeKeySuccess(null);
    setRecusalMemberId('');
    setRecusalError(null);
    setWalletMemoInput('');
    handleForgetOwnKey();
    clearTreasurerDrafts();
    setSelectedHash(safeFirstDecisionHash(params.importedData.decisions));
    const importedVerify = verifyJournal(params.importedData.journal, params.importedData.decisions);
    const importedState = importedVerify.ok ? importedVerify.state : undefined;
    if (params.linkRole) {
      // A share link names its role explicitly: select it (and hint the member id).
      setEntryRole(params.linkRole);
      saveStoredEntryRole(params.linkRole);
      setShowRoleChooser(false);
      setActiveRole(entryRoleToTab(params.linkRole));
      if (
        params.linkRole === 'member' &&
        params.linkMember &&
        importedRules?.members.some((member) => member.id === params.linkMember)
      ) {
        setOwnKeyMemberId(params.linkMember);
      }
      // The fragment has been consumed: a reload must not re-import the same link.
      clearShareLinkFragment();
    } else {
      setActiveRole(
        entryRole && entryRole !== 'demo'
          ? entryRoleToTab(entryRole)
          : getRecommendedRole({
              status: importedState?.status,
              hasBlockedOpenRequest: Boolean(
                importedState?.status === 'blocked' &&
                  importedState.openRequest &&
                  !importedState.claim
              ),
            })
      );
    }

    if (params.verifiedCode === 0) {
      setNotice(
        params.linkRole
          ? {
              tone: 'success',
              text: t('share.openedNotice', { count: params.importedData.journal.length }),
            }
          : {
              tone: 'success',
              text: t('notice.imported', { filename: params.fileName, kind: params.verifiedKind }),
            }
      );
    } else {
      // M2: a valid but incomplete bundle (pending share link or file) gets a
      // notice that says what is pending (signatures/votes) and what to do next,
      // instead of pointing at a banner that does not exist.
      const pendingText = formatPendingImportNotice({
        status: importedState?.status,
        endorsedCount: importedRules
          ? getCurrentPeriodEndorsements(params.importedData.journal, importedRules)
              ?.endorsedCount
          : undefined,
        threshold: importedRules?.threshold,
        verdict: importedState?.verdict,
        dict,
      });
      if (pendingText) {
        setNotice({ tone: 'warn', text: pendingText });
      } else {
        setNotice({
          tone: 'warn',
          text: t('notice.importedWarnings', { filename: params.fileName }),
          technical: `code: import.verify-code-1 · ${params.verifiedReasons.join('; ')}`,
        });
      }
    }
  }

  function handleConfirmImportReplace() {
    if (!pendingImport) return;
    const fresh = ensureFreshBeforeMutation();
    if (!fresh) return; // reloaded; applyLoadedSnapshot already cleared the prompt

    // R7-1: re-check against the snapshot the prompt was bound to, re-run the import
    // policy, and reject the replacement if anything changed since the prompt.
    const check = evaluatePendingImportConfirmation({
      current: fresh,
      bound: { token: pendingImport.boundToken, raw: pendingImport.boundRaw },
      importedData: pendingImport.data,
    });
    if (check.action === 'stale') {
      setPendingImport(null);
      setNotice({ tone: 'warn', descriptor: { kind: 'i18n', key: 'importConfirm.stale' } });
      return;
    }
    if (check.action === 'refuse') {
      setPendingImport(null);
      setNotice({
        tone: 'error',
        descriptor: {
          kind: 'import',
          importKind:
            check.code === 'local-corrupt'
              ? 'local-corrupt'
              : check.code === 'closed'
                ? 'local-closed'
                : 'not-extension',
          detail: check.reason,
          localStatus: state?.status,
        },
      });
      return;
    }
    finalizeImportedData({
      fileName: pendingImport.fileName,
      importedData: pendingImport.data,
      verifiedCode: pendingImport.verifiedCode,
      verifiedKind: pendingImport.verifiedKind,
      verifiedReasons: pendingImport.verifiedReasons,
      linkRole: pendingImport.linkRole,
      linkMember: pendingImport.linkMember,
    });
  }

  /**
   * Shared import path for both bundle.json files and share links (#zgg=...):
   * identical verification, extension policy and confirmation prompts, no bypass.
   */
  function importFromText(params: ImportFromTextParams) {
    setNotice(null);
    setPendingImport(null);

    // Re-check rendered snapshot freshness synchronously AFTER awaiting the async
    // input read (file read or link decode) (R4-3).
    const freshSnap = ensureFreshBeforeMutation();
    if (!freshSnap) return;

    try {
      const verified = verifyBundle(params.text);
      if (verified.code === 2) {
        setNotice({
          tone: 'error',
          descriptor: {
            kind: 'import',
            importKind: 'corrupt-bundle',
            detail: verified.reasons.join('; '),
          },
        });
        return;
      }

      const parsed = parseStrictJson(params.text) as Bundle;
      const importHeadCheck = verifyHeadMatchesJournal(parsed.journal, parsed.head);
      if (!importHeadCheck.ok) {
        setNotice({
          tone: 'error',
          descriptor: {
            kind: 'import',
            importKind: 'head-mismatch',
            detail: importHeadCheck.error,
          },
        });
        return;
      }
      const importCheck = verifyJournal(parsed.journal, parsed.decisions);
      if (!importCheck.ok) {
        setNotice({
          tone: 'error',
          descriptor: {
            kind: 'import',
            importKind: 'invalid-journal',
            detail: importCheck.errors.join('; '),
          },
        });
        return;
      }

      // Enforce local-journal import policy against freshly read storage (R3-3, R6-9).
      if (!freshSnap.load.ok) {
        setNotice({
          tone: 'error',
          descriptor: {
            kind: 'import',
            importKind: 'local-corrupt',
            detail: freshSnap.load.error,
          },
        });
        return;
      }
      const localData = freshSnap.load.data;
      const localVerify = verifyJournal(localData.journal, localData.decisions);
      if (!localVerify.ok || !localVerify.state) {
        setNotice({
          tone: 'error',
          descriptor: {
            kind: 'import',
            importKind: 'local-corrupt',
            detail: localVerify.errors.join('; '),
          },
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
        if (policy.requiresConfirmation) {
          // R6-9: Offer Export bundle.json and require explicit confirmation before discarding local endorsements.
          setPendingImport({
            fileName: params.fileName,
            data: importedData,
            verifiedCode: verified.code,
            verifiedKind: verified.kind,
            verifiedReasons: verified.reasons,
            reason: policy.reason,
            linkRole: params.linkRole ?? null,
            linkMember: params.linkMember ?? null,
            // R7-1: bind the prompt to the exact snapshot the policy was checked against.
            boundToken: freshSnap.token,
            boundRaw: freshSnap.raw,
          });
          return;
        }
        setNotice({
          tone: 'error',
          descriptor: {
            kind: 'import',
            importKind: policy.code === 'closed' ? 'local-closed' : 'not-extension',
            detail: policy.reason,
            localStatus: localVerify.state.status,
          },
        });
        return;
      }

      finalizeImportedData({
        fileName: params.fileName,
        importedData,
        verifiedCode: verified.code,
        verifiedKind: verified.kind,
        verifiedReasons: verified.reasons,
        linkRole: params.linkRole ?? null,
        linkMember: params.linkMember ?? null,
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        descriptor: {
          kind: 'import',
          importKind: 'unexpected',
          detail: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  async function handleImportBundle(e: ChangeEvent<HTMLInputElement>) {
    setNotice(null);
    setPendingImport(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    let buffer: ArrayBuffer;
    try {
      buffer = await file.arrayBuffer();
    } catch (err) {
      setNotice({
        tone: 'error',
        descriptor: {
          kind: 'import',
          importKind: 'read-failed',
          detail: `${file.name}: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
      return;
    }

    // Strict UTF-8 decoding with fatal=true (R3-8).
    const decoded = decodeUtf8Strict(buffer);
    if (!decoded.ok) {
      setNotice({
        tone: 'error',
        descriptor: { kind: 'import', importKind: 'invalid-utf8', detail: `${file.name}: ${decoded.error}` },
      });
      return;
    }

    importFromText({ text: decoded.text, fileName: file.name });
  }

  const loadedKeyMatch = useMemo(
    () =>
      loadedCommitteeKey
        ? verifyOwnKeyMatchesMember({
            memberId: loadedCommitteeKey.memberId,
            derivedPubkey: loadedCommitteeKey.pubkey,
            currentRules: latestRules,
          })
        : null,
    [loadedCommitteeKey, latestRules]
  );

  const roleChecklistSteps = useMemo(() => {
    if (!entryRole) return [];
    return buildRoleChecklist(
      entryRole,
      {
        status: state?.status,
        isDemoMode,
        needsFirstDecision,
        isRulesPending,
        endorsedCount: endorsements?.endorsedCount ?? 0,
        hasLoadedKey: loadedCommitteeKey !== null,
        loadedMemberId: loadedCommitteeKey?.memberId ?? null,
        loadedKeyMatchesGrant: Boolean(loadedKeyMatch?.ok),
        memberAlreadyEndorsed: Boolean(
          loadedCommitteeKey &&
            endorsements?.endorsedMemberIds.includes(loadedCommitteeKey.memberId)
        ),
        // M4/M5: Done only from this member's own journal record (counted or recused).
        memberAlreadyApproved: loadedKeyHasRecordedApproval,
        memberIsRecused: Boolean(
          loadedCommitteeKey && recusedSet.has(loadedCommitteeKey.memberId)
        ),
        memoMatches: walletMemoResult?.status === 'matches',
      },
      t
    );
  }, [
    entryRole,
    state?.status,
    isDemoMode,
    needsFirstDecision,
    isRulesPending,
    endorsements,
    loadedCommitteeKey,
    loadedKeyMatch,
    loadedKeyHasRecordedApproval,
    recusedSet,
    walletMemoResult,
    t,
  ]);

  const isStrictRoleView = entryRole !== null && entryRole !== 'demo';

  const stepperNextStepText = useMemo(() => {
    if (!entryRole || entryRole === 'demo') {
      return flowStepper.nextStepText;
    }
    return buildRoleNextStepText(
      {
        role: entryRole,
        status: state?.status,
        isDemoMode,
        needsFirstDecision,
        isRulesPending,
        hasLoadedKey: loadedCommitteeKey !== null,
        loadedMemberId: loadedCommitteeKey?.memberId ?? null,
        loadedKeyMatchesGrant: Boolean(loadedKeyMatch?.ok),
        memberIsRecused: Boolean(
          loadedCommitteeKey && recusedSet.has(loadedCommitteeKey.memberId)
        ),
        memberAlreadyEndorsed: Boolean(
          loadedCommitteeKey &&
            endorsements?.endorsedMemberIds.includes(loadedCommitteeKey.memberId)
        ),
        memberAlreadyApproved: loadedKeyHasRecordedApproval,
        openedInThisSession,
        canShowOpenRequestVisual,
        requestFailedReconcile: Boolean(
          openReconcile && (!openReconcile.ok || openReconcile.problems.length > 0)
        ),
        memoMatches: walletMemoResult?.status === 'matches',
      },
      t
    );
  }, [
    isStrictRoleView,
    entryRole,
    flowStepper.nextStepText,
    state?.status,
    isDemoMode,
    needsFirstDecision,
    isRulesPending,
    loadedCommitteeKey,
    loadedKeyMatch,
    recusedSet,
    endorsements,
    loadedKeyHasRecordedApproval,
    openedInThisSession,
    canShowOpenRequestVisual,
    openReconcile,
    walletMemoResult,
    t,
  ]);

  function handleSelectEntryRole(role: EntryRole) {
    setEntryRole(role);
    saveStoredEntryRole(role);
    setShowRoleChooser(false);
    setActiveRole(entryRoleToTab(role));
    if (role === 'coordinator' && isDemoMode && startGrantGate.ok) {
      handleOpenNewGrantForm();
    } else {
      setCreatingGrant(false);
      setGrantFormErrors([]);
      setGrantMemberPubkeyErrors({});
    }
  }

  function handleSwitchRole() {
    setShowRoleChooser(true);
  }

  function handleToggleIntro(nextCollapsed: boolean) {
    setIntroCollapsed(nextCollapsed);
    saveIntroCollapsed(nextCollapsed);
  }

  function handleStartGuidedDemo() {
    if (decisionEntries.length === 0 && startGrantGate.ok) {
      handleConfirmReset();
    }
    setActiveRole('committee');
    if (guidedStartRef.current && typeof guidedStartRef.current.scrollIntoView === 'function') {
      guidedStartRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
        setNotice({ tone: 'error', text: t('notice.resetFailed', { error: saved.error }) });
      }
      return;
    }
    setSelectedHash(safeFirstDecisionHash(fresh.decisions));
    setActiveRole(
      entryRole && entryRole !== 'demo' ? entryRoleToTab(entryRole) : 'committee'
    );
    clearMilestoneDraft();
    setOpenedInThisSession(false);
    setPendingImport(null);
    setConfirmReset(false);
    setConfirmNewGrant(false);
    setCreatingGrant(false);
    setNewDecisionMilestoneId(fresh.decisions[0]?.milestoneId ?? 'm1');
    setGrantFormErrors([]);
    setNewDecisionRecipient('');
    setNewDecisionAmountTaz('');
    setNewDecisionMemo('');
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
      text: t('notice.resetDone'),
    });
  }

  // Build reconcile checklist items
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

  function handleDownloadRawBackup() {
    setNotice(null);
    const backup = buildRawBackupFile(snapshotRaw, storageFailureKind);
    if (!backup) {
      setNotice({ tone: 'error', text: t('notice.noRawBackup') });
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
        text: t('notice.backupRequested', { filename: backup.filename }),
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: t('notice.backupFailed', { error: err instanceof Error ? err.message : String(err) }),
      });
    }
  }

  const committeeKeyPanelElement = (
    <CommitteeKeyPanel
      loadedKey={loadedCommitteeKey}
      justCreated={committeeKeyJustCreated}
      rememberOnDevice={rememberCommitteeKey}
      currentRules={latestRules}
      isRulesPending={isRulesPending}
      canEndorseRules={canEndorseRules}
      canApprove={canApprove}
      alreadyEndorsed={Boolean(
        loadedCommitteeKey &&
          endorsements?.endorsedMemberIds.includes(loadedCommitteeKey.memberId)
      )}
      alreadyApproved={loadedKeyHasRecordedApproval}
      signDisabledReason={signDisabledReason}
      endorseDisabledReason={endorseGate.ok ? null : endorseGate.reason}
      isDemoMode={isDemoMode}
      highlightCreateWhenEmpty={entryRole === 'member' || !isDemoMode}
      panelError={resolvedCommitteeKeyError}
      panelSuccess={committeeKeySuccessDisplay}
      onCreateKey={handleCreateCommitteeKey}
      onLoadKeyFile={handleLoadCommitteeKeyFile}
      onLoadPastedKey={handleLoadPastedCommitteeKey}
      onDownloadKey={handleDownloadCommitteeKey}
      onToggleRemember={handleToggleRememberCommitteeKey}
      onForgetKey={handleForgetCommitteeKey}
      onOneClickSign={handleOneClickCommitteeKeySign}
      t={t}
      dict={dict}
    />
  );

  const firstDecisionFormElement = needsFirstDecision ? (
    <Paper withBorder p="md" radius="md">
      <form onSubmit={handleCreateFirstDecision} data-testid="new-decision-form">
        <Stack gap="sm">
          <Group justify="space-between" align="center" wrap="wrap">
            <Text fw={700} size="sm">
              {t('newDecision.title', { grant: latestRules.grantId })}
            </Text>
            <Badge color="blue" variant="light" size="sm">
              {t('newDecision.testnetUaPill')}
            </Badge>
          </Group>
          <Text size="xs" c="dimmed">
            {t('newDecision.introBefore')}
            <strong>{t('action.editCopy')}</strong>
            {t('newDecision.introAfter')}
          </Text>

          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <TextInput
              label={t('newDecision.milestoneLabel')}
              classNames={{ input: 'mono' }}
              value={newDecisionMilestoneId}
              onChange={(e) => {
                const value = e.currentTarget.value;
                setNewDecisionMilestoneId(value);
                // R6-11: persist the draft so it survives reloads until the first decision.
                if (needsFirstDecision && currentRulesHash) {
                  saveMilestoneDraft(currentRulesHash, value);
                }
              }}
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
            placeholder={t('newDecision.memoPlaceholder')}
            value={newDecisionMemo}
            onChange={(e) => setNewDecisionMemo(e.currentTarget.value)}
            error={
              newDecisionMemoBytes > MAX_MEMO_BYTES
                ? `${newDecisionMemoBytes} / ${MAX_MEMO_BYTES}`
                : undefined
            }
          />

          {newDecisionMemoPii.hasWarning && newDecisionMemoPii.message && (
            <Alert
              color="yellow"
              variant="light"
              role="status"
              data-testid="new-decision-pii-warning"
              title={t('newDecision.piiTitle')}
            >
              <Text size="sm">{newDecisionMemoPii.message}</Text>
            </Alert>
          )}

          {resolvedNewDecisionErrors.length > 0 && (
            <Alert
              color="red"
              variant="light"
              role="alert"
              data-testid="new-decision-errors"
            >
              <Stack gap="xs">
                {resolvedNewDecisionErrors.map((err, i) => (
                  <Box key={i}>
                    <Text size="sm">{err.message}</Text>
                    <Text size="xs" c="dimmed" className="mono break-all">
                      {err.technical}
                    </Text>
                  </Box>
                ))}
              </Stack>
            </Alert>
          )}

          <Group gap="xs">
            <Button
              type="submit"
              size="xs"
              variant={primaryAction === 'add-first-decision' ? 'filled' : 'default'}
              data-testid="create-first-decision-submit"
            >
              {t('newDecision.submit')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Paper>
  ) : null;

  const resetConfirmModal = (
    <Modal
      opened={confirmReset}
      onClose={() => setConfirmReset(false)}
      title={t('header.confirmResetAria')}
      size="sm"
    >
      <Stack gap="md">
        <Text size="sm">{t('header.confirmResetPrompt')}</Text>
        <Group justify="flex-end" gap="xs">
          <Button variant="default" size="xs" onClick={() => setConfirmReset(false)}>
            {t('common.cancel')}
          </Button>
          <Button color="red" variant="filled" size="xs" onClick={handleConfirmReset}>
            {t('header.confirmReset')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );

  // SAFE RECOVERY VIEW for structurally corrupt or legacy (no-head) storage/journal
  if (isCorrupt) {
    const isLegacyStorage = storageFailureKind === 'legacy-no-head';
    const rawBackupAvailable = snapshotRaw !== null;
    return (
      <Container size={1180} py="md" px="md" className="zgg-app-container">
        <Stack gap="md">
          {resetConfirmModal}
          <Paper component="header" withBorder radius="lg" p="md" shadow="sm" className="zgg-header">
            <Group justify="space-between" align="flex-start" wrap="wrap" gap="md" className="zgg-header-group">
              <Stack gap={6} style={{ minWidth: 0 }}>
                <Group gap="xs" wrap="wrap">
                  <ThemeIcon color="zcash" variant="light" size={34} radius="md">
                    <ShieldIcon size={20} />
                  </ThemeIcon>
                  <Title order={1} size="h3">
                    {t('brand.name')}
                  </Title>
                  <Badge color="blue" variant="light" size="sm">
                    {t('header.testnetPill')}
                  </Badge>
                </Group>
                <Group gap="xs" wrap="wrap">
                  <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                    {t('header.storageLabel')}
                  </Text>
                  <code className="mono">{STORAGE_KEY}</code>
                </Group>
              </Stack>

              <Stack align="flex-end" gap="xs" className="zgg-header-controls">
                <Group gap="xs" wrap="wrap" justify="flex-end" className="zgg-header-actions">
                  <LangSwitcher lang={lang} onSelect={setLang} ariaLabel={t('lang.switcherAria')} />
                  <ThemeToggle t={t} />
                </Group>
                <Badge
                  color={isLegacyStorage ? 'yellow' : 'red'}
                  variant="light"
                  size="md"
                  leftSection={<StatusToneIcon tone={isLegacyStorage ? 'warn' : 'danger'} />}
                  data-testid="header-status"
                >
                  {isLegacyStorage ? t('status.legacyStorage') : t('status.corruptJournal')}
                </Badge>
                <Group gap="xs" wrap="wrap" className="zgg-header-actions">
                  <Button type="button" variant="default" size="xs" disabled>
                    {t('action.exportBundle')}
                  </Button>
                  <Button type="button" variant="default" size="xs" disabled>
                    {t('action.importBundle')}
                  </Button>
                  <Button
                    type="button"
                    color="red"
                    variant="light"
                    size="xs"
                    className="zgg-reset-btn"
                    onClick={() => setConfirmReset(true)}
                  >
                    {t('action.resetDemo')}
                  </Button>
                </Group>
              </Stack>
            </Group>
          </Paper>

          <Alert
            color="red"
            variant="light"
            role="alert"
            icon={<XCircleIcon size={18} />}
            title={
              isLegacyStorage ? t('recovery.legacyBanner') : t('recovery.corruptBanner')
            }
          >
            <Stack component="ul" gap={4} m={0} pl="md">
              {journalVerify.errors.map((err, i) => (
                <li key={i}>
                  <Text size="sm">{err}</Text>
                </li>
              ))}
            </Stack>
          </Alert>

          {resolvedNotice && (
            <Alert
              color={toneToColor(resolvedNotice.tone)}
              variant="light"
              role="status"
              withCloseButton
              closeButtonLabel={t('common.dismiss')}
              onClose={() => setNotice(null)}
            >
              <Text size="sm">{resolvedNotice.text}</Text>
            </Alert>
          )}

          <Card component="main" padding="lg">
            <Stack gap="sm">
              {isLegacyStorage ? (
                <>
                  <Title order={2} size="h3">
                    {t('recovery.legacyTitle')}
                  </Title>
                  <Text size="sm">
                    {t('recovery.legacyTextBefore')}
                    <code className="mono">{STORAGE_KEY}</code>
                    {t('recovery.legacyTextMid')}
                    <code className="mono">head &#123; seq, hash &#125;</code>
                    {t('recovery.legacyTextAfter')}
                  </Text>
                  {rawBackupAvailable && (
                    <Group gap="xs">
                      <Button
                        type="button"
                        variant="filled"
                        data-testid="download-raw-backup"
                        onClick={handleDownloadRawBackup}
                      >
                        {t('recovery.downloadRawBackup')}
                      </Button>
                    </Group>
                  )}
                  <Text size="sm" c="dimmed">
                    <strong>{t('recovery.stepsLabel')}</strong> (1){' '}
                    {t('recovery.step1Before')}
                    <strong>{t('recovery.downloadRawBackup')}</strong>
                    {t('recovery.step1After')}
                    <code className="mono">{STORAGE_KEY}</code>
                    {t('recovery.step1End')} (2){' '}
                    {t('recovery.step2Before')}
                    <strong>{t('action.resetDemo')}</strong>
                    {t('recovery.step2After')} (3){' '}
                    {t('recovery.step3Before')}
                    <code className="mono">bundle.json</code>
                    {t('recovery.step3Mid')}
                    <code className="mono">zgg verify --expect-rules</code>
                    {t('recovery.step3After')}
                  </Text>
                </>
              ) : (
                <>
                  <Title order={2} size="h3">
                    {t('recovery.safeTitle')}
                  </Title>
                  <Text size="sm">
                    {t('recovery.safeTextBefore')}
                    <code className="mono">{STORAGE_KEY}</code>
                    {t('recovery.safeTextAfter')}
                  </Text>
                  {rawBackupAvailable && (
                    <Group gap="xs">
                      <Button
                        type="button"
                        variant="default"
                        data-testid="download-raw-backup"
                        onClick={handleDownloadRawBackup}
                      >
                        {t('recovery.downloadRawBackup')}
                      </Button>
                    </Group>
                  )}
                  <Text size="sm" c="dimmed">
                    {t('recovery.safeHintBefore')}
                    <strong>{t('action.resetDemo')}</strong>
                    {t('recovery.safeHintAfter')}
                  </Text>
                </>
              )}
            </Stack>
          </Card>
        </Stack>
      </Container>
    );
  }

  return (
    <Container size={1180} py="md" px="md" className="zgg-app-container">
      <Stack gap="md">
        {resetConfirmModal}

        {/* R6-9: MODAL CONFIRMATION BEFORE IMPORT DISCARDS USER-RECORDED RULES ENDORSEMENTS */}
        <Modal
          opened={Boolean(pendingImport)}
          onClose={() => setPendingImport(null)}
          title={t('importConfirm.title')}
          size="md"
        >
          {pendingImport && (
            <Stack gap="md" role="alert" data-testid="confirm-import-replace">
              <Text size="sm">
                {t('importConfirm.textBefore')}
                <code className="mono">{pendingImport.fileName}</code>
                {t('importConfirm.textMid')}
                <code className="mono">bundle.json</code>
                {t('importConfirm.textAfter')}
              </Text>
              <Text size="xs" c="dimmed" className="mono break-all">
                code: import.endorsements-discard · {pendingImport.reason}
              </Text>
              <Group justify="flex-end" gap="xs" wrap="wrap">
                <Button type="button" variant="default" size="xs" onClick={handleExportBundle}>
                  {t('action.exportBundle')}
                </Button>
                <Button
                  type="button"
                  color="red"
                  variant="filled"
                  size="xs"
                  data-testid="confirm-import-replace-btn"
                  onClick={handleConfirmImportReplace}
                >
                  {t('importConfirm.replace')}
                </Button>
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  onClick={() => setPendingImport(null)}
                >
                  {t('common.cancel')}
                </Button>
              </Group>
            </Stack>
          )}
        </Modal>

        {/* SEND TO NEXT PERSON — SHARE LINK (bundle in the URL fragment) */}
        <Modal
          opened={shareLink !== null}
          onClose={() => setShareLink(null)}
          title={t('share.modalTitle')}
          size="lg"
          data-testid="share-link-modal"
        >
          {shareLink && (
            <Stack gap="sm">
              <Text size="sm" c="dimmed">
                {t('share.modalTarget', { target: shareLink.targetLabel })}
              </Text>
              <TextInput
                readOnly
                value={shareLink.url}
                classNames={{ input: 'mono break-all' }}
                aria-label={t('share.modalTitle')}
                data-testid="share-link-field"
              />
              <CopyActionButton
                value={shareLink.url}
                label={t('common.copy')}
                copiedLabel={t('common.copied')}
              />
              <Text size="xs" c="dimmed">
                {t('share.note')}
              </Text>
            </Stack>
          )}
        </Modal>

        {/* START A NEW GRANT CONFIRMATION MODAL */}
        <Modal
          opened={confirmNewGrant}
          onClose={() => setConfirmNewGrant(false)}
          title={t('header.confirmNewGrantAria')}
          size="sm"
        >
          <Stack gap="md" data-testid="confirm-new-grant">
            <Text size="sm">{t('header.confirmNewGrantPrompt')}</Text>
            <Group justify="flex-end" gap="xs" wrap="wrap">
              <Button type="button" variant="default" size="xs" onClick={handleExportBundle}>
                {t('action.exportBundle')}
              </Button>
              <Button
                type="button"
                variant="filled"
                size="xs"
                data-testid="confirm-new-grant-proceed"
                disabled={!startGrantGate.ok}
                onClick={handleOpenNewGrantForm}
              >
                {t('common.continue')}
              </Button>
              <Button
                type="button"
                variant="default"
                size="xs"
                onClick={() => setConfirmNewGrant(false)}
              >
                {t('common.cancel')}
              </Button>
            </Group>
          </Stack>
        </Modal>

        {/* HEADER */}
        <Paper component="header" withBorder radius="lg" p="md" shadow="sm" className="zgg-header">
          <Group justify="space-between" align="center" wrap="wrap" gap="md" className="zgg-header-group">
            <Stack gap={6} style={{ minWidth: 0 }}>
              <Group gap="xs" wrap="wrap">
                <ThemeIcon color="zcash" variant="light" size={34} radius="md">
                  <ShieldIcon size={20} />
                </ThemeIcon>
                <Title order={1} size="h3">
                  {t('brand.name')}
                </Title>
                {isDemoMode ? (
                  <Badge color="zcash" variant="light" size="sm">
                    {t('header.testnetDemoPill')}
                  </Badge>
                ) : (
                  <Badge color="blue" variant="light" size="sm">
                    {t('header.testnetPill')}
                  </Badge>
                )}
              </Group>
              <Group gap="xs" wrap="wrap" className="zgg-meta-row">
                <Group gap={6}>
                  <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                    {t('header.grantLabel')}
                  </Text>
                  <code className="mono">{latestRules.grantId}</code>
                </Group>
                <Text c="dimmed" size="xs">
                  ·
                </Text>
                <Group gap={6}>
                  <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                    {t('header.milestoneLabel')}
                  </Text>
                  <code className="mono">{milestoneId}</code>
                </Group>
              </Group>
            </Stack>

            <Stack align="flex-end" gap="xs" className="zgg-header-controls">
              <Group gap="xs" wrap="wrap" justify="flex-end" className="zgg-header-actions">
                {entryRole && (
                  <Badge
                    color={roleBadgeColor(entryRole)}
                    variant="light"
                    size="md"
                    data-testid="current-role-badge"
                  >
                    {formatRoleBadgeLabel(
                      entryRole,
                      loadedCommitteeKey?.memberId ?? null,
                      t
                    )}
                  </Badge>
                )}
                {onGoHome && (
                  <Button
                    type="button"
                    variant="subtle"
                    size="xs"
                    data-testid="demo-home-btn"
                    onClick={onGoHome}
                  >
                    {t('landing.backHome')}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  data-testid="switch-role-btn"
                  onClick={handleSwitchRole}
                >
                  {t('header.switchRole')}
                </Button>
                <LangSwitcher lang={lang} onSelect={setLang} ariaLabel={t('lang.switcherAria')} />
                <ThemeToggle t={t} />
                {!isStrictRoleView && (
                  <Button
                    type="button"
                    color="red"
                    variant="light"
                    size="xs"
                    className="zgg-reset-btn"
                    data-testid="header-reset-demo-btn"
                    onClick={() => {
                      setConfirmNewGrant(false);
                      setConfirmReset(true);
                    }}
                  >
                    {t('action.resetDemo')}
                  </Button>
                )}
              </Group>
              <Group gap="xs" wrap="wrap" justify="flex-end" className="zgg-header-status-row">
                <Badge
                  color={toneToColor(badge.tone)}
                  variant="light"
                  size="md"
                  leftSection={<StatusToneIcon tone={badge.tone} />}
                  data-testid="header-status"
                >
                  {badge.label}
                </Badge>
                {state?.claim?.demo && (
                  <Badge color="yellow" variant="light" size="sm">
                    {t('header.demoTxidPill')}
                  </Badge>
                )}
              </Group>
            </Stack>
          </Group>
        </Paper>

        {/* TOP-LEVEL ROLE ENTRY CHOOSER / PER-ROLE CHECKLIST (RIGHT UNDER HEADER, ABOVE DEMO STEPPER) */}
        {showRoleChooser ? (
          <RoleEntryChooser
            selectedRole={entryRole}
            onSelectRole={handleSelectEntryRole}
            t={t}
          />
        ) : (
          entryRole && (
            <RoleChecklistCard
              role={entryRole}
              steps={roleChecklistSteps}
              canStartNewGrant={startGrantGate.ok}
              startGrantDisabledReason={startGrantGate.ok ? undefined : startGrantGate.reason}
              onSwitchRole={handleSwitchRole}
              onStartNewGrant={() => {
                setConfirmReset(false);
                handleOpenNewGrantForm();
              }}
              onImportGrantFile={() => fileInputRef.current?.click()}
              onExportBundle={handleExportBundle}
              onPickShareTarget={handlePickShareTarget}
              shareMemberOptions={shareMemberOptions}
              onResetDemo={() => {
                setConfirmNewGrant(false);
                setConfirmReset(true);
              }}
              t={t}
            />
          )
        )}

        {/* EXPLICIT DEMO MODE BANNER */}
        {isDemoMode && (
          <Alert
            color="yellow"
            variant="light"
            className="zgg-demo-banner"
            role="status"
            data-testid="demo-mode-banner"
            icon={<AlertTriangleIcon size={18} />}
            title={t('demo.banner.text')}
          >
            <Text size="sm">
              {t('demo.banner.hintBefore')}
              <strong>{t('action.startNewGrant')}</strong>
              {t('demo.banner.hintAfter')}
            </Text>
          </Alert>
        )}

        {/* INTRO / HERO (COLLAPSIBLE AFTER FIRST VIEW; HIDDEN IN STRICT REAL-ROLE VIEWS) */}
        <Card
          component="section"
          padding={introCollapsed ? 'sm' : 'lg'}
          className={introCollapsed ? 'hero-collapsed' : 'zgg-hero-card'}
          aria-label={t('hero.ariaLabel')}
          data-testid="intro-hero"
          hidden={isStrictRoleView}
          aria-hidden={isStrictRoleView || undefined}
          style={isStrictRoleView ? { display: 'none' } : undefined}
        >
          {introCollapsed ? (
            <Group justify="space-between" align="center" wrap="wrap" gap="sm">
              <Group gap="xs" wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
                <ThemeIcon color="zcash" variant="light" size="sm" radius="sm">
                  <ShieldIcon size={14} />
                </ThemeIcon>
                <Text size="sm" c="dimmed">
                  {t('hero.collapsedSummary')}
                </Text>
              </Group>
              <Group gap="xs" wrap="wrap">
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  leftSection={<PlayIcon size={13} />}
                  data-testid="start-guided-demo-btn"
                  onClick={handleStartGuidedDemo}
                >
                  {t('hero.startDemo')}
                </Button>
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  rightSection={<ChevronDownIcon size={14} />}
                  data-testid="toggle-intro-btn"
                  aria-expanded={false}
                  onClick={() => handleToggleIntro(false)}
                >
                  {t('hero.showOverview')}
                </Button>
              </Group>
            </Group>
          ) : (
            <Stack gap="md">
              <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
                <Stack gap={6} style={{ flex: '1 1 260px', minWidth: 0 }}>
                  <Text size="xs" fw={600} tt="uppercase" c="dimmed" style={{ letterSpacing: '0.07em' }}>
                    {t('hero.eyebrow')}
                  </Text>
                  <Title order={2} size="h3">
                    {t('hero.headline')}
                  </Title>
                  <Text size="sm" c="dimmed" maw={760}>
                    {t('hero.subline')}
                  </Text>
                </Stack>
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  data-testid="toggle-intro-btn"
                  aria-expanded={true}
                  onClick={() => handleToggleIntro(true)}
                >
                  {t('hero.hideOverview')}
                </Button>
              </Group>

              <Box className="zgg-hero-roles" aria-label={t('hero.ariaLabel')}>
                <Box className="zgg-hero-role">
                  <ThemeIcon color="gray" variant="light" size={32}>
                    <CommitteeIcon size={17} />
                  </ThemeIcon>
                  <Stack gap={2} style={{ minWidth: 0 }}>
                    <Text fw={600} size="sm">
                      {t('hero.role1Title')}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {t('hero.role1Line')}
                    </Text>
                  </Stack>
                </Box>

                <span className="zgg-hero-arrow" aria-hidden="true">
                  <ArrowRightIcon size={18} />
                </span>

                <Box className="zgg-hero-role">
                  <ThemeIcon color="gray" variant="light" size={32}>
                    <TreasurerIcon size={17} />
                  </ThemeIcon>
                  <Stack gap={2} style={{ minWidth: 0 }}>
                    <Text fw={600} size="sm">
                      {t('hero.role2Title')}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {t('hero.role2Line')}
                    </Text>
                  </Stack>
                </Box>

                <span className="zgg-hero-arrow" aria-hidden="true">
                  <ArrowRightIcon size={18} />
                </span>

                <Box className="zgg-hero-role">
                  <ThemeIcon color="gray" variant="light" size={32}>
                    <AuditorIcon size={17} />
                  </ThemeIcon>
                  <Stack gap={2} style={{ minWidth: 0 }}>
                    <Text fw={600} size="sm">
                      {t('hero.role3Title')}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {t('hero.role3Line')}
                    </Text>
                  </Stack>
                </Box>
              </Box>

              <Group gap="sm">
                <Button
                  type="button"
                  variant="light"
                  color="zcash"
                  leftSection={<PlayIcon size={14} />}
                  data-testid="start-guided-demo-btn"
                  onClick={handleStartGuidedDemo}
                >
                  {t('hero.startDemo')}
                </Button>
              </Group>
            </Stack>
          )}
        </Card>

        {/* UX-1: PROGRESS STEPPER + NEXT-STEP GUIDANCE */}
        <Card
          component="section"
          ref={guidedStartRef}
          padding="md"
          className={flowStepper.blockedReason ? 'zgg-stepper-blocked' : undefined}
          aria-label={t('stepper.ariaLabel')}
          data-testid="progress-stepper"
        >
          <Stack gap="sm">
            <ol className="zgg-stepper-list">
              {flowStepper.steps.map((step, idx) => {
                const targetRole = getRoleForStep(step.id, state?.status);
                const stepRoleTag =
                  targetRole === 'committee'
                    ? t('roles.stepTag.committee')
                    : targetRole === 'treasurer'
                      ? t('roles.stepTag.treasurer')
                      : t('roles.stepTag.auditor');
                const isOtherRoleStep = Boolean(
                  isStrictRoleView && entryRole && !roleOwnsStep(entryRole, step.id)
                );
                const locked = step.state === 'upcoming' || isOtherRoleStep;
                const lockHint = isOtherRoleStep
                  ? t('stepper.lockedOtherRole', { role: stepRoleTag })
                  : step.state === 'upcoming'
                    ? lockedStepHint(step.id, t)
                    : undefined;
                return (
                  <li
                    key={step.id}
                    className={[
                      'zgg-step-item',
                      !isOtherRoleStep && activeRole === targetRole ? 'step-in-active-role' : '',
                      locked ? 'step-locked' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    data-testid={`step-${step.id}`}
                    data-step-state={step.state}
                    data-role-locked={isOtherRoleStep ? 'true' : undefined}
                    aria-current={
                      !isOtherRoleStep && step.state === 'current' ? 'step' : undefined
                    }
                  >
                    <UnstyledButton
                      type="button"
                      className="zgg-step-btn"
                      aria-disabled={locked || undefined}
                      tabIndex={locked ? -1 : undefined}
                      title={lockHint}
                      onClick={
                        locked || isStrictRoleView
                          ? undefined
                          : () => setActiveRole(targetRole)
                      }
                    >
                      <span className="zgg-step-indicator" aria-hidden="true">
                        {isOtherRoleStep ? (
                          <LockIcon size={11} />
                        ) : step.state === 'done' ? (
                          <CheckIcon size={12} strokeWidth={3} />
                        ) : step.state === 'blocked' ? (
                          <XCircleIcon size={13} />
                        ) : locked ? (
                          <LockIcon size={11} />
                        ) : (
                          idx + 1
                        )}
                      </span>
                      <Stack gap={2} style={{ minWidth: 0 }}>
                        <Text
                          size="10.5px"
                          fw={700}
                          tt="uppercase"
                          style={{ letterSpacing: '0.05em', opacity: 0.85 }}
                        >
                          {stepRoleTag}
                        </Text>
                        <Text size="xs" fw={700} lh={1.25} style={{ overflowWrap: 'anywhere' }}>
                          {step.label}
                        </Text>
                        {step.detail && (
                          <Text size="11.5px" lh={1.25} style={{ opacity: 0.9, overflowWrap: 'anywhere' }}>
                            {step.detail}
                          </Text>
                        )}
                      </Stack>
                    </UnstyledButton>
                  </li>
                );
              })}
            </ol>

            {flowStepper.blockedReason && (
              <Alert
                color="red"
                variant="light"
                role="alert"
                icon={<XCircleIcon size={16} />}
                data-testid="stepper-blocked-reason"
              >
                <Text size="sm">
                  <strong>{t('stepper.blockedPrefix')}</strong> {flowStepper.blockedReason}
                </Text>
              </Alert>
            )}

            {flowStepper.equivocationNote && (
              <Alert
                color="yellow"
                variant="light"
                role="status"
                icon={<AlertTriangleIcon size={16} />}
              >
                <Text size="sm" component="span" data-testid="equivocation-note">
                  {flowStepper.equivocationNote}
                </Text>
              </Alert>
            )}

            <Paper withBorder radius="sm" p="xs" px="sm" className="zgg-next-step-bar">
              <Group justify="space-between" align="center" wrap="wrap" gap="sm" className="zgg-next-step-group">
                <Text size="sm" fw={600} data-testid="next-step-guidance" style={{ flex: '1 1 200px', minWidth: 0 }}>
                  {stepperNextStepText}
                </Text>
                {!isStrictRoleView && activeRole !== recommendedRole && (
                  <Button
                    type="button"
                    variant="light"
                    color="zcash"
                    size="xs"
                    className="zgg-mobile-full"
                    rightSection={<ArrowRightIcon size={14} />}
                    data-testid="jump-to-next-role"
                    onClick={() => setActiveRole(recommendedRole)}
                  >
                    {t('roles.jumpToRole', { role: roleLabelByTab[recommendedRole] })}
                  </Button>
                )}
              </Group>
            </Paper>
          </Stack>
        </Card>

        {/* START A NEW GRANT WIZARD CARD (ONLY IN COORDINATOR OR DEMO/DEFAULT VIEWS) */}
        {creatingGrant && (!isStrictRoleView || entryRole === 'coordinator') && (
          <Card
            component="section"
            padding="lg"
            aria-labelledby="sec-new-grant"
            data-testid="new-grant-card"
          >
            <Stack gap="md">
              <Group justify="space-between" align="flex-start" wrap="wrap">
                <Stack gap={2}>
                  <Text size="xs" fw={700} tt="uppercase" c="dimmed">
                    {t('wizard.kicker')}
                  </Text>
                  <Title order={2} size="h3" id="sec-new-grant">
                    {t('wizard.title')}
                  </Title>
                </Stack>
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  onClick={() => {
                    setCreatingGrant(false);
                    setGrantFormErrors([]);
                    setGrantMemberPubkeyErrors({});
                  }}
                >
                  {t('common.cancel')}
                </Button>
              </Group>

              <Alert
                color="yellow"
                variant="light"
                icon={<AlertTriangleIcon size={16} />}
                title={t('wizard.calloutTitle')}
              >
                <Stack gap="xs">
                  <Text size="sm">
                    {t('wizard.calloutTextBefore')}
                    <code className="mono">rules-fixed</code>
                    {t('wizard.calloutTextMid')}
                    <code className="mono">{STORAGE_KEY}</code>
                    {t('wizard.calloutTextAfter')}
                    <code className="mono">bundle.json</code>
                    {t('wizard.calloutTextEnd')}
                  </Text>
                  <Group gap="xs">
                    <Button type="button" variant="default" size="xs" onClick={handleExportBundle}>
                      {t('wizard.exportFirstButton')}
                    </Button>
                    <SendToNextButton
                      t={t}
                      memberOptions={shareMemberOptions}
                      onPick={handlePickShareTarget}
                    />
                  </Group>
                </Stack>
              </Alert>

              <form onSubmit={handleCreateNewGrant} data-testid="new-grant-form">
                <Stack gap="md">
                  <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
                    <TextInput
                      label={t('wizard.grantIdLabel')}
                      placeholder={t('wizard.grantIdPlaceholder')}
                      classNames={{ input: 'mono' }}
                      value={grantIdInput}
                      onChange={(e) => setGrantIdInput(e.currentTarget.value)}
                      required
                    />
                    <TextInput
                      label={t('wizard.milestoneLabel')}
                      placeholder={t('wizard.milestonePlaceholder')}
                      classNames={{ input: 'mono' }}
                      value={grantMilestoneIdInput}
                      onChange={(e) => setGrantMilestoneIdInput(e.currentTarget.value)}
                      required
                    />
                    <TextInput
                      type="number"
                      label={t('wizard.thresholdLabel', { max: grantMembers.length })}
                      classNames={{ input: 'mono' }}
                      min={1}
                      max={grantMembers.length}
                      step={1}
                      value={grantThresholdInput}
                      onChange={(e) => setGrantThresholdInput(e.currentTarget.value)}
                      required
                    />
                  </SimpleGrid>

                  <Divider />

                  <Stack gap="xs">
                    <Group justify="space-between" align="center" wrap="wrap">
                      <Title order={3} size="h5">
                        {t('wizard.membersHeading', {
                          count: grantMembers.length,
                          min: MIN_GRANT_MEMBERS,
                          max: MAX_GRANT_MEMBERS,
                        })}
                      </Title>
                      <Button
                        type="button"
                        variant="default"
                        size="xs"
                        disabled={grantMembers.length >= MAX_GRANT_MEMBERS}
                        onClick={handleAddGrantMemberRow}
                      >
                        {t('wizard.addMember')}
                      </Button>
                    </Group>
                    <Text size="xs" c="dimmed">
                      {t('wizard.membersHintInBrowser')}
                    </Text>
                    <Stack gap="xs">
                      {grantMembers.map((row, idx) => (
                        <Paper
                          key={idx}
                          withBorder
                          p="xs"
                          radius="sm"
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => handleCoordinatorPubkeyDrop(idx, e)}
                        >
                          <Stack gap="xs">
                            <Group align="flex-end" gap="xs" wrap="wrap">
                              <TextInput
                                size="xs"
                                style={{ flex: '1 1 120px' }}
                                label={t('wizard.memberId')}
                                placeholder={t('wizard.memberIdPlaceholder', { index: idx + 1 })}
                                classNames={{ input: 'mono' }}
                                data-testid={`grant-member-id-${idx}`}
                                value={row.id}
                                onChange={(e) =>
                                  handleUpdateGrantMember(idx, 'id', e.currentTarget.value)
                                }
                                required
                              />
                              <TextInput
                                size="xs"
                                style={{ flex: '1 1 160px' }}
                                label={t('wizard.displayName')}
                                placeholder={t('wizard.displayNamePlaceholder')}
                                data-testid={`grant-member-name-${idx}`}
                                value={row.name}
                                onChange={(e) =>
                                  handleUpdateGrantMember(idx, 'name', e.currentTarget.value)
                                }
                                required
                              />
                              <TextInput
                                size="xs"
                                style={{ flex: '2 1 260px' }}
                                label={t('wizard.pubkeyLabel')}
                                description={t('wizard.pubkeyHint')}
                                placeholder={t('wizard.pubkeyPlaceholder')}
                                classNames={{ input: 'mono' }}
                                data-testid={`grant-member-pubkey-${idx}`}
                                value={row.pubkey}
                                onPaste={(e) => handleCoordinatorPubkeyPaste(idx, e)}
                                onChange={(e) =>
                                  handleUpdateGrantMember(idx, 'pubkey', e.currentTarget.value)
                                }
                                error={Boolean(resolvedGrantMemberPubkeyErrors[idx])}
                                required
                              />
                              <Button
                                type="button"
                                color="red"
                                variant="light"
                                size="xs"
                                disabled={grantMembers.length <= MIN_GRANT_MEMBERS}
                                onClick={() => handleRemoveGrantMemberRow(idx)}
                              >
                                {t('common.remove')}
                              </Button>
                            </Group>
                            {resolvedGrantMemberPubkeyErrors[idx] && (
                              <Alert
                                color="red"
                                variant="light"
                                role="alert"
                                icon={<AlertTriangleIcon size={15} />}
                                title={t('wizard.pubkeySecretRefusedTitle')}
                                data-testid={`grant-member-pubkey-error-${idx}`}
                              >
                                <Text size="xs">{resolvedGrantMemberPubkeyErrors[idx]}</Text>
                              </Alert>
                            )}
                          </Stack>
                        </Paper>
                      ))}
                    </Stack>
                  </Stack>

                  <Divider />

                  <Stack gap="xs">
                    <Group justify="space-between" align="center" wrap="wrap">
                      <Title order={3} size="h5">
                        {t('wizard.recusalsHeading')}
                      </Title>
                      <Button
                        type="button"
                        variant="default"
                        size="xs"
                        onClick={handleAddGrantRecusalRow}
                      >
                        {t('wizard.addRecusal')}
                      </Button>
                    </Group>
                    {grantRecusals.length === 0 ? (
                      <Text size="xs" c="dimmed">
                        {t('wizard.noRecusals')}
                      </Text>
                    ) : (
                      <Stack gap="xs">
                        {grantRecusals.map((rec, idx) => {
                          const memberIds = grantMembers
                            .map((m) => m.id.trim())
                            .filter((id) => id.length > 0);
                          return (
                            <Paper key={idx} withBorder p="xs" radius="sm">
                              <Group align="flex-end" gap="xs" wrap="wrap">
                                <TextInput
                                  size="xs"
                                  style={{ flex: '1 1 140px' }}
                                  label={t('newDecision.milestoneLabel')}
                                  placeholder={grantMilestoneIdInput.trim() || 'm1'}
                                  classNames={{ input: 'mono' }}
                                  value={rec.milestoneId}
                                  onChange={(e) =>
                                    handleUpdateGrantRecusal(idx, 'milestoneId', e.currentTarget.value)
                                  }
                                  required
                                />
                                {memberIds.length > 0 ? (
                                  <NativeSelect
                                    size="xs"
                                    style={{ flex: '1 1 180px' }}
                                    label={t('wizard.recusedMemberLabel')}
                                    classNames={{ input: 'mono' }}
                                    value={rec.memberId}
                                    onChange={(e) =>
                                      handleUpdateGrantRecusal(idx, 'memberId', e.currentTarget.value)
                                    }
                                    data={[
                                      { value: '', label: t('wizard.selectMemberOption') },
                                      ...memberIds.map((id) => ({ value: id, label: id })),
                                    ]}
                                  />
                                ) : (
                                  <TextInput
                                    size="xs"
                                    style={{ flex: '1 1 180px' }}
                                    label={t('wizard.recusedMemberLabel')}
                                    placeholder={t('wizard.enterMemberIdsPlaceholder')}
                                    classNames={{ input: 'mono' }}
                                    value={rec.memberId}
                                    onChange={(e) =>
                                      handleUpdateGrantRecusal(idx, 'memberId', e.currentTarget.value)
                                    }
                                  />
                                )}
                                <Button
                                  type="button"
                                  color="red"
                                  variant="light"
                                  size="xs"
                                  onClick={() => handleRemoveGrantRecusalRow(idx)}
                                >
                                  {t('common.remove')}
                                </Button>
                              </Group>
                            </Paper>
                          );
                        })}
                      </Stack>
                    )}
                  </Stack>

                  {resolvedGrantFormErrors.length > 0 && (
                    <Alert
                      color="red"
                      variant="light"
                      role="alert"
                      data-testid="new-grant-errors"
                    >
                      <Stack gap={4}>
                        {resolvedGrantFormErrors.map((err, i) => (
                          <Text key={i} size="sm">
                            {err}
                          </Text>
                        ))}
                      </Stack>
                    </Alert>
                  )}

                  <Group gap="xs">
                    <Button type="submit" variant="filled" data-testid="create-grant-submit">
                      {t('wizard.submit')}
                    </Button>
                    <Button
                      type="button"
                      variant="default"
                      onClick={() => {
                        setCreatingGrant(false);
                        setGrantFormErrors([]);
                        setGrantMemberPubkeyErrors({});
                      }}
                    >
                      {t('common.cancel')}
                    </Button>
                  </Group>
                </Stack>
              </form>
            </Stack>
          </Card>
        )}

        {/* RED SEMANTIC ERROR BANNER */}
        {hasSemanticErrors && (
          <Alert
            color="red"
            variant="light"
            role="alert"
            icon={<XCircleIcon size={18} />}
            title={t('errors.semanticTitle')}
          >
            <Stack component="ul" gap={4} m={0} pl="md">
              {journalVerify.errors.map((err, i) => (
                <li key={i}>
                  <Text size="sm">{err}</Text>
                </li>
              ))}
            </Stack>
          </Alert>
        )}

        {/* TRANSIENT NOTICE */}
        {resolvedNotice && (
          <Alert
            color={toneToColor(resolvedNotice.tone)}
            variant="light"
            role="status"
            withCloseButton
            closeButtonLabel={t('common.dismiss')}
            onClose={() => setNotice(null)}
            data-testid="app-notice"
          >
            <Stack gap={3}>
              <Text size="sm">{resolvedNotice.text}</Text>
              {resolvedNotice.technical && (
                <Text size="xs" c="dimmed" className="mono break-all" data-testid="app-notice-technical">
                  {resolvedNotice.technical}
                </Text>
              )}
            </Stack>
          </Alert>
        )}

        {/* ROLE TABS + THREE MOUNTED ROLE PANELS */}
        <Tabs
          value={activeRole}
          onChange={(val) => {
            if (val === 'committee' || val === 'treasurer' || val === 'auditor') {
              setActiveRole(val);
            }
          }}
          keepMounted
          keepMountedMode="display-none"
          variant="unstyled"
        >
          <Tabs.List
            className="zgg-role-tabs-list"
            aria-label={t('roles.tablistAria')}
            data-testid="role-tabs"
            hidden={isStrictRoleView}
            aria-hidden={isStrictRoleView || undefined}
            style={isStrictRoleView ? { display: 'none' } : undefined}
          >
            {(
              [
                {
                  id: 'committee' as const,
                  title: t('roles.committee.title'),
                  subtitle: t('roles.committee.subtitle'),
                  icon: <CommitteeIcon size={18} />,
                },
                {
                  id: 'treasurer' as const,
                  title: t('roles.treasurer.title'),
                  subtitle: t('roles.treasurer.subtitle'),
                  icon: <TreasurerIcon size={18} />,
                },
                {
                  id: 'auditor' as const,
                  title: t('roles.auditor.title'),
                  subtitle: t('roles.auditor.subtitle'),
                  icon: <AuditorIcon size={18} />,
                },
              ] as const
            ).map((tab) => {
              const isNext = recommendedRole === tab.id;
              const locked = lockedRoles.has(tab.id);
              const lockTitle = locked
                ? tab.id === 'treasurer'
                  ? t('stepper.lockedAfterVotes')
                  : t('stepper.lockedAfterSent')
                : undefined;
              return (
                <Tabs.Tab
                  key={tab.id}
                  value={tab.id}
                  id={`tab-${tab.id}`}
                  data-testid={`role-tab-${tab.id}`}
                  className={`zgg-role-tab ${locked ? 'role-locked' : ''}`}
                  disabled={locked}
                  aria-disabled={locked || undefined}
                  title={lockTitle}
                >
                  <Group align="flex-start" gap="sm" wrap="nowrap" className="zgg-role-tab-inner">
                    <ThemeIcon
                      color={activeRole === tab.id ? 'zcash' : 'gray'}
                      variant="light"
                      size={36}
                      radius="md"
                      className="zgg-role-tab-icon"
                    >
                      {tab.icon}
                    </ThemeIcon>
                    <Stack gap={2} style={{ minWidth: 0 }}>
                      <Group gap={6} wrap="wrap" className="zgg-role-tab-title-row">
                        <Text fw={700} size="sm" className="zgg-role-tab-title">
                          {tab.title}
                        </Text>
                        {locked && (
                          <LockIcon size={13} className="zgg-role-tab-lock" />
                        )}
                        {isNext && (
                          <Badge
                            color="zcash"
                            variant="light"
                            size="xs"
                            className="zgg-role-tab-next"
                            data-testid={`role-next-${tab.id}`}
                          >
                            {t('roles.nextBadge')}
                          </Badge>
                        )}
                      </Group>
                      <Text size="xs" c="dimmed" className="zgg-role-tab-subtitle">
                        {tab.subtitle}
                      </Text>
                    </Stack>
                  </Group>
                </Tabs.Tab>
              );
            })}
          </Tabs.List>

          <Box component="main">
            {/* PANEL 1: COMMITTEE (FULL IN DEMO; STRICT COORDINATOR OR MEMBER VIEW WHEN SELECTED) */}
            <Tabs.Panel
              value="committee"
              id="panel-committee"
              data-testid="role-panel-committee"
              hidden={isStrictRoleView && activeRole !== 'committee'}
              aria-hidden={(isStrictRoleView && activeRole !== 'committee') || undefined}
              style={
                isStrictRoleView && activeRole !== 'committee' ? { display: 'none' } : undefined
              }
            >
              {entryRole === 'coordinator' ? (
                <>
                  <CoordinatorView
                    rules={latestRules}
                    milestoneId={milestoneId}
                    status={state?.status}
                    verdict={verdict}
                    verdictBadgeText={verdictDisplay.text}
                    verdictBadgeColor={toneToColor(verdictDisplay.tone)}
                    endorsedMemberIds={endorsements?.endorsedMemberIds ?? []}
                    countedApproverIds={countedApproversForActive}
                    recusedMemberIds={recusedMemberIds}
                    needsFirstDecision={needsFirstDecision}
                    creatingGrant={creatingGrant}
                    canStartNewGrant={startGrantGate.ok}
                    startGrantDisabledReason={
                      startGrantGate.ok ? undefined : startGrantGate.reason
                    }
                    activeEntry={activeEntry ?? null}
                    decisionEntries={decisionEntries}
                    tallyCountForActive={
                      activeEntry ? (tallyByHash.get(activeEntry.hash)?.counted ?? 0) : 0
                    }
                    firstDecisionFormNode={firstDecisionFormElement}
                    onStartNewGrant={() => {
                      setConfirmReset(false);
                      handleOpenNewGrantForm();
                    }}
                    onImportBundle={() => fileInputRef.current?.click()}
                    onExportBundle={handleExportBundle}
                    onSelectVersion={handleSelectVersion}
                    t={t}
                  />
                  <div
                    hidden
                    aria-hidden="true"
                    style={{ display: 'none' }}
                    data-testid="committee-member-hidden"
                  >
                    {committeeKeyPanelElement}
                  </div>
                </>
              ) : entryRole === 'member' ? (
                <MemberView
                  rules={latestRules}
                  milestoneId={milestoneId}
                  isRulesPending={isRulesPending}
                  endorsedMemberIds={endorsements?.endorsedMemberIds ?? []}
                  countedApproverIds={countedApproversForActive}
                  recusedMemberIds={recusedMemberIds}
                  loadedMemberId={loadedCommitteeKey?.memberId ?? null}
                  loadedKeyMatchesGrant={Boolean(loadedKeyMatch?.ok)}
                  memberAlreadyDone={Boolean(
                    loadedCommitteeKey &&
                      loadedKeyMatch?.ok &&
                      (isRulesPending
                        ? endorsements?.endorsedMemberIds.includes(loadedCommitteeKey.memberId)
                        : loadedKeyHasRecordedApproval)
                  )}
                  needsFirstDecision={needsFirstDecision}
                  activeEntry={activeEntry ?? null}
                  decisionEntries={decisionEntries}
                  committeeKeyPanelNode={committeeKeyPanelElement}
                  onOpenGrantFile={() => fileInputRef.current?.click()}
                  onExportBundle={handleExportBundle}
                  onSelectVersion={handleSelectVersion}
                  t={t}
                />
              ) : (
              <Card padding="lg">
                <Stack gap="lg">
                  <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
                    <Stack gap={4} style={{ flex: '1 1 260px', minWidth: 0 }}>
                      <Text
                        size="xs"
                        fw={700}
                        tt="uppercase"
                        c="dimmed" style={{ letterSpacing: '0.06em' }}
                      >
                        {t('committee.kicker')}
                      </Text>
                      <Title order={2} size="h3" id="sec-committee">
                        {t('committee.heading', {
                          count: latestRules.threshold,
                          total: latestRules.members.length,
                        })}
                      </Title>
                      <Text size="sm" c="dimmed">
                        {t('committee.helper')}
                      </Text>
                      <Text size="sm" fw={500} data-testid="committee-plain-summary">
                        {committeePlainSummary}
                      </Text>
                    </Stack>
                    <Badge
                      color={toneToColor(verdictDisplay.tone)}
                      variant="light"
                      size="lg"
                      leftSection={<StatusToneIcon tone={verdictDisplay.tone} />}
                      data-testid="verdict-text"
                    >
                      {verdictDisplay.text}
                    </Badge>
                  </Group>

                  <Divider />

                  {/* Prominent "My committee key" panel (create, load file, one-click sign/endorse) */}
                  {committeeKeyPanelElement}

                  {/* Rules endorsement UI while status is rules-pending (contract v2, K1) */}
                  {isRulesPending && endorsements && (
                    <Stack gap="sm" data-testid="rules-endorsement-panel">
                      <Alert
                        color="yellow"
                        variant="light"
                        icon={<AlertTriangleIcon size={16} />}
                        title={
                          <span data-testid="rules-endorsement-status">
                            {formatRulesPendingText(
                              endorsements.endorsedCount,
                              endorsements.threshold,
                              dict
                            )}
                          </span>
                        }
                      >
                        <Text size="sm">{t('committee.endorseExplain')}</Text>
                      </Alert>

                      <Stack gap="xs" className="zgg-list-rows">
                        {(() => {
                          let endorsePrimaryAssigned = false;
                          return endorsements.perMember.map(({ member, endorsed }) => {
                          const shortName = memberShortName(member.name);
                          const demoFixture = isDemoMode ? DEMO_KEYS[member.id] : undefined;
                          const keyCheck = isDemoMode
                            ? checkMemberDemoKeyMatch(member, demoFixture, dict)
                            : { ok: false as const, reason: t('demoKey.hiddenOutside') };
                          const endorseTitle = endorsed
                            ? t('committee.endorsedTitle', { name: shortName })
                            : !keyCheck.ok
                              ? keyCheck.reason
                              : !endorseGate.ok
                                ? endorseGate.reason
                                : undefined;
                          const isEndorsePrimary =
                            primaryAction === 'endorse-rules' &&
                            canEndorseRules &&
                            !endorsed &&
                            keyCheck.ok &&
                            !endorsePrimaryAssigned;
                          if (isEndorsePrimary) endorsePrimaryAssigned = true;
                          return (
                            <Paper
                              key={member.id}
                              withBorder
                              p="sm"
                              radius="md"
                              data-testid={`endorse-member-${member.id}`}
                            >
                              <Group justify="space-between" align="center" wrap="wrap" gap="sm" className="zgg-member-row">
                                <Group gap="xs" wrap="wrap">
                                  <Text fw={700} size="sm">
                                    {member.name}
                                  </Text>
                                  {endorsed ? (
                                    <Badge
                                      color="teal"
                                      variant="light"
                                      size="sm"
                                      data-testid={`endorse-state-${member.id}`}
                                    >
                                      {t('committee.endorsedPill')}
                                    </Badge>
                                  ) : (
                                    <Badge
                                      color="yellow"
                                      variant="light"
                                      size="sm"
                                      data-testid={`endorse-state-${member.id}`}
                                    >
                                      {t('committee.awaitingSignaturePill')}
                                    </Badge>
                                  )}
                                </Group>
                                {isDemoMode && (
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant={isEndorsePrimary ? 'filled' : 'default'}
                                    className="zgg-mobile-full"
                                    data-testid={`demo-endorse-${member.id}`}
                                    disabled={!canEndorseRules || endorsed || !keyCheck.ok}
                                    title={endorseTitle}
                                    onClick={() => handleEndorseRulesDemo(member.id)}
                                  >
                                    {endorsed
                                      ? t('committee.endorsedButton', { name: shortName })
                                      : t('action.endorseAs', { name: shortName })}
                                  </Button>
                                )}
                              </Group>
                            </Paper>
                          );
                          });
                        })()}
                      </Stack>

                      <Text size="xs" c="dimmed">
                        {t('committee.endorseHintBefore')}
                        {isDemoMode ? t('committee.endorseHintDemo') : ''}
                        <strong>{t('action.signWithMyKey')}</strong>
                        {t('committee.endorseHintMid')}
                        <code className="mono">RulesSignature</code>
                        {t('committee.endorseHintJsonFrom')}
                        <code className="mono">zgg sign-rules</code>
                        {t('committee.endorseHintInto')}
                        <strong>{t('action.addExternalSignature')}</strong>.
                      </Text>
                    </Stack>
                  )}

                  {/* Committee Members (+ DEMO signing buttons only in explicit demo mode) */}
                  <Stack gap="sm">
                    <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                      <Title order={3} size="h6" tt="uppercase" c="dimmed">
                        {t('committee.members')}
                      </Title>
                      <Group gap="xs" wrap="wrap">
                        {!isRulesPending && endorsements && endorsements.isEndorsed && (
                          <Badge
                            color="teal"
                            variant="light"
                            size="sm"
                            data-testid="rules-endorsed-badge"
                            title={t('committee.rulesEndorsedBadgeTitle', {
                              names: endorsements.endorsedMemberIds.join(', '),
                            })}
                          >
                            {formatRulesEndorsedLabel(
                              endorsements.endorsedCount,
                              latestRules.members.length,
                              endorsements.threshold,
                              dict
                            )}
                          </Badge>
                        )}
                        {isDemoMode ? (
                          <Badge color="zcash" variant="light" size="sm">
                            {t('committee.demoKeysTag')}
                          </Badge>
                        ) : (
                          <Badge color="blue" variant="light" size="sm">
                            {t('committee.realKeysTag')}
                          </Badge>
                        )}
                      </Group>
                    </Group>

                    {hasMixedDemoKey && (
                      <Alert
                        color="yellow"
                        variant="light"
                        role="alert"
                        title={t('committee.mixedDemoKeyTitle')}
                      >
                        <Text size="sm">{t('committee.mixedDemoKeyText')}</Text>
                      </Alert>
                    )}
                    {verdict?.status === 'unreachable' && (
                      <Alert
                        color="red"
                        variant="light"
                        role="alert"
                        data-testid="unreachable-banner"
                        icon={<XCircleIcon size={16} />}
                        title={t('committee.unreachableTitle')}
                      >
                        <Text size="sm">
                          {t('committee.unreachableText', {
                            count: verdict.eligibleMembers.length,
                            milestone: milestoneId,
                            threshold: verdict.threshold,
                          })}
                        </Text>
                      </Alert>
                    )}
                    {activeRulesMismatch && activeEntry && (
                      <Alert
                        color="yellow"
                        variant="light"
                        role="alert"
                        data-testid="rules-mismatch-warning"
                        icon={<AlertTriangleIcon size={16} />}
                        title={t('committee.mismatchTitle')}
                      >
                        <Stack gap="xs">
                          <Text size="sm">
                            {canEditCopy ? (
                              <>
                                {t('committee.mismatchTextBefore')}
                                <strong>{t('action.editCopy')}</strong>
                                {t('committee.mismatchTextAfter')}
                              </>
                            ) : (
                              // R7-6: never recommend the disabled Edit a copy in terminal states.
                              t('committee.mismatchTerminalText')
                            )}
                          </Text>
                          {canEditCopy && !editingCopy && verdict?.status !== 'unreachable' && (
                            <Group gap="xs">
                              <Button
                                type="button"
                                size="xs"
                                variant={primaryAction === 'edit-copy' ? 'filled' : 'default'}
                                onClick={handleStartEditCopy}
                              >
                                {t('committee.editCopyBindButton')}
                              </Button>
                            </Group>
                          )}
                        </Stack>
                      </Alert>
                    )}

                    <Stack gap="xs" className="zgg-list-rows">
                      {(() => {
                        let signPrimaryAssigned = false;
                        return latestRules.members.map((member) => {
                        const isRecused = recusedSet.has(member.id);
                        const shortName = memberShortName(member.name);
                        const demoFixture = isDemoMode ? DEMO_KEYS[member.id] : undefined;
                        const keyCheck = isDemoMode
                          ? checkMemberDemoKeyMatch(member, demoFixture, dict)
                          : { ok: false as const, reason: t('demoKey.hiddenOutside') };
                        const isKeyMismatch = Boolean(isDemoMode && demoFixture && !keyCheck.ok);
                        const hasEquivocated = Boolean(verdict?.equivocators.includes(member.id));
                        // R6-14 & R6-1: Disable DEMO sign button once member has a counted vote for this decision.
                        // M5: a recorded recused vote also disables the button — no duplicate approvals.
                        const hasCountedVote = countedMembersForActive.has(member.id);
                        const hasRecusedVote = recusedVotesForActive.has(member.id);
                        const isSignDisabled =
                          !canApprove || !keyCheck.ok || hasCountedVote || hasRecusedVote;
                        const signTitle = hasCountedVote
                          ? t('notice.alreadyVotedTitle', { name: shortName })
                          : hasRecusedVote
                            ? t('notice.alreadySignedDecisionMember', { name: shortName })
                            : !keyCheck.ok
                              ? keyCheck.reason
                              : signDisabledReason ?? undefined;
                        const isSignPrimary =
                          primaryAction === 'sign-vote' &&
                          !isSignDisabled &&
                          !isRecused &&
                          !signPrimaryAssigned;
                        if (isSignPrimary) signPrimaryAssigned = true;
                        return (
                          <Paper
                            key={member.id}
                            withBorder
                            p="sm"
                            radius="md"
                            className={
                              hasCountedVote
                                ? 'zgg-member-approved'
                                : isRecused
                                  ? 'zgg-member-recused'
                                  : undefined
                            }
                          >
                            <Group justify="space-between" align="center" wrap="wrap" gap="sm" className="zgg-member-row">
                              <Stack gap={3}>
                                <Group gap="xs" wrap="wrap">
                                  <Text fw={700} size="sm">
                                    {member.name}
                                  </Text>
                                  {hasCountedVote && (
                                    <Badge color="teal" variant="light" size="sm">
                                      {t('committee.approvedPill')}
                                    </Badge>
                                  )}
                                  {isRecused && (
                                    <Badge color="orange" variant="light" size="sm">
                                      {t('committee.recusedPill', { milestone: milestoneId })}
                                    </Badge>
                                  )}
                                  {isKeyMismatch && (
                                    <Badge
                                      color="yellow"
                                      variant="light"
                                      size="sm"
                                      data-testid={`key-mismatch-${member.id}`}
                                      title={keyCheck.ok ? undefined : keyCheck.reason}
                                    >
                                      {t('committee.demoKeyMismatchPill')}
                                    </Badge>
                                  )}
                                  {hasEquivocated && (
                                    <Badge color="red" variant="light" size="sm">
                                      {t('committee.equivocationPill')}
                                    </Badge>
                                  )}
                                </Group>
                                {isKeyMismatch && !keyCheck.ok && (
                                  <Text size="xs" c="dimmed">
                                    {keyCheck.reason}
                                  </Text>
                                )}
                              </Stack>
                              {isDemoMode && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant={isSignPrimary ? 'filled' : 'default'}
                                  className="zgg-mobile-full"
                                  data-testid={`demo-sign-${member.id}`}
                                  disabled={isSignDisabled}
                                  title={signTitle}
                                  onClick={() => handleSign(member.id)}
                                >
                                  {t('action.signAs', { name: shortName })}
                                </Button>
                              )}
                            </Group>
                          </Paper>
                        );
                        });
                      })()}
                    </Stack>

                    {signDisabledReason && (
                      <Text size="xs" c="dimmed" data-testid="sign-disabled-reason">
                        {signDisabledReason}
                      </Text>
                    )}
                  </Stack>

                  <Divider />

                  {/* Decision version selector + New decision (when empty) + details + Edit a copy */}
                  <Stack gap="sm">
                    <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                      <Title order={3} size="h6" tt="uppercase" c="dimmed">
                        {needsFirstDecision
                          ? t('committee.newDecisionHeading')
                          : t('committee.decisionUnderReview')}
                      </Title>
                      <Group gap="xs" wrap="wrap">
                        {isViewingModified && originalEntry && (
                          <Button
                            type="button"
                            variant="default"
                            size="xs"
                            onClick={() => handleSelectVersion(originalEntry.hash)}
                          >
                            {t('committee.backToOriginal')}
                          </Button>
                        )}
                        {!needsFirstDecision && !editingCopy && (
                          <Button
                            type="button"
                            size="xs"
                            variant={primaryAction === 'edit-copy' ? 'filled' : 'default'}
                            disabled={!canEditCopy}
                            title={editCopyDisabledReason ?? t('committee.editCopyTitle')}
                            onClick={handleStartEditCopy}
                          >
                            {t('action.editCopy')}
                          </Button>
                        )}
                      </Group>
                    </Group>

                    {!needsFirstDecision && !editingCopy && editCopyDisabledReason && (
                      <Text size="xs" c="dimmed" data-testid="edit-copy-disabled-reason">
                        {editCopyDisabledReason}
                      </Text>
                    )}
                    {!needsFirstDecision && (
                      <Text size="xs" c="dimmed">
                        {t('committee.decisionHelper')}
                      </Text>
                    )}

                    {firstDecisionFormElement}

                    {/* Version pills & per-version tallies */}
                    {decisionEntries.length > 0 && (
                      <Group gap="xs" wrap="wrap" role="tablist" aria-label={t('tabs.ariaLabel')}>
                        {decisionEntries.map((entry) => {
                          const tally = tallyByHash.get(entry.hash);
                          const count = tally?.counted ?? 0;
                          const isSelected = activeEntry?.hash === entry.hash;
                          const isApproved = verdict?.approvedHash === entry.hash;
                          const isStaleRules = Boolean(
                            currentRulesHash && entry.decision.rulesHash !== currentRulesHash
                          );
                          // M6: label each version explicitly with its own tally,
                          // e.g. "Original — 2 of 2" vs "Copy #1 — 0 of 2".
                          const label =
                            entry.index === 0
                              ? t('committee.versionOriginalLabel', {
                                  count,
                                  threshold: latestRules.threshold,
                                })
                              : t('committee.versionCopyLabel', {
                                  index: entry.index,
                                  count,
                                  threshold: latestRules.threshold,
                                });
                          return (
                            <Button
                              key={entry.hash}
                              type="button"
                              role="tab"
                              aria-selected={isSelected}
                              size="xs"
                              variant={isSelected ? 'light' : 'default'}
                              color={isSelected ? 'zcash' : undefined}
                              onClick={() => handleSelectVersion(entry.hash)}
                            >
                              <Group gap={6} wrap="nowrap">
                                <span>{label}</span>
                                {isApproved && (
                                  <Badge size="xs" color="teal" variant="light">
                                    {t('committee.approvedPill')}
                                  </Badge>
                                )}
                                {isStaleRules && (
                                  <Badge size="xs" color="yellow" variant="light">
                                    {t('committee.oldRulesPill')}
                                  </Badge>
                                )}
                              </Group>
                            </Button>
                          );
                        })}
                      </Group>
                    )}

                    {/* Edit a copy inline form (strictly gated on canEditCopy) */}
                    {editingCopy && canEditCopy && (
                      <Paper withBorder p="md" radius="md">
                        <form onSubmit={handleSaveCopy}>
                          <Stack gap="sm">
                            <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                              <Group gap="xs" wrap="wrap">
                                <Text fw={700} size="sm">
                                  {t('editCopy.title')}
                                </Text>
                                {editCopySource && (
                                  <Badge
                                    color="blue"
                                    variant="light"
                                    size="sm"
                                    data-testid="edit-copy-source"
                                  >
                                    {t('editCopy.sourceLabel', { label: editCopySource.label })} ·{' '}
                                    {shortHash(editCopySource.hash)}
                                  </Badge>
                                )}
                              </Group>
                              {isDemoMode && (
                                <Button
                                  type="button"
                                  variant="default"
                                  size="compact-xs"
                                  onClick={() => setDraftRecipient(DEMO_TAMPERED_DECISION.recipient)}
                                >
                                  {t('editCopy.fillAltButton')}
                                </Button>
                              )}
                            </Group>

                            {editCopySource &&
                              currentRulesHash &&
                              editCopySource.decision.rulesHash !== currentRulesHash && (
                                <Text size="xs" c="dimmed">
                                  {t('editCopy.bindNote')}
                                </Text>
                              )}

                            <TextInput
                              label={t('editCopy.recipientLabel')}
                              classNames={{ input: 'mono' }}
                              value={draftRecipient}
                              onChange={(e) => setDraftRecipient(e.currentTarget.value)}
                              required
                            />

                            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                              <TextInput
                                label={t('editCopy.amountLabel')}
                                placeholder={t('newDecision.amountPlaceholder')}
                                classNames={{ input: 'mono' }}
                                value={draftAmountTaz}
                                onChange={(e) => setDraftAmountTaz(e.currentTarget.value)}
                                error={
                                  draftAmountTazPreview && !draftAmountTazPreview.ok
                                    ? formatTazError(draftAmountTazPreview.error, dict).message
                                    : undefined
                                }
                                required
                              />
                              <TextInput
                                label={t('newDecision.memoLabel', {
                                  bytes: draftMemoBytes,
                                  max: MAX_MEMO_BYTES,
                                })}
                                value={draftMemo}
                                onChange={(e) => setDraftMemo(e.currentTarget.value)}
                                error={
                                  draftMemoBytes > MAX_MEMO_BYTES
                                    ? `${draftMemoBytes} / ${MAX_MEMO_BYTES}`
                                    : undefined
                                }
                              />
                            </SimpleGrid>

                            {draftMemoPii.hasWarning && draftMemoPii.message && (
                              <Alert
                                color="yellow"
                                variant="light"
                                role="status"
                                data-testid="memo-pii-warning"
                                title={t('newDecision.piiTitle')}
                              >
                                <Text size="sm">{draftMemoPii.message}</Text>
                              </Alert>
                            )}

                            {resolvedEditErrors.length > 0 && (
                              <Alert
                                color="red"
                                variant="light"
                                role="alert"
                                data-testid="edit-copy-errors"
                              >
                                <Stack gap="xs">
                                  {resolvedEditErrors.map((err, i) => (
                                    <Box key={i}>
                                      <Text size="sm">{err.message}</Text>
                                      <Text size="xs" c="dimmed" className="mono break-all">
                                        {err.technical}
                                      </Text>
                                    </Box>
                                  ))}
                                </Stack>
                              </Alert>
                            )}

                            <Group gap="xs">
                              <Button type="submit" variant="filled" size="xs">
                                {t('editCopy.submit')}
                              </Button>
                              <Button
                                type="button"
                                variant="default"
                                size="xs"
                                onClick={() => {
                                  setEditingCopy(false);
                                  setEditErrors([]);
                                }}
                              >
                                {t('common.cancel')}
                              </Button>
                            </Group>
                          </Stack>
                        </form>
                      </Paper>
                    )}

                    {/* Selected decision fields (plain language visible; hashes & raw JSON collapsed) */}
                    {activeEntry && (
                      <Stack gap="sm">
                        <Paper withBorder p="sm" radius="md">
                          <dl className="zgg-kv-grid">
                            <div className="zgg-kv-row">
                              <dt>{t('decision.amount')}</dt>
                              <dd>
                                <strong>{formatTaz(activeEntry.decision.amountZat)}</strong>{' '}
                                <Text component="span" size="xs" c="dimmed">
                                  ({t('decision.testnetNote')})
                                </Text>
                              </dd>
                            </div>
                            <div className="zgg-kv-row">
                              <dt>{t('decision.recipient')}</dt>
                              <dd className="mono break-all">{activeEntry.decision.recipient}</dd>
                            </div>
                            <div className="zgg-kv-row">
                              <dt>{t('decision.memo')}</dt>
                              <dd>{activeEntry.decision.memo}</dd>
                            </div>
                            <div className="zgg-kv-row">
                              <dt>{t('decision.votes')}</dt>
                              <dd>
                                <strong>
                                  {t('decision.votesCount', {
                                    count: tallyByHash.get(activeEntry.hash)?.counted ?? 0,
                                    threshold: latestRules.threshold,
                                  })}{' '}
                                </strong>
                              </dd>
                            </div>
                          </dl>
                        </Paper>

                        <TechnicalDetailsAccordion
                          label={t('common.technicalDetails')}
                          testId="decision-technical-details"
                        >
                          <dl className="zgg-kv-grid">
                            <div className="zgg-kv-row">
                              <dt>amountZat</dt>
                              <dd className="mono">{activeEntry.decision.amountZat} zat</dd>
                            </div>
                            <div className="zgg-kv-row">
                              <dt>decisionHash</dt>
                              <dd>
                                <Group gap="xs" wrap="wrap">
                                  <span className="mono break-all">{activeEntry.hash}</span>
                                  <CopyActionButton
                                    value={activeEntry.hash}
                                    label={t('common.copy')}
                                    copiedLabel={t('common.copied')}
                                    compact
                                  />
                                </Group>
                              </dd>
                            </div>
                            <div className="zgg-kv-row">
                              <dt>{t('decision.boundRulesHash')}</dt>
                              <dd>
                                <Group gap="xs" wrap="wrap">
                                  <span className="mono break-all">
                                    {activeEntry.decision.rulesHash || '—'}
                                  </span>
                                  {activeEntry.decision.rulesHash && (
                                    <CopyActionButton
                                      value={activeEntry.decision.rulesHash}
                                      label={t('common.copy')}
                                      copiedLabel={t('common.copied')}
                                      compact
                                    />
                                  )}
                                </Group>
                              </dd>
                            </div>
                            <div className="zgg-kv-row">
                              <dt>{t('decision.currentRulesHash')}</dt>
                              <dd>
                                <Group gap="xs" wrap="wrap">
                                  <span className="mono break-all">{currentRulesHash || '—'}</span>
                                  {currentRulesHash && (
                                    <CopyActionButton
                                      value={currentRulesHash}
                                      label={t('common.copy')}
                                      copiedLabel={t('common.copied')}
                                      compact
                                    />
                                  )}
                                </Group>
                              </dd>
                            </div>
                            {activeRulesMismatch && (
                              <Text size="xs" c="dimmed" data-testid="bound-rules-mismatch-note">
                                {t('decision.rulesHashMismatchNote')}
                              </Text>
                            )}
                            <div className="zgg-kv-row">
                              <dt>{t('decision.memberKeys')}</dt>
                              <dd className="mono break-all">
                                {latestRules.members.map((m) => (
                                  <div key={m.id}>
                                    {m.id}: {m.pubkey}
                                  </div>
                                ))}
                              </dd>
                            </div>
                          </dl>
                          <pre className="json-preview mono">
                            {JSON.stringify(activeEntry.decision, null, 2)}
                          </pre>
                        </TechnicalDetailsAccordion>
                      </Stack>
                    )}

                    {/* Diff vs original when viewing modified copy */}
                    {isViewingModified && activeEntry && (
                      <Paper withBorder p="sm" radius="md">
                        <Stack gap="xs">
                          <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                            <Text fw={700} size="sm">
                              {t('committee.diffTitle', {
                                count: tallyByHash.get(activeEntry.hash)?.counted ?? 0,
                                threshold: latestRules.threshold,
                              })}
                            </Text>
                            <Text size="xs" c="dimmed">
                              {t('committee.diffNote')}
                            </Text>
                          </Group>
                          <Table.ScrollContainer minWidth={480} className="zgg-table-scroll">
                            <Table highlightOnHover withTableBorder className="zgg-responsive-table">
                              <Table.Thead>
                                <Table.Tr>
                                  <Table.Th>{t('committee.diffField')}</Table.Th>
                                  <Table.Th>{t('committee.diffBefore')}</Table.Th>
                                  <Table.Th>{t('committee.diffAfter')}</Table.Th>
                                </Table.Tr>
                              </Table.Thead>
                              <Table.Tbody>
                                {activeDiffs.map((diff) => {
                                  const beforeVal =
                                    diff.field === 'amountZat'
                                      ? formatTaz(diff.before)
                                      : diff.before;
                                  const afterVal =
                                    diff.field === 'amountZat'
                                      ? formatTaz(diff.after)
                                      : diff.after;
                                  return (
                                    <Table.Tr key={diff.field}>
                                      <Table.Td data-label={t('committee.diffField')}>
                                        <code className="mono">{diff.field}</code>
                                      </Table.Td>
                                      <Table.Td className="mono break-all" data-label={t('committee.diffBefore')}>
                                        {beforeVal}
                                      </Table.Td>
                                      <Table.Td className="mono break-all" data-label={t('committee.diffAfter')}>
                                        {afterVal}
                                      </Table.Td>
                                    </Table.Tr>
                                  );
                                })}
                              </Table.Tbody>
                            </Table>
                          </Table.ScrollContainer>
                        </Stack>
                      </Paper>
                    )}
                  </Stack>

                  <Divider />

                  {/* Votes table */}
                  <Stack gap="xs">
                    <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                      <Title order={3} size="h6" tt="uppercase" c="dimmed">
                        {t('committee.votesHeading')}
                      </Title>
                      <Text size="xs" c="dimmed">
                        {t('committee.eligibleCount', {
                          milestone: milestoneId,
                          count: verdict?.eligibleMembers.length ?? 0,
                          total: latestRules.members.length,
                        })}
                      </Text>
                    </Group>

                    {approvalPeriodCounts.earlierPeriodApprovals > 0 && (
                      <Text size="xs" c="dimmed" data-testid="earlier-period-votes">
                        {t('committee.earlierVotesBefore')}
                        <strong>
                          {t('committee.earlierVotesStrong', {
                            count: approvalPeriodCounts.earlierPeriodApprovals,
                            word: t('common.voteWord', {
                              count: approvalPeriodCounts.earlierPeriodApprovals,
                            }),
                          })}
                        </strong>{' '}
                        {t('committee.earlierVotesAfter')}
                      </Text>
                    )}

                    <Table.ScrollContainer minWidth={480} className="zgg-table-scroll">
                      <Table highlightOnHover withTableBorder className="zgg-responsive-table">
                        <Table.Thead>
                          <Table.Tr>
                            <Table.Th>{t('committee.tableNo')}</Table.Th>
                            <Table.Th>{t('committee.tableMember')}</Table.Th>
                            <Table.Th>{t('committee.tableDecision')}</Table.Th>
                            <Table.Th>{t('committee.tableStatus')}</Table.Th>
                          </Table.Tr>
                        </Table.Thead>
                        <Table.Tbody>
                          {classifiedApprovals.activeVotes.length === 0 ? (
                            <Table.Tr className="zgg-empty-row">
                              <Table.Td colSpan={4} className="zgg-empty-cell">
                                <Text size="sm" c="dimmed" ta="center" py="xs">
                                  {classifiedApprovals.excludedRecords.length > 0
                                    ? t('committee.votesEmptyExcluded')
                                    : approvalPeriodCounts.earlierPeriodApprovals > 0
                                      ? t('committee.votesEmptyEarlier', {
                                          count: approvalPeriodCounts.earlierPeriodApprovals,
                                        })
                                      : isDemoMode
                                        ? t('committee.votesEmptyDemo')
                                        : t('committee.votesEmpty', {
                                            actionA: t('action.signWithMyKey'),
                                            actionB: t('action.addExternalSignature'),
                                          })}
                                </Text>
                              </Table.Td>
                            </Table.Tr>
                          ) : (
                            classifiedApprovals.activeVotes.map((vote) => {
                              const decIdx = decisionEntries.findIndex(
                                (d) => d.hash === vote.decisionHash
                              );
                              const decLabel =
                                decIdx === 0
                                  ? t('committee.originalLabel')
                                  : decIdx > 0
                                    ? t('committee.copyLabel', { index: decIdx })
                                    : t('committee.unknownLabel');
                              return (
                                <Table.Tr key={vote.index}>
                                  <Table.Td className="mono" data-label={t('committee.tableNo')}>
                                    {vote.index + 1}
                                  </Table.Td>
                                  <Table.Td data-label={t('committee.tableMember')}>
                                    {memberNameById.get(vote.memberId) ?? vote.memberId}
                                  </Table.Td>
                                  <Table.Td data-label={t('committee.tableDecision')}>
                                    {decLabel}
                                  </Table.Td>
                                  <Table.Td data-label={t('committee.tableStatus')}>
                                    <Group gap="xs" wrap="wrap">
                                      <Badge
                                        color={voteStatusColor(vote.status)}
                                        variant="light"
                                        size="sm"
                                      >
                                        {voteStatusLabel(vote.status, t)}
                                      </Badge>
                                      {vote.equivocation && (
                                        <Badge color="red" variant="light" size="sm">
                                          {t('committee.equivocationPill')}
                                        </Badge>
                                      )}
                                    </Group>
                                  </Table.Td>
                                </Table.Tr>
                              );
                            })
                          )}
                        </Table.Tbody>
                      </Table>
                    </Table.ScrollContainer>

                    {/* R6-1: Show premature, rejected, and other uncounted/excluded records separately with reason */}
                    {classifiedApprovals.excludedRecords.length > 0 && (
                      <Alert
                        color="yellow"
                        variant="light"
                        data-testid="excluded-votes-section"
                        title={t('committee.excludedTitle', {
                          count: classifiedApprovals.excludedRecords.length,
                        })}
                      >
                        <Stack gap="xs">
                          <Text size="sm">{t('committee.excludedExplain')}</Text>
                          <Stack component="ul" gap={4} m={0} pl="md">
                            {classifiedApprovals.excludedRecords.map((rec) => (
                              <li key={`${rec.seq}-${rec.memberId}`}>
                                <Text size="sm">
                                  <strong>{memberNameById.get(rec.memberId) ?? rec.memberId}</strong>{' '}
                                  {t('committee.excludedEntry', { seq: rec.seq })}
                                  <code className="mono">{rec.kind}</code>
                                  {t('committee.excludedEntryClose')}
                                  {rec.reason}
                                </Text>
                              </li>
                            ))}
                          </Stack>
                        </Stack>
                      </Alert>
                    )}
                  </Stack>

                  {/* Declare recusal (fixes new rules) — stays in Committee panel */}
                  <Accordion
                    variant="contained"
                    radius="md"
                    keepMounted
                    keepMountedMode="display-none"
                  >
                    <Accordion.Item value="recusal">
                      <Accordion.Control>
                        <Group justify="space-between" wrap="wrap" gap="xs" pr="xs">
                          <Text size="sm" fw={600}>
                            {t('advanced.declareRecusal')}
                          </Text>
                          <Text size="xs" c="dimmed">
                            {t('advanced.recusalMilestone', { milestone: milestoneId })}
                          </Text>
                        </Group>
                      </Accordion.Control>
                      <Accordion.Panel>
                        <form onSubmit={handleDeclareRecusal} data-testid="declare-recusal-form">
                          <Stack gap="sm">
                            <Text size="xs" c="dimmed">
                              {t('advanced.recusalHintBefore')}
                              <strong>{t('action.editCopy')}</strong>
                              {t('advanced.recusalHintAfter')}
                            </Text>

                            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                              <NativeSelect
                                label={t('advanced.memberSelect')}
                                data-testid="recusal-member-select"
                                value={effectiveRecusalMemberId}
                                disabled={!recusalGate.ok}
                                onChange={(e) => {
                                  setRecusalMemberId(e.currentTarget.value);
                                  if (recusalError) setRecusalError(null);
                                }}
                              >
                                {latestRules.members.map((m) => {
                                  const alreadyRecused = recusedSet.has(m.id);
                                  return (
                                    <option key={m.id} value={m.id} disabled={alreadyRecused}>
                                      {m.name} ({m.id})
                                      {alreadyRecused
                                        ? t('advanced.alreadyRecusedOption', {
                                            milestone: milestoneId,
                                          })
                                        : ''}
                                    </option>
                                  );
                                })}
                              </NativeSelect>

                              <TextInput
                                label={t('advanced.currentMilestone')}
                                classNames={{ input: 'mono' }}
                                value={milestoneId}
                                readOnly
                                disabled
                              />
                            </SimpleGrid>

                            {!recusalGate.ok && (
                              <Text size="xs" c="dimmed">
                                {recusalGate.reason}
                              </Text>
                            )}

                            {resolvedRecusalError && (
                              <Alert
                                color="red"
                                variant="light"
                                role="alert"
                                data-testid="recusal-error"
                              >
                                <Text size="sm">{resolvedRecusalError}</Text>
                              </Alert>
                            )}

                            <Group gap="xs">
                              <Button
                                type="submit"
                                variant="default"
                                size="xs"
                                data-testid="declare-recusal-submit"
                                disabled={!recusalGate.ok || !effectiveRecusalMemberId}
                                title={recusalGate.ok ? undefined : recusalGate.reason}
                              >
                                {t('advanced.declareRecusalButton')}
                              </Button>
                            </Group>
                          </Stack>
                        </form>
                      </Accordion.Panel>
                    </Accordion.Item>
                  </Accordion>
                </Stack>
              </Card>
              )}
            </Tabs.Panel>

            {/* PANEL 2: TREASURER */}
            <Tabs.Panel
              value="treasurer"
              id="panel-treasurer"
              data-testid="role-panel-treasurer"
              hidden={isStrictRoleView && activeRole !== 'treasurer'}
              aria-hidden={(isStrictRoleView && activeRole !== 'treasurer') || undefined}
              style={
                isStrictRoleView && activeRole !== 'treasurer' ? { display: 'none' } : undefined
              }
            >
              <Card padding="lg">
                <Stack gap="md">
                  <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
                    <Stack gap={4} style={{ flex: '1 1 260px', minWidth: 0 }}>
                      <Text
                        size="xs"
                        fw={700}
                        tt="uppercase"
                        c="dimmed" style={{ letterSpacing: '0.06em' }}
                      >
                        {t('treasurer.kicker')}
                      </Text>
                      <Title order={2} size="h3" id="sec-treasurer">
                        {t('treasurer.heading')}
                      </Title>
                      <Text size="sm" c="dimmed">
                        {t('treasurer.helper')}
                      </Text>
                    </Stack>
                    <Badge
                      color={toneToColor(badge.tone)}
                      variant="light"
                      size="md"
                      leftSection={<StatusToneIcon tone={badge.tone} />}
                    >
                      {badge.label}
                    </Badge>
                  </Group>

                  {entryRole === 'treasurer' && (
                    <TreasurerApprovalSummary
                      rules={latestRules}
                      milestoneId={milestoneId}
                      status={state?.status}
                      countedApproverIds={countedApproversForSummary}
                      recusedMemberIds={recusedMemberIds}
                      targetDecision={summaryTargetEntry?.decision ?? null}
                      onOpenGrantFile={() => fileInputRef.current?.click()}
                      onExportBundle={handleExportBundle}
                      t={t}
                    />
                  )}

                  <Divider />

                  {resolvedTreasurerError && (
                    <Alert color="red" variant="light" role="alert">
                      <Text size="sm">{resolvedTreasurerError}</Text>
                    </Alert>
                  )}

                  {/* R6-8: BLOCKED OPEN REQUEST WITHOUT CLAIM (NO PAYMENT LINK ENABLED) */}
                  {hasBlockedOpenRequest && state?.openRequest && (
                    <Alert
                      color="red"
                      variant="light"
                      role="alert"
                      data-testid="blocked-open-request-banner"
                      icon={<XCircleIcon size={16} />}
                      title={t('treasurer.blockedOpenTitle')}
                    >
                      <Stack gap="xs">
                        <Text size="sm">{t('treasurer.blockedOpenText')}</Text>
                        <Group gap="xs">
                          <Button
                            type="button"
                            variant="default"
                            size="xs"
                            onClick={handleExportBundle}
                          >
                            {t('action.exportBundle')}
                          </Button>
                          <SendToNextButton
                            t={t}
                            memberOptions={shareMemberOptions}
                            onPick={handlePickShareTarget}
                          />
                        </Group>
                        <Text size="xs" c="dimmed">
                          {t('treasurer.blockedOpenFooterBefore')}
                          <strong>{t('action.resetDemo')}</strong>
                          {t('treasurer.blockedOpenFooterAfter')}
                        </Text>
                      </Stack>
                    </Alert>
                  )}

                  {/* CLOSED STATE */}
                  {state?.status === 'closed' && (
                    <Stack gap="md">
                      <Alert
                        color="gray"
                        variant="light"
                        data-testid="closed-banner"
                        icon={<LockIcon size={16} />}
                        title={t('treasurer.closedTitle')}
                      >
                        <Text size="sm">{t('treasurer.closedText')}</Text>
                      </Alert>
                      {state.claim && (
                        <Paper withBorder p="sm" radius="md">
                          <Stack gap="xs">
                            <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                              {t('treasurer.recordedPayment')}
                            </Text>
                            <Group gap="xs" wrap="wrap">
                              <Text size="sm" fw={500}>
                                {state.claim.demo
                                  ? t('treasurer.demoTxidRecorded')
                                  : t('treasurer.txidRecorded')}
                              </Text>
                              {state.claim.demo && (
                                <Badge color="yellow" variant="light" size="sm">
                                  {t('treasurer.demoTxidPill')}
                                </Badge>
                              )}
                            </Group>
                            <TechnicalDetailsAccordion label={t('common.technicalDetails')}>
                              <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                                txid
                              </Text>
                              <code className="mono break-all">{state.claim.txid}</code>
                            </TechnicalDetailsAccordion>
                          </Stack>
                        </Paper>
                      )}
                      {activePaymentMemo && <MemoDisplay memo={activePaymentMemo} t={t} />}
                    </Stack>
                  )}

                  {/* SENT-CLAIMED STATE */}
                  {state?.status === 'sent-claimed' && (
                    <Stack gap="md">
                      <Alert
                        color="blue"
                        variant="light"
                        icon={<InfoCircleIcon size={16} />}
                        title={t('treasurer.sentTitle')}
                      >
                        <Text size="sm">{t('treasurer.sentText')}</Text>
                      </Alert>

                      {state.claim && (
                        <Paper withBorder p="sm" radius="md">
                          <Stack gap="xs">
                            <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                              {t('treasurer.claimedPayment')}
                            </Text>
                            <Group gap="xs" wrap="wrap">
                              <Text size="sm" fw={500}>
                                {state.claim.demo
                                  ? t('treasurer.demoTxidRecorded')
                                  : t('treasurer.txidRecorded')}
                              </Text>
                              {state.claim.demo && (
                                <Badge color="yellow" variant="light" size="sm">
                                  {t('treasurer.demoTxidPill')}
                                </Badge>
                              )}
                            </Group>
                            <TechnicalDetailsAccordion label={t('common.technicalDetails')}>
                              <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                                txid
                              </Text>
                              <code className="mono break-all">{state.claim.txid}</code>
                            </TechnicalDetailsAccordion>
                          </Stack>
                        </Paper>
                      )}

                      {activePaymentMemo && <MemoDisplay memo={activePaymentMemo} t={t} />}

                      <Group gap="xs">
                        <Button
                          type="button"
                          variant={primaryAction === 'close-milestone' ? 'filled' : 'default'}
                          className="zgg-mobile-full"
                          disabled={!state.allowed.includes('close')}
                          title={
                            state.allowed.includes('close')
                              ? t('treasurer.closeTitleOk')
                              : t('treasurer.closeTitleDisabled')
                          }
                          onClick={handleCloseMilestone}
                        >
                          {t('treasurer.closeButton')}
                        </Button>
                      </Group>
                      {!state.allowed.includes('close') && (
                        <Text size="xs" c="dimmed">
                          {t('treasurer.closeHint')}
                        </Text>
                      )}
                    </Stack>
                  )}

                  {/* REQUEST-OPEN STATE */}
                  {state?.status === 'request-open' && state.openRequest && (
                    <Stack gap="md">
                      {!openedInThisSession && (
                        <Alert
                          color="yellow"
                          variant="light"
                          role="alert"
                          data-testid="reconciliation-banner"
                          icon={<AlertTriangleIcon size={16} />}
                          title={t('treasurer.reconcileTitle')}
                        >
                          <Text size="sm">{t('treasurer.reconcileText')}</Text>
                        </Alert>
                      )}

                      {/* R7-5: read-only identity of the outstanding payment during reconciliation */}
                      {!openedInThisSession && openRequestEntry && (
                        <Paper
                          withBorder
                          p="md"
                          radius="md"
                          data-testid="open-request-summary"
                        >
                          <Stack gap="sm">
                            <Text fw={700} size="sm">
                              {t('treasurer.openRequestSummaryTitle')}
                            </Text>
                            <dl className="zgg-kv-grid">
                              <div className="zgg-kv-row">
                                <dt>{t('treasurer.amountMeta')}</dt>
                                <dd>
                                  <strong>{formatTaz(openRequestEntry.decision.amountZat)}</strong>
                                </dd>
                              </div>
                              <div className="zgg-kv-row">
                                <dt>{t('treasurer.recipientMeta')}</dt>
                                <dd className="mono break-all">
                                  {openRequestEntry.decision.recipient}
                                </dd>
                              </div>
                              <div className="zgg-kv-row">
                                <dt>{t('treasurer.requestDecisionLabel')}</dt>
                                <dd className="mono">{shortHash(openRequestEntry.hash)}</dd>
                              </div>
                            </dl>
                            <TechnicalDetailsAccordion label={t('common.technicalDetails')}>
                              <Box>
                                <Text size="xs" tt="uppercase" fw={700} c="dimmed" component="span">
                                  amountZat{' '}
                                </Text>
                                <code className="mono">{openRequestEntry.decision.amountZat} zat</code>
                              </Box>
                              <Box>
                                <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                                  decisionHash
                                </Text>
                                <code className="mono break-all">{openRequestEntry.hash}</code>
                              </Box>
                            </TechnicalDetailsAccordion>
                            {activeEntry && activeEntry.hash !== openRequestEntry.hash && (
                              <Alert
                                color="yellow"
                                variant="light"
                                data-testid="open-request-mismatch-warn"
                                title={t('treasurer.openRequestMismatchTitle')}
                              >
                                <Text size="sm">
                                  {t('treasurer.openRequestMismatchText', {
                                    hash: shortHash(openRequestEntry.hash),
                                  })}
                                </Text>
                              </Alert>
                            )}
                          </Stack>
                        </Paper>
                      )}

                      {canShowOpenRequestVisual && (
                        <Stack gap="md">
                          <Group
                            align="flex-start"
                            gap="lg"
                            wrap="wrap"
                            className="zgg-payment-request-layout"
                          >
                            <Stack gap={6} align="center" className="zgg-qr-section">
                              <QrCode value={state.openRequest.uri} label={t('qr.label')} />
                              <Text size="xs" c="dimmed" ta="center" className="zgg-mobile-only">
                                {t('treasurer.qrScanOtherDevice')}
                              </Text>
                            </Stack>
                            <Stack
                              gap="sm"
                              className="zgg-payment-request-actions"
                              style={{ flex: '1 1 240px', minWidth: 0 }}
                            >
                              <Group gap="xs" wrap="wrap" className="zgg-payment-action-buttons">
                                <Button
                                  component="a"
                                  href={state.openRequest.uri}
                                  variant={primaryAction === 'open-wallet' ? 'filled' : 'default'}
                                  className="zgg-wallet-cta zgg-mobile-full"
                                  data-testid="zcash-link"
                                >
                                  {t('treasurer.openWalletButton')}
                                </Button>
                                <CopyActionButton
                                  value={state.openRequest.uri}
                                  label={t('treasurer.copyUriButton')}
                                  copiedLabel={t('common.copied')}
                                  className="zgg-mobile-full"
                                />
                              </Group>
                              {openReconcile && (
                                <Group gap="xs" wrap="wrap" align="center">
                                  <Badge
                                    color="teal"
                                    variant="light"
                                    size="md"
                                    data-testid="reconcile-status"
                                  >
                                    {t('treasurer.allChecksPassed')}
                                  </Badge>
                                  <Text size="xs" c="dimmed">
                                    {t('treasurer.reconcilePassedNote')}
                                  </Text>
                                </Group>
                              )}
                            </Stack>
                          </Group>

                          <TechnicalDetailsAccordion
                            label={t('common.technicalDetails')}
                            testId="request-technical-details"
                          >
                            <Stack gap="xs">
                              <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                                ZIP-321 URI
                              </Text>
                              <div className="uri-box">
                                <code className="mono break-all">{state.openRequest.uri}</code>
                              </div>
                            </Stack>
                            {openReconcile && (
                              <Stack gap="xs">
                                <Group justify="space-between" wrap="wrap" gap="xs">
                                  <Text fw={700} size="sm">
                                    {t('treasurer.reconcileTechTitle')}
                                  </Text>
                                  <Badge color="teal" variant="light" size="sm">
                                    {t('treasurer.passedCount', {
                                      count: reconcileChecks.filter((c) => c.ok).length,
                                      total: reconcileChecks.length,
                                    })}
                                  </Badge>
                                </Group>
                                <Stack component="ul" gap={4} m={0} pl="md" style={{ listStyle: 'none' }}>
                                  {reconcileChecks.map((item) => (
                                    <li key={item.label}>
                                      <Group gap={6} wrap="nowrap">
                                        <Text
                                          size="xs"
                                          fw={700}
                                          style={{
                                            color: item.ok
                                              ? 'var(--mantine-color-teal-light-color)'
                                              : 'var(--mantine-color-red-light-color)',
                                          }}
                                          aria-hidden="true"
                                        >
                                          {item.ok ? '✓' : '✗'}
                                        </Text>
                                        <Text size="xs">{item.label}</Text>
                                      </Group>
                                    </li>
                                  ))}
                                </Stack>
                              </Stack>
                            )}
                          </TechnicalDetailsAccordion>

                          {activePaymentMemo && <MemoDisplay memo={activePaymentMemo} t={t} />}
                        </Stack>
                      )}

                      {((openedInThisSession && !canShowOpenRequestVisual) ||
                        (openReconcile &&
                          (!openReconcile.ok || openReconcile.problems.length > 0))) && (
                        <Stack gap="sm">
                          <Alert
                            color="red"
                            variant="light"
                            role="alert"
                            data-testid="reconcile-failed-banner"
                            icon={<XCircleIcon size={16} />}
                            title={t('treasurer.hiddenTitle')}
                          >
                            <Text size="sm">
                              {openReconcile && openReconcile.problems.length > 0
                                ? t('treasurer.hiddenProblems', {
                                    problems: openReconcile.problems.join(', '),
                                  })
                                : t('treasurer.hiddenFallback')}
                            </Text>
                          </Alert>
                          {openReconcile && (
                            <Paper withBorder p="sm" radius="md">
                              <Stack gap="xs">
                                <Group justify="space-between" wrap="wrap" gap="xs">
                                  <Text fw={700} size="sm">
                                    {t('treasurer.reconcileTechTitle')}
                                  </Text>
                                  <Badge
                                    color="red"
                                    variant="light"
                                    size="sm"
                                    data-testid="reconcile-status"
                                  >
                                    {t('treasurer.mismatchDetected')}
                                  </Badge>
                                </Group>
                                <Stack component="ul" gap={4} m={0} pl={0} style={{ listStyle: 'none' }}>
                                  {reconcileChecks.map((item) => (
                                    <li key={item.label}>
                                      <Group gap={6} wrap="nowrap">
                                        <Text
                                          size="xs"
                                          fw={700}
                                          style={{
                                            color: item.ok
                                              ? 'var(--mantine-color-teal-light-color)'
                                              : 'var(--mantine-color-red-light-color)',
                                          }}
                                          aria-hidden="true"
                                        >
                                          {item.ok ? '✓' : '✗'}
                                        </Text>
                                        <Text size="xs">{item.label}</Text>
                                      </Group>
                                    </li>
                                  ))}
                                </Stack>
                              </Stack>
                            </Paper>
                          )}
                        </Stack>
                      )}

                      {/* Record txid or cancel */}
                      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
                        <Paper withBorder p="md" radius="md">
                          <form onSubmit={handleClaimPaid}>
                            <Stack gap="sm">
                              <Title order={4} size="h5">
                                {t('treasurer.recordPayment')}
                              </Title>
                              <TextInput
                                label={t('treasurer.txidLabel')}
                                classNames={{ input: 'mono' }}
                                maxLength={128}
                                placeholder={
                                  isDemoTxid
                                    ? t('treasurer.demoTxidPlaceholder')
                                    : t('treasurer.txidPlaceholder')
                                }
                                value={txidInput}
                                onChange={(e) => {
                                  setTxidInput(e.currentTarget.value);
                                  if (txidError) setTxidError(null);
                                }}
                              />
                              <Checkbox
                                label={t('treasurer.demoTxidCheckbox')}
                                checked={isDemoTxid}
                                onChange={(e) => {
                                  setIsDemoTxid(e.currentTarget.checked);
                                  if (txidError) setTxidError(null);
                                }}
                              />
                              {resolvedTxidError && (
                                <Alert
                                  color="red"
                                  variant="light"
                                  role="alert"
                                  data-testid="txid-error"
                                >
                                  <Text size="sm">{resolvedTxidError.message}</Text>
                                  <Text size="xs" c="dimmed" className="mono break-all">
                                    {resolvedTxidError.technical}
                                  </Text>
                                </Alert>
                              )}
                              {(() => {
                                const markSentDisabled =
                                  !state.allowed.includes('claim-paid') ||
                                  txidInput.trim().length === 0;
                                // R7-7: ticking "demo txid" alone is not enough — an identifier
                                // must also be entered.
                                const markSentReason = getMarkSentDisabledReason(
                                  {
                                    allowedClaimPaid: state.allowed.includes('claim-paid'),
                                    hasTxidInput: txidInput.trim().length > 0,
                                    isDemoTxid,
                                  },
                                  dict
                                );
                                return (
                                  <Stack gap={6}>
                                    <Button
                                      type="submit"
                                      size="xs"
                                      variant={primaryAction === 'mark-sent' ? 'filled' : 'default'}
                                      disabled={markSentDisabled}
                                      title={markSentReason ?? undefined}
                                    >
                                      {t('treasurer.markSentButton')}
                                    </Button>
                                    {markSentDisabled && markSentReason && (
                                      <Text
                                        size="xs"
                                        c="dimmed"
                                        data-testid="mark-sent-disabled-reason"
                                      >
                                        {markSentReason}
                                      </Text>
                                    )}
                                  </Stack>
                                );
                              })()}
                            </Stack>
                          </form>
                        </Paper>

                        <Paper withBorder p="md" radius="md">
                          <form onSubmit={handleCancelRequest}>
                            <Stack gap="sm">
                              <Title order={4} size="h5">
                                {t('treasurer.cancelOpenRequest')}
                              </Title>
                              <TextInput
                                label={t('treasurer.reasonLabel')}
                                maxLength={200}
                                placeholder={t('treasurer.reasonPlaceholder')}
                                value={cancelReason}
                                onChange={(e) => setCancelReason(e.currentTarget.value)}
                              />
                              {(() => {
                                const cancelDisabled =
                                  !state.allowed.includes('cancel') ||
                                  cancelReason.trim().length === 0;
                                const cancelReasonHint = !state.allowed.includes('cancel')
                                  ? t('treasurer.cancelNoRequest')
                                  : cancelReason.trim().length === 0
                                    ? t('treasurer.cancelNeedReason')
                                    : undefined;
                                return (
                                  <Stack gap={6}>
                                    <Button
                                      type="submit"
                                      variant="default"
                                      size="xs"
                                      disabled={cancelDisabled}
                                      title={cancelReasonHint}
                                    >
                                      {t('treasurer.cancelButton')}
                                    </Button>
                                    {cancelDisabled && cancelReasonHint && (
                                      <Text size="xs" c="dimmed">
                                        {cancelReasonHint}
                                      </Text>
                                    )}
                                  </Stack>
                                );
                              })()}
                            </Stack>
                          </form>
                        </Paper>
                      </SimpleGrid>
                    </Stack>
                  )}

                  {/* RULES-PENDING / VOTING / BLOCKED / APPROVED (NO OPEN REQUEST YET) */}
                  {(!state ||
                    state.status === 'rules-pending' ||
                    state.status === 'voting' ||
                    state.status === 'approved' ||
                    state.status === 'blocked') && (
                    <Stack gap="md">
                      {state?.status === 'approved' && approvedEntry ? (
                        <Stack gap="sm">
                          <Alert
                            color="teal"
                            variant="light"
                            data-testid="approved-summary"
                            icon={<CheckCircleIcon size={16} />}
                            title={t('treasurer.approvedTitle')}
                          >
                            <Stack gap="sm">
                              <dl className="zgg-kv-grid">
                                <div className="zgg-kv-row">
                                  <dt>{t('treasurer.amountMeta')}</dt>
                                  <dd>
                                    <strong>{formatTaz(approvedEntry.decision.amountZat)}</strong>
                                  </dd>
                                </div>
                                <div className="zgg-kv-row">
                                  <dt>{t('treasurer.recipientMeta')}</dt>
                                  <dd className="mono break-all">
                                    {approvedEntry.decision.recipient}
                                  </dd>
                                </div>
                              </dl>
                              <TechnicalDetailsAccordion label={t('common.technicalDetails')}>
                                <Box>
                                  <Text size="xs" tt="uppercase" fw={700} c="dimmed" component="span">
                                    amountZat{' '}
                                  </Text>
                                  <code className="mono">
                                    {approvedEntry.decision.amountZat} zat
                                  </code>
                                </Box>
                                <Box>
                                  <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                                    {t('treasurer.approvedHashLabel')}
                                  </Text>
                                  <code className="mono break-all">{approvedEntry.hash}</code>
                                </Box>
                              </TechnicalDetailsAccordion>
                            </Stack>
                          </Alert>
                          {isSelectedDifferentFromApproved && activeEntry && (
                            <Alert
                              color="yellow"
                              variant="light"
                              data-testid="selection-mismatch-warn"
                              title={t('treasurer.selectionMismatchTitle')}
                            >
                              <Text size="sm">{t('treasurer.selectionMismatchText')}</Text>
                            </Alert>
                          )}
                        </Stack>
                      ) : (
                        !hasBlockedOpenRequest && (
                          <Text size="sm" c="dimmed">
                            {state?.status === 'rules-pending'
                              ? t('treasurer.rulesPendingText')
                              : state?.status === 'blocked'
                                ? verdict?.status === 'unreachable'
                                  ? t('treasurer.blockedUnreachableText')
                                  : t('treasurer.blockedText')
                                : t('treasurer.waitingText')}
                          </Text>
                        )
                      )}

                      <Group gap="xs">
                        <Button
                          type="button"
                          variant={primaryAction === 'open-request' ? 'filled' : 'default'}
                          className="zgg-mobile-full"
                          disabled={!canOpenRequest}
                          title={openRequestDisabledReason ?? t('treasurer.openRequestTitle')}
                          onClick={handleOpenPaymentRequest}
                        >
                          {t('treasurer.openRequestButton')}
                        </Button>
                      </Group>
                      {openRequestDisabledReason && (
                        <Text size="xs" c="dimmed" data-testid="open-request-disabled-reason">
                          {openRequestDisabledReason}
                        </Text>
                      )}
                    </Stack>
                  )}
                </Stack>
              </Card>
            </Tabs.Panel>

            {/* PANEL 3: RECIPIENT & AUDITOR */}
            <Tabs.Panel
              value="auditor"
              id="panel-auditor"
              data-testid="role-panel-auditor"
              hidden={isStrictRoleView && activeRole !== 'auditor'}
              aria-hidden={(isStrictRoleView && activeRole !== 'auditor') || undefined}
              style={
                isStrictRoleView && activeRole !== 'auditor' ? { display: 'none' } : undefined
              }
            >
              <Stack gap="md">
                {entryRole === 'auditor' && (
                  <AuditorOutcomeSummary
                    rules={latestRules}
                    milestoneId={milestoneId}
                    status={state?.status}
                    statusLabel={badge.label}
                    statusColor={toneToColor(badge.tone)}
                    countedApproverIds={countedApproversForSummary}
                    recusedMemberIds={recusedMemberIds}
                    claim={state?.claim}
                    targetDecision={summaryTargetEntry?.decision ?? null}
                    onOpenGrantFile={() => fileInputRef.current?.click()}
                    t={t}
                  />
                )}
                <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
                <Card padding="lg" aria-labelledby="sec-verify">
                  <Stack gap="sm">
                    <Stack gap={4}>
                      <Text
                        size="xs"
                        fw={700}
                        tt="uppercase"
                        c="dimmed" style={{ letterSpacing: '0.06em' }}
                      >
                        {t('verify.kicker')}
                      </Text>
                      <Title order={2} size="h3" id="sec-verify">
                        {t('verify.heading')}
                      </Title>
                      <Text size="sm" c="dimmed">
                        {t('verify.helper')}
                      </Text>
                    </Stack>

                    <Textarea
                      label={t('verify.label')}
                      classNames={{ input: 'mono' }}
                      minRows={4}
                      autosize
                      placeholder={walletMemoPlaceholder}
                      value={walletMemoInput}
                      onChange={(e) => setWalletMemoInput(e.currentTarget.value)}
                    />

                    {walletMemoInput.length > 0 && (
                      <Group gap="xs">
                        <Button
                          type="button"
                          variant="default"
                          size="xs"
                          onClick={() => setWalletMemoInput('')}
                        >
                          {t('common.clear')}
                        </Button>
                      </Group>
                    )}

                    {walletMemoResult && (() => {
                      const feedback = formatMemoCheckFeedback(
                        walletMemoResult,
                        verifyMemoTarget?.hash,
                        dict
                      );
                      const color: MantineColor =
                        walletMemoResult.status === 'matches'
                          ? 'teal'
                          : walletMemoResult.status === 'text-mismatch'
                            ? 'yellow'
                            : 'red';
                      return (
                        <Alert
                          color={color}
                          variant="light"
                          data-testid="memo-verify-result"
                          title={
                            walletMemoResult.status === 'matches'
                              ? approvedEntry
                                ? t('verify.matchesApproved')
                                : t('verify.matchesSelected')
                              : feedback.title
                          }
                        >
                          <Stack gap={4}>
                            <Text size="sm">{feedback.guidance}</Text>
                            <Text size="xs" c="dimmed" className="mono break-all">
                              {feedback.technical}
                            </Text>
                          </Stack>
                        </Alert>
                      );
                    })()}
                  </Stack>
                </Card>

                <Stack gap="md">
                  <Card padding="lg">
                    <Stack gap="sm">
                      <Stack gap={4}>
                        <Text
                          size="xs"
                          fw={700}
                          tt="uppercase"
                          c="dimmed" style={{ letterSpacing: '0.06em' }}
                        >
                          {t('auditor.exportKicker')}
                        </Text>
                        <Title order={2} size="h4">
                          {t('auditor.exportHeading')}
                        </Title>
                      </Stack>
                      <Text size="sm" c="dimmed">
                        {t('auditor.exportBody')}
                      </Text>
                      <Group gap="xs">
                        <Button
                          type="button"
                          variant={primaryAction === 'export-bundle' ? 'filled' : 'default'}
                          className="zgg-mobile-full"
                          onClick={handleExportBundle}
                        >
                          {t('action.exportBundle')}
                        </Button>
                        <SendToNextButton
                          t={t}
                          memberOptions={shareMemberOptions}
                          onPick={handlePickShareTarget}
                        />
                      </Group>
                    </Stack>
                  </Card>

                  <Card padding="lg" data-testid="auditor-cli-card">
                    <Stack gap="sm">
                      <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
                        <Stack gap={4}>
                          <Group gap={6}>
                            <TerminalIcon size={13} />
                            <Text
                              size="xs"
                              fw={700}
                              tt="uppercase"
                              c="dimmed" style={{ letterSpacing: '0.06em' }}
                            >
                              {t('auditor.cliKicker')}
                            </Text>
                          </Group>
                          <Title order={2} size="h4">
                            {t('auditor.cliHeading')}
                          </Title>
                        </Stack>
                        <CopyActionButton
                          value={verifyCliCommand}
                          label={t('auditor.cliCopyButton')}
                          copiedLabel={t('common.copied')}
                        />
                      </Group>
                      <Text size="sm" c="dimmed">
                        {t('auditor.cliBody')}
                      </Text>
                      <pre className="cli-snippet mono">{verifyCliCommand}</pre>
                      <Text size="xs" c="dimmed">
                        {t('auditor.cliExitLegend')}
                      </Text>
                    </Stack>
                  </Card>
                </Stack>
              </SimpleGrid>
              </Stack>
            </Tabs.Panel>
          </Box>
        </Tabs>

        {/* ADVANCED AREA: REAL-MODE TOOLS, IMPORT, START NEW GRANT, KEYS & TECHNICAL DETAILS */}
        <Accordion
          variant="contained"
          radius="lg"
          defaultValue={null}
          keepMounted
          keepMountedMode="display-none"
          data-testid="advanced-area"
        >
          <Accordion.Item value="advanced">
            <Accordion.Control>
              <Group justify="space-between" align="center" wrap="wrap" gap="sm" pr="xs">
                <Group gap="sm" wrap="nowrap">
                  <ThemeIcon color={isDemoMode ? 'blue' : 'yellow'} variant="light" size="md" radius="md">
                    <SlidersIcon size={16} />
                  </ThemeIcon>
                  <Stack gap={1}>
                    <Text fw={700} size="sm">
                      {t('advanced.areaTitle')}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {t('advanced.areaHint')}
                    </Text>
                  </Stack>
                </Group>
                <Badge color={isDemoMode ? 'blue' : 'yellow'} variant="light" size="sm">
                  {isDemoMode ? t('advanced.areaPillDemo') : t('advanced.areaPillReal')}
                </Badge>
              </Group>
            </Accordion.Control>

            <Accordion.Panel>
              <Stack gap="lg" pt="xs">
                {/* Grant & bundle tools */}
                <Stack gap="xs">
                  <Title order={3} size="h6" tt="uppercase" c="dimmed">
                    {t('advanced.grantToolsHeading')}
                  </Title>
                  <Text size="xs" c="dimmed">
                    {t('advanced.grantToolsHelp')}
                  </Text>
                  <Group gap="xs" wrap="wrap">
                    <Button
                      type="button"
                      variant="default"
                      size="xs"
                      data-testid="start-new-grant-btn"
                      disabled={!startGrantGate.ok}
                      title={
                        startGrantGate.ok
                          ? t('header.startNewGrantTitle')
                          : startGrantGate.reason
                      }
                      onClick={() => {
                        setConfirmReset(false);
                        setConfirmNewGrant(true);
                      }}
                    >
                      {t('action.startNewGrant')}
                    </Button>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".json,application/json"
                      hidden
                      data-testid="import-bundle-file-input"
                      onChange={handleImportBundle}
                    />
                    <Button
                      type="button"
                      variant="default"
                      size="xs"
                      title={t('header.importBundleTitle')}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {t('action.importBundle')}
                    </Button>

                    <Button
                      type="button"
                      variant="default"
                      size="xs"
                      onClick={handleExportBundle}
                    >
                      {t('action.exportBundle')}
                    </Button>

                    <SendToNextButton
                      t={t}
                      memberOptions={shareMemberOptions}
                      onPick={handlePickShareTarget}
                    />
                    {isStrictRoleView && (
                      <Button
                        type="button"
                        color="red"
                        variant="light"
                        size="xs"
                        data-testid="advanced-reset-demo-btn"
                        onClick={() => {
                          setConfirmNewGrant(false);
                          setConfirmReset(true);
                        }}
                      >
                        {t('action.resetDemo')}
                      </Button>
                    )}
                  </Group>
                  {!startGrantGate.ok && (
                    <Text size="xs" c="dimmed" data-testid="start-grant-disabled-reason">
                      {startGrantGate.reason}
                    </Text>
                  )}
                </Stack>

                <Divider />

                {/* Committee keys & external signatures */}
                <Stack gap="sm">
                  <Stack gap={2}>
                    <Title order={3} size="h6" tt="uppercase" c="dimmed">
                      {t('advanced.keyToolsHeading')}
                    </Title>
                    <Text size="xs" c="dimmed">
                      {t('advanced.keyToolsHelp')}
                    </Text>
                  </Stack>

                  <Accordion
                    variant="contained"
                    radius="md"
                    multiple
                    defaultValue={isDemoMode ? [] : ['own-key', 'external']}
                    keepMounted
                    keepMountedMode="display-none"
                  >
                    {/* Sign with my key panel (in-memory only, never stored) */}
                    <Accordion.Item value="own-key">
                      <Accordion.Control>
                        <Group justify="space-between" wrap="wrap" gap="xs" pr="xs">
                          <Text size="sm" fw={600}>
                            {t('advanced.signWithMyKey')}
                          </Text>
                          <Badge color="yellow" variant="light" size="xs">
                            {t('advanced.inMemoryOnly')}
                          </Badge>
                        </Group>
                      </Accordion.Control>
                      <Accordion.Panel>
                        <form
                          onSubmit={handleSignWithOwnKey}
                          data-testid="own-key-form"
                          autoComplete="off"
                        >
                          <Stack gap="sm">
                            <Alert
                              color="yellow"
                              variant="light"
                              data-testid="own-key-vault-warning"
                              title={t('advanced.vaultWarningTitle')}
                            >
                              <Text size="sm">{t('advanced.vaultWarning')}</Text>
                            </Alert>

                            <Group gap="xs" role="group" aria-label={t('advanced.keyFormatAria')}>
                              <Button
                                type="button"
                                size="xs"
                                variant={ownKeyMode === 'json' ? 'light' : 'default'}
                                color={ownKeyMode === 'json' ? 'zcash' : undefined}
                                aria-pressed={ownKeyMode === 'json'}
                                onClick={() => handleSwitchOwnKeyMode('json')}
                              >
                                {t('advanced.keyJsonMode')}
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant={ownKeyMode === 'hex' ? 'light' : 'default'}
                                color={ownKeyMode === 'hex' ? 'zcash' : undefined}
                                aria-pressed={ownKeyMode === 'hex'}
                                onClick={() => handleSwitchOwnKeyMode('hex')}
                              >
                                {t('advanced.hexMode')}
                              </Button>
                            </Group>

                            {ownKeyMode === 'hex' && (
                              <NativeSelect
                                label={t('advanced.memberSelect')}
                                data-testid="own-key-member-select"
                                value={effectiveOwnKeyMemberId}
                                onChange={(e) => {
                                  setOwnKeyMemberId(e.currentTarget.value);
                                  if (ownKeyError) setOwnKeyError(null);
                                  if (ownKeySuccess) setOwnKeySuccess(null);
                                }}
                                data={latestRules.members.map((m) => ({
                                  value: m.id,
                                  label: `${m.name} (${m.id}) — pk ${shortHash(m.pubkey)}`,
                                }))}
                              />
                            )}

                            <TextInput
                              type="password"
                              name="zgg-ephemeral-secret"
                              autoComplete="off"
                              autoCorrect="off"
                              autoCapitalize="off"
                              spellCheck={false}
                              label={
                                ownKeyMode === 'json'
                                  ? t('advanced.jsonLabel')
                                  : t('advanced.hexLabel')
                              }
                              classNames={{ input: 'mono' }}
                              data-testid="own-key-input"
                              placeholder={
                                ownKeyMode === 'json'
                                  ? t('advanced.jsonPlaceholder')
                                  : t('advanced.hexPlaceholder')
                              }
                              value={ownKeySecretInput}
                              onChange={(e) => {
                                setOwnKeySecretInput(e.currentTarget.value);
                                if (ownKeyError) setOwnKeyError(null);
                                if (ownKeySuccess) setOwnKeySuccess(null);
                              }}
                            />

                            {ownKeyInspection && (
                              <Alert
                                color={ownKeyInspection.ok ? 'teal' : 'red'}
                                variant="light"
                                data-testid="own-key-inspection"
                              >
                                {ownKeyInspection.ok ? (
                                  <Text size="sm">
                                    {t('advanced.keyLoadedBefore')}
                                    <strong>{ownKeyInspection.member.name}</strong>
                                    {' ('}
                                    <code className="mono">{ownKeyInspection.member.id}</code>
                                    {t('advanced.keyLoadedAfter')}
                                  </Text>
                                ) : (
                                  <Text size="sm">
                                    {
                                      formatOwnKeyInspectionError(
                                        ownKeyInspection.code,
                                        ownKeyInspection.reason,
                                        dict
                                      ).message
                                    }
                                  </Text>
                                )}
                              </Alert>
                            )}

                            {isRulesPending ? (
                              <Text size="xs" c="dimmed">
                                {t('advanced.rulesPendingNote')}
                              </Text>
                            ) : (
                              signDisabledReason && (
                                <Text size="xs" c="dimmed">
                                  {signDisabledReason}
                                </Text>
                              )
                            )}

                            {resolvedOwnKeyError && (
                              <Alert
                                color="red"
                                variant="light"
                                role="alert"
                                data-testid="own-key-error"
                              >
                                <Text size="sm">{resolvedOwnKeyError.message}</Text>
                                <Text size="xs" c="dimmed" className="mono break-all">
                                  {resolvedOwnKeyError.technical}
                                </Text>
                              </Alert>
                            )}

                            {ownKeySuccess && (
                              <Alert
                                color="teal"
                                variant="light"
                                role="status"
                                data-testid="own-key-success"
                              >
                                {ownKeySuccess.kind === 'rules-signature' ? (
                                  <Stack gap={2}>
                                    <Text fw={700} size="sm">
                                      {t('advanced.endorsedRulesTitle', {
                                        name: ownKeySuccess.memberName,
                                      })}{' '}
                                      (<code className="mono">{ownKeySuccess.memberId}</code>)
                                    </Text>
                                    <Text size="xs" c="dimmed">
                                      {t('advanced.appendedJournal')}
                                    </Text>
                                  </Stack>
                                ) : (
                                  <Stack gap={2}>
                                    <Text fw={700} size="sm">
                                      {ownKeyApprovalFeedback?.title}{' '}
                                      (<code className="mono">{ownKeySuccess.memberId}</code>)
                                    </Text>
                                    <Text size="xs" c="dimmed">
                                      {ownKeyApprovalFeedback?.detail}
                                    </Text>
                                  </Stack>
                                )}
                              </Alert>
                            )}

                            {(() => {
                              const ownKeyInvalid = Boolean(ownKeyInspection && !ownKeyInspection.ok);
                              const ownKeySubmitDisabled = isRulesPending
                                ? !canEndorseRules ||
                                  ownKeySecretInput.trim().length === 0 ||
                                  ownKeyInvalid
                                : !canApprove ||
                                  ownKeyAlreadySigned ||
                                  ownKeySecretInput.trim().length === 0 ||
                                  ownKeyInvalid;
                              const ownKeySubmitReason = ownKeyInvalid
                                ? ownKeyInspection && !ownKeyInspection.ok
                                  ? formatOwnKeyInspectionError(
                                      ownKeyInspection.code,
                                      ownKeyInspection.reason,
                                      dict
                                    ).message
                                  : t('ownKeySubmit.keyMismatch')
                                : ownKeySecretInput.trim().length === 0
                                  ? t('ownKeySubmit.pasteFirst')
                                  : isRulesPending
                                    ? !canEndorseRules
                                      ? endorseGate.ok
                                        ? undefined
                                        : endorseGate.reason
                                      : undefined
                                    : ownKeyAlreadySigned
                                      ? t('notice.alreadySignedDecision')
                                      : signDisabledReason ?? undefined;
                              const ownKeyPrimary =
                                !isDemoMode &&
                                !ownKeySubmitDisabled &&
                                (isRulesPending
                                  ? primaryAction === 'endorse-rules'
                                  : primaryAction === 'sign-vote');
                              return (
                                <Stack gap={6}>
                                  <Group gap="xs" wrap="wrap">
                                    {isRulesPending ? (
                                      <Button
                                        type="submit"
                                        size="xs"
                                        variant={ownKeyPrimary ? 'filled' : 'default'}
                                        data-testid="own-key-endorse-submit"
                                        disabled={ownKeySubmitDisabled}
                                        title={ownKeySubmitReason}
                                      >
                                        {t('advanced.submitEndorse')}
                                      </Button>
                                    ) : (
                                      <Button
                                        type="submit"
                                        size="xs"
                                        variant={ownKeyPrimary ? 'filled' : 'default'}
                                        data-testid="own-key-sign-submit"
                                        disabled={ownKeySubmitDisabled}
                                        title={ownKeySubmitReason}
                                      >
                                        {t('advanced.submitSign')}
                                      </Button>
                                    )}
                                    <Button
                                      type="button"
                                      variant="default"
                                      size="xs"
                                      data-testid="own-key-forget-btn"
                                      disabled={
                                        ownKeySecretInput.length === 0 &&
                                        !ownKeyError &&
                                        !ownKeySuccess
                                      }
                                      title={
                                        ownKeySecretInput.length === 0 &&
                                        !ownKeyError &&
                                        !ownKeySuccess
                                          ? t('advanced.noKeyTitle')
                                          : t('advanced.clearKeyTitle')
                                      }
                                      onClick={handleForgetOwnKey}
                                    >
                                      {t('advanced.forgetKey')}
                                    </Button>
                                  </Group>
                                  {ownKeySubmitDisabled && ownKeySubmitReason && (
                                    <Text size="xs" c="dimmed">
                                      {ownKeySubmitReason}
                                    </Text>
                                  )}
                                </Stack>
                              );
                            })()}
                          </Stack>
                        </form>
                      </Accordion.Panel>
                    </Accordion.Item>

                    {/* Real-mode external signature panel (zgg sign-rules / zgg sign, auto-detected) */}
                    <Accordion.Item value="external">
                      <Accordion.Control>
                        <Group justify="space-between" wrap="wrap" gap="xs" pr="xs">
                          <Text size="sm" fw={600}>
                            {t('advanced.submitExternal')}
                          </Text>
                          <Badge color="blue" variant="light" size="xs">
                            zgg sign / sign-rules
                          </Badge>
                        </Group>
                      </Accordion.Control>
                      <Accordion.Panel>
                        <form
                          onSubmit={handleAddExternalApproval}
                          data-testid="external-approval-form"
                        >
                          <Stack gap="sm">
                            <Text size="xs" c="dimmed">
                              {t('advanced.externalHintBefore')}
                              <code className="mono">RulesSignature</code>
                              {t('advanced.externalHintJson1')}
                              <code className="mono">zgg sign-rules</code>
                              {t('advanced.externalHintOr')}
                              <code className="mono">Approval</code>
                              {t('advanced.externalHintJson2')}
                              <code className="mono">zgg sign</code>
                              {t('advanced.externalHintAfter')}
                            </Text>

                            <Textarea
                              label={
                                isRulesPending
                                  ? t('advanced.externalLabelRulesPending')
                                  : t('advanced.externalLabel')
                              }
                              classNames={{ input: 'mono' }}
                              minRows={4}
                              autosize
                              data-testid="external-approval-input"
                              placeholder={
                                isRulesPending
                                  ? '{\n  "memberId": "boris",\n  "rulesHash": "...",\n  "sig": "..."\n}'
                                  : '{\n  "memberId": "boris",\n  "decisionHash": "...",\n  "sig": "..."\n}'
                              }
                              value={externalApprovalText}
                              disabled={!canExternalSignature}
                              onChange={(e) => {
                                setExternalApprovalText(e.currentTarget.value);
                                if (externalApprovalError) setExternalApprovalError(null);
                                // R6-12: Clear previous signature success when input changes.
                                if (externalApprovalSuccess) setExternalApprovalSuccess(null);
                              }}
                            />

                            {!canExternalSignature && (
                              <Text size="xs" c="dimmed">
                                {t('advanced.externalDisabled', { status: badge.label })}
                              </Text>
                            )}

                            {resolvedExternalApprovalError && (
                              <Alert
                                color="red"
                                variant="light"
                                role="alert"
                                data-testid="external-approval-error"
                              >
                                <Text size="sm">{resolvedExternalApprovalError.message}</Text>
                                <Text size="xs" c="dimmed" className="mono break-all">
                                  {resolvedExternalApprovalError.technical}
                                </Text>
                              </Alert>
                            )}

                            {externalApprovalSuccess && (
                              <Alert
                                color="teal"
                                variant="light"
                                role="status"
                                data-testid="external-approval-success"
                              >
                                {externalApprovalSuccess.kind === 'rules-signature' ? (
                                  <Stack gap={2}>
                                    <Text fw={700} size="sm">
                                      {t('advanced.rulesEndorsementVerified', {
                                        name: externalApprovalSuccess.memberName,
                                      })}{' '}
                                      (<code className="mono">{externalApprovalSuccess.memberId}</code>)
                                    </Text>
                                    <Text size="xs" c="dimmed">
                                      {t('advanced.recordedCurrentPeriod')}
                                    </Text>
                                  </Stack>
                                ) : (
                                  <Stack gap={2}>
                                    <Text fw={700} size="sm">
                                      {externalApprovalFeedback?.title}{' '}
                                      (<code className="mono">{externalApprovalSuccess.memberId}</code>)
                                    </Text>
                                    <Text size="xs" c="dimmed">
                                      {externalApprovalFeedback?.detail}
                                    </Text>
                                  </Stack>
                                )}
                              </Alert>
                            )}

                            <Group gap="xs" wrap="wrap">
                              <Button
                                type="submit"
                                variant="default"
                                size="xs"
                                data-testid="external-approval-submit"
                                disabled={!canExternalSignature}
                                title={
                                  canExternalSignature
                                    ? undefined
                                    : t('advanced.externalDisabled', { status: badge.label })
                                }
                              >
                                {isRulesPending
                                  ? t('advanced.submitRulesEndorsement')
                                  : t('advanced.submitExternal')}
                              </Button>
                              {(externalApprovalText.length > 0 ||
                                externalApprovalSuccess ||
                                externalApprovalError) && (
                                <Button
                                  type="button"
                                  variant="default"
                                  size="xs"
                                  onClick={() => {
                                    setExternalApprovalText('');
                                    setExternalApprovalError(null);
                                    // R6-12: Clear previous signature success on Clear.
                                    setExternalApprovalSuccess(null);
                                  }}
                                >
                                  {t('common.clear')}
                                </Button>
                              )}
                            </Group>
                          </Stack>
                        </form>
                      </Accordion.Panel>
                    </Accordion.Item>
                  </Accordion>
                </Stack>

                {/* Technical details: hash-chained journal & raw bundle JSON (always collapsed by default) */}
                <TechnicalDetailsAccordion
                  label={t('footer.summary', {
                    count: data.journal.length,
                    word: t('common.entryWord', { count: data.journal.length }),
                  })}
                  testId="journal-technical-details"
                >
                  <dl className="zgg-kv-grid">
                    <div className="zgg-kv-row">
                      <dt>rulesHash</dt>
                      <dd>
                        <Group gap="xs" wrap="wrap">
                          <span className="mono break-all">{currentRulesHash || '—'}</span>
                          {currentRulesHash && (
                            <CopyActionButton
                              value={currentRulesHash}
                              label={t('common.copy')}
                              copiedLabel={t('common.copied')}
                              compact
                            />
                          )}
                        </Group>
                      </dd>
                    </div>
                    {journalVerify.head && (
                      <div className="zgg-kv-row">
                        <dt>{t('footer.journalHead')}</dt>
                        <dd className="mono break-all">
                          seq {journalVerify.head.seq} · {journalVerify.head.hash}
                        </dd>
                      </div>
                    )}
                  </dl>

                  <Table.ScrollContainer minWidth={560}>
                    <Table striped highlightOnHover withTableBorder>
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>seq</Table.Th>
                          <Table.Th>type</Table.Th>
                          <Table.Th>details</Table.Th>
                          <Table.Th>at</Table.Th>
                          <Table.Th>entryHash</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {data.journal.map((entry, idx) => {
                          let hash = '—';
                          try {
                            hash = shortHash(entryHash(entry));
                          } catch {
                            hash = 'invalid';
                          }
                          return (
                            <Table.Tr key={idx}>
                              <Table.Td className="mono">{entry.seq}</Table.Td>
                              <Table.Td>
                                <code className="mono">{entry.type}</code>
                              </Table.Td>
                              <Table.Td className="mono">
                                <Text size="xs" c="dimmed" className="mono">
                                  {formatJournalEntryDetails(entry, t)}
                                </Text>
                              </Table.Td>
                              <Table.Td className="mono">
                                <Text size="xs" c="dimmed" className="mono">
                                  {entry.at}
                                </Text>
                              </Table.Td>
                              <Table.Td className="mono">{hash}</Table.Td>
                            </Table.Tr>
                          );
                        })}
                      </Table.Tbody>
                    </Table>
                  </Table.ScrollContainer>

                  {rawBundlePreview && (
                    <TechnicalDetailsAccordion label={t('footer.rawBundle')}>
                      <pre className="json-preview mono">{rawBundlePreview}</pre>
                    </TechnicalDetailsAccordion>
                  )}
                </TechnicalDetailsAccordion>
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>

        {/* TRUST BOUNDARIES */}
        <Box component="footer" py="xs">
          <Text size="xs" c="dimmed" ta="center">
            {t('footer.trustNote')}
          </Text>
        </Box>
      </Stack>
    </Container>
  );
}

interface MemoDisplayProps {
  memo: string;
  t: AppTranslate;
}

function MemoDisplay({ memo, t }: MemoDisplayProps) {
  const { header, body } = splitPaymentMemo(memo);
  return (
    <Paper withBorder p="sm" radius="md">
      <Stack gap="xs">
        <Group justify="space-between" align="center" wrap="wrap" gap="xs">
          <Text fw={700} size="sm">
            {t('memo.title')}
          </Text>
          <CopyActionButton
            value={memo}
            label={t('memo.copyButton')}
            copiedLabel={t('common.copied')}
            compact
          />
        </Group>
        <Stack gap="xs" data-testid="payment-memo">
          {body ? (
            <Text size="sm">{body}</Text>
          ) : (
            <Text size="sm" c="dimmed">
              {t('memo.noBody')}
            </Text>
          )}
          <TechnicalDetailsAccordion label={t('common.technicalDetails')}>
            <code className="mono break-all">{header}</code>
          </TechnicalDetailsAccordion>
        </Stack>
      </Stack>
    </Paper>
  );
}
