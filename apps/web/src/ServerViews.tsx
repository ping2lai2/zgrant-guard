import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, ReactNode } from 'react';
import {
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
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  ThemeIcon,
  Title,
  useComputedColorScheme,
  useMantineColorScheme,
} from '@mantine/core';
import { MAX_MEMO_BYTES } from './core.ts';
import type { Dictionary, Key } from './i18n/en.ts';
import { LANG_AUTONYMS, SUPPORTED_LANGS, isLang } from './i18n/index.ts';
import type { I18nArgs, Lang } from './i18n/index.ts';
import { syncThemeColorMeta } from './pwa.ts';
import {
  MAX_GRANT_MEMBERS,
  MIN_GRANT_MEMBERS,
  estimatePaymentMemoBytes,
  formatTaz,
  tazToZat,
} from './grant-flow.ts';
import { detectMemoPii } from './real-mode.ts';
import { formatRulesValidationError, formatTazError, resolveErrorDescriptor } from './ux-errors.ts';
import type { ErrorDescriptor } from './ux-errors.ts';
import {
  committeeKeyFilename,
  formatKeyShortId,
  generateCommitteeKey,
  parseCommitteeKeyFileText,
  serializeCommitteeKeyFile,
} from './committee-keys.ts';
import type { CommitteeKeyFile } from './committee-keys.ts';
import { decodeUtf8Strict } from './storage.ts';
import {
  buildCoordinatorUrl,
  buildGrantUrl,
  buildInviteUrl,
  parseOpenGrantInput,
  saveCoordinatorToken,
} from './routes.ts';
import type { AppRoute } from './routes.ts';
import {
  GrantApiError,
  buildActivationBundle,
  subscribeGrantEvents,
  validateCreateDraftForm,
} from './server-api.ts';
import type {
  DraftMemberInput,
  DraftRecusal,
  GrantApiClient,
  GrantStateResponse,
  InviteRecord,
} from './server-api.ts';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircleIcon,
  CheckIcon,
  CopyIcon,
  GlobeIcon,
  InfoCircleIcon,
  LockIcon,
  MoonIcon,
  PlayIcon,
  ShieldIcon,
  SlidersIcon,
  SunIcon,
} from './Icons.tsx';

export type ServerTranslate = (key: Key, args?: I18nArgs) => string;

function shortHex(hex: string): string {
  if (hex.length <= 18) return hex;
  return `${hex.slice(0, 10)}…${hex.slice(-8)}`;
}

export function triggerJsonDownload(filename: string, content: string): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return false;
  }
  try {
    const blob = new Blob([content], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return true;
  } catch {
    return false;
  }
}

export function ServerShellHeader({
  lang,
  setLang,
  t,
  onNavigate,
  showHomeButton = true,
  subtitle,
  rightSlot,
}: {
  lang: Lang;
  setLang: (next: Lang) => void;
  t: ServerTranslate;
  onNavigate: (route: AppRoute) => void;
  showHomeButton?: boolean;
  subtitle?: ReactNode;
  rightSlot?: ReactNode;
}) {
  const { setColorScheme } = useMantineColorScheme();
  const computedColorScheme = useComputedColorScheme('dark', { getInitialValueInEffect: true });
  const isDark = computedColorScheme === 'dark';
  const themeLabel = isDark ? t('theme.switchToLight') : t('theme.switchToDark');

  useEffect(() => {
    syncThemeColorMeta(isDark ? 'dark' : 'light');
  }, [isDark]);

  const langOptions = useMemo(
    () => SUPPORTED_LANGS.map((l) => ({ value: l, label: LANG_AUTONYMS[l] })),
    []
  );

  return (
    <Paper component="header" withBorder radius="lg" p="md" shadow="sm" className="zgg-header">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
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
          {subtitle}
        </Stack>

        <Stack align="flex-end" gap="xs">
          <Group gap="xs" wrap="wrap" justify="flex-end">
            {showHomeButton && (
              <Button
                type="button"
                variant="subtle"
                size="xs"
                data-testid="nav-home-btn"
                onClick={() => onNavigate({ kind: 'landing' })}
              >
                {t('landing.backHome')}
              </Button>
            )}
            <Select
              size="xs"
              w={132}
              className="zgg-lang-select"
              value={lang}
              onChange={(val) => {
                if (val && isLang(val)) setLang(val);
              }}
              data={langOptions}
              allowDeselect={false}
              searchable={false}
              checkIconPosition="right"
              leftSection={<GlobeIcon size={14} />}
              aria-label={t('lang.switcherAria')}
              data-testid="lang-select"
              comboboxProps={{ shadow: 'md' }}
            />
            <ActionIcon
              variant="default"
              size="md"
              className="zgg-theme-toggle"
              aria-label={themeLabel}
              title={themeLabel}
              data-testid="theme-toggle"
              onClick={() => setColorScheme(isDark ? 'light' : 'dark')}
            >
              {isDark ? <SunIcon size={16} /> : <MoonIcon size={16} />}
            </ActionIcon>
          </Group>
          {rightSlot}
        </Stack>
      </Group>
    </Paper>
  );
}

/**
 * Landing page (#/):
 * Two big options: "Create a grant" and "Open a grant" (paste link or grant ID),
 * plus secondary "Try the demo" (offline mode).
 */
export function LandingPage({
  lang,
  setLang,
  t,
  onNavigate,
}: {
  lang: Lang;
  setLang: (next: Lang) => void;
  t: ServerTranslate;
  onNavigate: (route: AppRoute) => void;
}) {
  const [openInput, setOpenInput] = useState('');
  const [openError, setOpenError] = useState<string | null>(null);

  function handleOpenSubmit(e: FormEvent) {
    e.preventDefault();
    setOpenError(null);
    const target = parseOpenGrantInput(openInput);
    if (!target) {
      setOpenError(t('landing.openInvalid'));
      return;
    }
    onNavigate(target);
  }

  return (
    <Container size={1040} py="md" px="md" className="zgg-app-container" data-testid="landing-page">
      <Stack gap="lg">
        <ServerShellHeader
          lang={lang}
          setLang={setLang}
          t={t}
          onNavigate={onNavigate}
          showHomeButton={false}
        />

        <Stack gap={6}>
          <Title order={2} size="h2">
            {t('landing.heading')}
          </Title>
          <Text size="sm" c="dimmed">
            {t('landing.subline')}
          </Text>
        </Stack>

        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
          {/* Option 1: Create a grant */}
          <Card padding="lg" withBorder radius="lg" data-testid="landing-create-card">
            <Stack gap="md" justify="space-between" h="100%">
              <Stack gap="sm">
                <ThemeIcon color="blue" variant="light" size={44} radius="md">
                  <SlidersIcon size={22} />
                </ThemeIcon>
                <Title order={3} size="h3">
                  {t('landing.createTitle')}
                </Title>
                <Text size="sm" c="dimmed">
                  {t('landing.createDesc')}
                </Text>
              </Stack>
              <Button
                type="button"
                size="md"
                variant="filled"
                rightSection={<ArrowRightIcon size={16} />}
                data-testid="landing-create-grant-btn"
                onClick={() => onNavigate({ kind: 'create' })}
              >
                {t('landing.createButton')}
              </Button>
            </Stack>
          </Card>

          {/* Option 2: Open a grant */}
          <Card padding="lg" withBorder radius="lg" data-testid="landing-open-card">
            <Stack gap="md" justify="space-between" h="100%">
              <Stack gap="sm">
                <ThemeIcon color="teal" variant="light" size={44} radius="md">
                  <ShieldIcon size={22} />
                </ThemeIcon>
                <Title order={3} size="h3">
                  {t('landing.openTitle')}
                </Title>
                <Text size="sm" c="dimmed">
                  {t('landing.openDesc')}
                </Text>
              </Stack>
              <form onSubmit={handleOpenSubmit} data-testid="landing-open-form">
                <Stack gap="xs">
                  <TextInput
                    size="sm"
                    placeholder={t('landing.openPlaceholder')}
                    aria-label={t('landing.openTitle')}
                    classNames={{ input: 'mono' }}
                    data-testid="landing-open-input"
                    value={openInput}
                    onChange={(e) => {
                      setOpenInput(e.currentTarget.value);
                      if (openError) setOpenError(null);
                    }}
                    error={openError ?? undefined}
                  />
                  <Button
                    type="submit"
                    size="md"
                    variant="light"
                    rightSection={<ArrowRightIcon size={16} />}
                    data-testid="landing-open-submit"
                  >
                    {t('landing.openButton')}
                  </Button>
                </Stack>
              </form>
            </Stack>
          </Card>
        </SimpleGrid>

        {/* Secondary option: Try the demo (offline) */}
        <Paper withBorder radius="lg" p="md" data-testid="landing-demo-card">
          <Group justify="space-between" align="center" wrap="wrap" gap="md">
            <Group gap="sm" wrap="nowrap" style={{ flex: '1 1 260px', minWidth: 0 }}>
              <ThemeIcon color="zcash" variant="light" size={38} radius="md">
                <PlayIcon size={18} />
              </ThemeIcon>
              <Stack gap={2} style={{ minWidth: 0 }}>
                <Text fw={700} size="sm">
                  {t('landing.demoTitle')}
                </Text>
                <Text size="xs" c="dimmed">
                  {t('landing.demoDesc')}
                </Text>
              </Stack>
            </Group>
            <Button
              type="button"
              variant="default"
              size="sm"
              data-testid="landing-try-demo-btn"
              onClick={() => onNavigate({ kind: 'demo' })}
            >
              {t('landing.demoButton')}
            </Button>
          </Group>
        </Paper>
      </Stack>
    </Container>
  );
}

/**
 * Shared Draft Key Setup / "Invite your committee" card.
 * Shown immediately after creating a grant (with invite links & coordinator link)
 * and on `#/g/<id>` while the grant is still in `status === 'draft'`.
 */
export function DraftKeySetupCard({
  grantState,
  invites,
  coordToken,
  isActivating,
  activateError,
  onActivate,
  onOpenGrant,
  t,
}: {
  grantState: GrantStateResponse;
  invites: InviteRecord[] | null;
  coordToken: string | null;
  isActivating: boolean;
  activateError: string | null;
  onActivate: () => void;
  onOpenGrant?: () => void;
  t: ServerTranslate;
}) {
  const { grantId, draft } = grantState;
  const inviteByMember = useMemo(() => {
    const map = new Map<string, string>();
    for (const inv of invites ?? []) {
      map.set(inv.memberId, inv.inviteToken);
    }
    return map;
  }, [invites]);

  const readyCount = draft.members.filter((m) => Boolean(m.pubkey)).length;
  const totalCount = draft.members.length;
  const allKeysReady = totalCount > 0 && readyCount === totalCount;
  const grantUrl = buildGrantUrl(grantId);
  const coordUrl = coordToken ? buildCoordinatorUrl(grantId, coordToken) : null;

  return (
    <Card padding="lg" withBorder radius="lg" data-testid="invite-committee-card">
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
          <Stack gap={4} style={{ flex: '1 1 260px', minWidth: 0 }}>
            <Title order={2} size="h3">
              {t('srvInviteList.heading')}
            </Title>
            <Text size="sm" c="dimmed">
              {coordToken
                ? t('srvInviteList.subline')
                : t('srvInviteList.draftWaitingPublic')}
            </Text>
          </Stack>
          <Group gap="xs">
            <Badge
              color={allKeysReady ? 'teal' : 'yellow'}
              variant="light"
              size="md"
              data-testid="draft-keys-progress"
            >
              {t('srvInviteList.progress', { count: readyCount, total: totalCount })}
            </Badge>
            <Badge color="blue" variant="dot" size="sm">
              {t('srvInviteList.liveStatus')}
            </Badge>
          </Group>
        </Group>

        {/* Member list with live key status + personal invite links when available */}
        <Stack gap="xs" data-testid="draft-members-list">
          {draft.members.map((member) => {
            const token = inviteByMember.get(member.id);
            const inviteUrl = token ? buildInviteUrl(grantId, member.id, token) : null;
            const keySet = Boolean(member.pubkey);

            return (
              <Paper
                key={member.id}
                withBorder
                p="sm"
                radius="md"
                data-testid={`draft-member-row-${member.id}`}
              >
                <Stack gap="xs">
                  <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                    <Group gap="xs" wrap="wrap">
                      <Text fw={700} size="sm">
                        {member.name}
                      </Text>
                      <code className="mono">{member.id}</code>
                      {member.pubkey && (
                        <Text size="xs" c="dimmed" className="mono">
                          {shortHex(member.pubkey)}
                        </Text>
                      )}
                    </Group>
                    <Badge
                      color={keySet ? 'teal' : 'yellow'}
                      variant="light"
                      size="sm"
                      leftSection={keySet ? <CheckCircleIcon size={13} /> : <LockIcon size={12} />}
                      data-testid={`draft-member-status-${member.id}`}
                    >
                      {keySet ? t('srvInviteList.keySet') : t('srvInviteList.waiting')}
                    </Badge>
                  </Group>

                  {inviteUrl && (
                    <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                      <Text
                        size="xs"
                        c="dimmed"
                        className="mono break-all"
                        style={{ flex: '1 1 240px' }}
                        data-testid={`invite-link-url-${member.id}`}
                      >
                        {inviteUrl}
                      </Text>
                      <CopyButton value={inviteUrl} timeout={1600}>
                        {({ copied, copy }) => (
                          <Button
                            type="button"
                            size="compact-xs"
                            variant="default"
                            data-testid={`invite-link-copy-${member.id}`}
                            leftSection={copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                            onClick={copy}
                          >
                            {copied ? t('common.copied') : t('common.copy')}
                          </Button>
                        )}
                      </CopyButton>
                    </Group>
                  )}
                </Stack>
              </Paper>
            );
          })}
        </Stack>

        {/* Coordinator link & Shared grant link */}
        {coordUrl && (
          <Paper withBorder p="sm" radius="md" data-testid="coordinator-link-box">
            <Stack gap={4}>
              <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                <Text size="xs" fw={700}>
                  {t('srvInviteList.coordLinkHeading')}
                </Text>
                <CopyButton value={coordUrl} timeout={1600}>
                  {({ copied, copy }) => (
                    <Button
                      type="button"
                      size="compact-xs"
                      variant="default"
                      data-testid="copy-coord-link-btn"
                      leftSection={copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                      onClick={copy}
                    >
                      {copied ? t('common.copied') : t('common.copy')}
                    </Button>
                  )}
                </CopyButton>
              </Group>
              <Text size="xs" className="mono break-all" data-testid="coord-link-url">
                {coordUrl}
              </Text>
              <Text size="xs" c="dimmed">
                {t('srvInviteList.coordLinkHelp')}
              </Text>
            </Stack>
          </Paper>
        )}

        <Paper withBorder p="sm" radius="md">
          <Stack gap={4}>
            <Group justify="space-between" align="center" wrap="wrap" gap="xs">
              <Text size="xs" fw={700}>
                {t('srvInviteList.grantLinkHeading')}
              </Text>
              <Group gap="xs">
                <CopyButton value={grantUrl} timeout={1600}>
                  {({ copied, copy }) => (
                    <Button
                      type="button"
                      size="compact-xs"
                      variant="default"
                      data-testid="copy-grant-link-btn"
                      leftSection={copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                      onClick={copy}
                    >
                      {copied ? t('common.copied') : t('common.copy')}
                    </Button>
                  )}
                </CopyButton>
                {onOpenGrant && (
                  <Button
                    type="button"
                    size="compact-xs"
                    variant="subtle"
                    data-testid="open-grant-page-btn"
                    onClick={onOpenGrant}
                  >
                    {t('srvInviteList.openGrantLink')}
                  </Button>
                )}
              </Group>
            </Group>
            <Text size="xs" className="mono break-all">
              {grantUrl}
            </Text>
          </Stack>
        </Paper>

        {/* Draft payout preview */}
        {draft.decision && (
          <Paper withBorder p="sm" radius="md">
            <dl className="zgg-kv-grid">
              <div className="zgg-kv-row">
                <dt>{t('decision.amount')}</dt>
                <dd>
                  <strong>{formatTaz(draft.decision.amountZat)}</strong>{' '}
                  <Text component="span" size="xs" c="dimmed">
                    ({t('decision.testnetNote')})
                  </Text>
                </dd>
              </div>
              <div className="zgg-kv-row">
                <dt>{t('decision.recipient')}</dt>
                <dd className="mono break-all">{draft.decision.recipient}</dd>
              </div>
              <div className="zgg-kv-row">
                <dt>{t('decision.memo')}</dt>
                <dd>{draft.decision.memo}</dd>
              </div>
            </dl>
          </Paper>
        )}

        {activateError && (
          <Alert color="red" variant="light" role="alert" data-testid="activate-error-alert">
            <Text size="sm">{activateError}</Text>
          </Alert>
        )}

        {/* Coordinator primary activation action */}
        {coordToken && (
          <>
            <Divider />
            <Group justify="space-between" align="center" wrap="wrap" gap="sm">
              {!allKeysReady ? (
                <Text size="xs" c="dimmed" data-testid="waiting-all-keys-hint">
                  {t('srvInviteList.waitingAllKeys', { count: readyCount, total: totalCount })}
                </Text>
              ) : (
                <Text size="xs" c="teal" fw={600}>
                  {t('srvInviteList.progress', { count: readyCount, total: totalCount })}
                </Text>
              )}
              <Button
                type="button"
                size="sm"
                variant={allKeysReady ? 'filled' : 'default'}
                disabled={!allKeysReady || isActivating}
                data-testid="fix-rules-activate-btn"
                onClick={onActivate}
              >
                {isActivating ? t('srvInviteList.fixingRules') : t('srvInviteList.fixRulesBtn')}
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Card>
  );
}

/**
 * Create a grant wizard (#/create):
 * - grantId, milestoneId, threshold
 * - members (id + display name ONLY, NO keys)
 * - recusals
 * - first decision (recipient, amount in TAZ, memo)
 * -> POST /api/grants -> "Invite your committee" screen with live status & activation.
 */
export function CreateGrantPage({
  api,
  lang,
  setLang,
  t,
  dict,
  onNavigate,
  onStoreCreatedInvites,
}: {
  api: GrantApiClient;
  lang: Lang;
  setLang: (next: Lang) => void;
  t: ServerTranslate;
  dict: Dictionary;
  onNavigate: (route: AppRoute) => void;
  onStoreCreatedInvites?: (grantId: string, invites: InviteRecord[]) => void;
}) {
  const [grantId, setGrantId] = useState('');
  const [milestoneId, setMilestoneId] = useState('m1');
  const [threshold, setThreshold] = useState('2');
  const [members, setMembers] = useState<DraftMemberInput[]>([
    { id: '', name: '' },
    { id: '', name: '' },
    { id: '', name: '' },
  ]);
  const [recusals, setRecusals] = useState<DraftRecusal[]>([]);
  const [recipient, setRecipient] = useState('');
  const [amountTaz, setAmountTaz] = useState('');
  const [memo, setMemo] = useState('');
  const [formErrors, setFormErrors] = useState<ErrorDescriptor[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Post-creation state: "Invite your committee" screen
  const [createdCoordToken, setCreatedCoordToken] = useState<string | null>(null);
  const [createdInvites, setCreatedInvites] = useState<InviteRecord[] | null>(null);
  const [draftState, setDraftState] = useState<GrantStateResponse | null>(null);
  const [activating, setActivating] = useState(false);
  const [activateError, setActivateError] = useState<string | null>(null);

  const revisionRef = useRef(0);
  revisionRef.current = draftState?.revision ?? 0;

  const tazPreview = useMemo(() => {
    if (amountTaz.trim().length === 0) return null;
    return tazToZat(amountTaz);
  }, [amountTaz]);

  const memoBytes = useMemo(
    () =>
      estimatePaymentMemoBytes(
        grantId.trim() || 'grant',
        milestoneId.trim() || 'm1',
        memo
      ),
    [grantId, milestoneId, memo]
  );

  const memoPii = useMemo(() => detectMemoPii(memo, dict), [memo, dict]);

  const resolvedErrors = useMemo(
    () => formErrors.map((d) => resolveErrorDescriptor(d, dict).message),
    [formErrors, dict]
  );

  // Live poll draft state after creation so coordinator sees member keys arrive live
  useEffect(() => {
    if (!draftState || draftState.status !== 'draft') return;
    const gid = draftState.grantId;
    const unsubscribe = subscribeGrantEvents({
      api,
      grantId: gid,
      getRevision: () => revisionRef.current,
      onRevisionChanged: async () => {
        try {
          const fresh = await api.getGrant(gid);
          setDraftState(fresh);
          if (fresh.status === 'active') {
            onNavigate({ kind: 'grant', grantId: gid });
          }
        } catch {
          // ignore transient refresh failure
        }
      },
    });
    return unsubscribe;
  }, [api, draftState?.grantId, draftState?.status, onNavigate]);

  // Key registration does not bump the server revision, so also poll the draft
  // every few seconds until it is activated (members' keys then appear live).
  useEffect(() => {
    if (!draftState || draftState.status !== 'draft') return;
    const gid = draftState.grantId;
    const timer = setInterval(() => {
      api
        .getGrant(gid)
        .then((fresh) => {
          setDraftState(fresh);
          if (fresh.status === 'active') onNavigate({ kind: 'grant', grantId: gid });
        })
        .catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [api, draftState?.grantId, draftState?.status, onNavigate]);

  function handleAddMember() {
    setMembers((prev) =>
      prev.length >= MAX_GRANT_MEMBERS ? prev : [...prev, { id: '', name: '' }]
    );
  }

  function handleRemoveMember(index: number) {
    setMembers((prev) => {
      if (prev.length <= MIN_GRANT_MEMBERS) return prev;
      const removedId = prev[index]?.id.trim();
      const next = prev.filter((_, i) => i !== index);
      if (removedId) {
        setRecusals((recs) => recs.filter((r) => r.memberId.trim() !== removedId));
      }
      const parsed = Number(threshold);
      if (Number.isSafeInteger(parsed) && parsed > next.length) {
        setThreshold(String(next.length));
      }
      return next;
    });
  }

  function handleAddRecusal() {
    const firstId = members.map((m) => m.id.trim()).find((id) => id.length > 0) ?? '';
    setRecusals((prev) => [
      ...prev,
      { milestoneId: milestoneId.trim() || 'm1', memberId: firstId },
    ]);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormErrors([]);

    const validated = validateCreateDraftForm({
      grantId,
      milestoneId,
      threshold: Number(threshold),
      members,
      recusals,
      recipient,
      amountTaz,
      memo,
    });

    if (!validated.ok) {
      setFormErrors(
        validated.errors.map((raw) => {
          if (raw.startsWith('rules')) {
            return { kind: 'raw', message: formatRulesValidationError(raw, dict).message };
          }
          if (raw.startsWith('decision:')) {
            return { kind: 'decision', rawError: raw };
          }
          return { kind: 'raw', message: raw };
        })
      );
      return;
    }

    setSubmitting(true);
    try {
      const created = await api.createGrant(validated.payload);
      saveCoordinatorToken(created.grantId, created.coordinatorToken);
      onStoreCreatedInvites?.(created.grantId, created.invites);
      const initial = await api.getGrant(created.grantId);
      setCreatedCoordToken(created.coordinatorToken);
      setCreatedInvites(created.invites);
      setDraftState(initial);
    } catch (err) {
      if (err instanceof GrantApiError && err.status === 409) {
        setFormErrors([{ kind: 'i18n', key: 'srvCreate.duplicateGrant' }]);
      } else {
        setFormErrors([
          {
            kind: 'raw',
            message: err instanceof Error ? err.message : String(err),
          },
        ]);
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleActivate() {
    if (!draftState || !createdCoordToken) return;
    setActivateError(null);
    const built = buildActivationBundle(draftState.grantId, draftState.draft);
    if (!built.ok) {
      setActivateError(built.errors.join('; '));
      return;
    }
    setActivating(true);
    try {
      await api.activateGrant(draftState.grantId, createdCoordToken, built.bundle);
      onNavigate({ kind: 'grant', grantId: draftState.grantId });
    } catch (err) {
      setActivateError(err instanceof Error ? err.message : String(err));
    } finally {
      setActivating(false);
    }
  }

  return (
    <Container size={1040} py="md" px="md" className="zgg-app-container" data-testid="create-grant-page">
      <Stack gap="md">
        <ServerShellHeader
          lang={lang}
          setLang={setLang}
          t={t}
          onNavigate={onNavigate}
        />

        {draftState && createdCoordToken ? (
          <DraftKeySetupCard
            grantState={draftState}
            invites={createdInvites}
            coordToken={createdCoordToken}
            isActivating={activating}
            activateError={activateError}
            onActivate={() => {
              void handleActivate();
            }}
            onOpenGrant={() => onNavigate({ kind: 'grant', grantId: draftState.grantId })}
            t={t}
          />
        ) : (
          <Card padding="lg" withBorder radius="lg">
            <form onSubmit={handleSubmit} data-testid="server-create-grant-form">
              <Stack gap="md">
                <Stack gap={4}>
                  <Title order={2} size="h3">
                    {t('srvCreate.heading')}
                  </Title>
                  <Text size="sm" c="dimmed">
                    {t('srvCreate.subline')}
                  </Text>
                </Stack>

                <Alert
                  color="blue"
                  variant="light"
                  icon={<InfoCircleIcon size={16} />}
                  data-testid="create-no-keys-note"
                >
                  <Text size="xs">{t('srvCreate.noKeysNote')}</Text>
                </Alert>

                <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
                  <TextInput
                    size="sm"
                    label={t('wizard.grantIdLabel')}
                    placeholder={t('wizard.grantIdPlaceholder')}
                    classNames={{ input: 'mono' }}
                    data-testid="srv-create-grant-id"
                    value={grantId}
                    onChange={(e) => setGrantId(e.currentTarget.value)}
                    required
                  />
                  <TextInput
                    size="sm"
                    label={t('wizard.milestoneLabel')}
                    placeholder="m1"
                    classNames={{ input: 'mono' }}
                    data-testid="srv-create-milestone-id"
                    value={milestoneId}
                    onChange={(e) => setMilestoneId(e.currentTarget.value)}
                    required
                  />
                  <TextInput
                    size="sm"
                    type="number"
                    min={1}
                    max={members.length}
                    label={t('wizard.thresholdLabel', { max: members.length })}
                    data-testid="srv-create-threshold"
                    value={threshold}
                    onChange={(e) => setThreshold(e.currentTarget.value)}
                    required
                  />
                </SimpleGrid>

                <Divider />

                {/* Committee members: ID + display name ONLY (NO keys) */}
                <Stack gap="xs">
                  <Group justify="space-between" align="center" wrap="wrap">
                    <Text fw={700} size="sm">
                      {t('srvCreate.membersHeading')}
                    </Text>
                    <Button
                      type="button"
                      size="xs"
                      variant="default"
                      disabled={members.length >= MAX_GRANT_MEMBERS}
                      data-testid="srv-add-member-btn"
                      onClick={handleAddMember}
                    >
                      {t('wizard.addMember')}
                    </Button>
                  </Group>

                  {members.map((member, idx) => (
                    <Group key={idx} align="flex-end" gap="xs" wrap="wrap">
                      <TextInput
                        size="xs"
                        style={{ flex: '1 1 160px' }}
                        label={t('wizard.memberId')}
                        placeholder={`member-${idx + 1}`}
                        classNames={{ input: 'mono' }}
                        data-testid={`srv-member-id-${idx}`}
                        value={member.id}
                        onChange={(e) => {
                          const val = e.currentTarget.value;
                          setMembers((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, id: val } : row))
                          );
                        }}
                        required
                      />
                      <TextInput
                        size="xs"
                        style={{ flex: '2 1 220px' }}
                        label={t('wizard.displayName')}
                        placeholder={t('wizard.displayNamePlaceholder')}
                        data-testid={`srv-member-name-${idx}`}
                        value={member.name}
                        onChange={(e) => {
                          const val = e.currentTarget.value;
                          setMembers((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, name: val } : row))
                          );
                        }}
                        required
                      />
                      <Button
                        type="button"
                        size="xs"
                        variant="subtle"
                        color="red"
                        disabled={members.length <= MIN_GRANT_MEMBERS}
                        onClick={() => handleRemoveMember(idx)}
                      >
                        {t('common.remove')}
                      </Button>
                    </Group>
                  ))}
                </Stack>

                <Divider />

                {/* Optional recusals */}
                <Stack gap="xs">
                  <Group justify="space-between" align="center" wrap="wrap">
                    <Text fw={700} size="sm">
                      {t('wizard.recusalsHeading')}
                    </Text>
                    <Button
                      type="button"
                      size="xs"
                      variant="default"
                      data-testid="srv-add-recusal-btn"
                      onClick={handleAddRecusal}
                    >
                      {t('wizard.addRecusal')}
                    </Button>
                  </Group>
                  {recusals.length === 0 ? (
                    <Text size="xs" c="dimmed">
                      {t('wizard.noRecusals')}
                    </Text>
                  ) : (
                    recusals.map((rec, idx) => (
                      <Group key={idx} align="flex-end" gap="xs" wrap="wrap">
                        <TextInput
                          size="xs"
                          style={{ flex: '1 1 150px' }}
                          label={t('newDecision.milestoneLabel')}
                          classNames={{ input: 'mono' }}
                          value={rec.milestoneId}
                          onChange={(e) => {
                            const val = e.currentTarget.value;
                            setRecusals((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, milestoneId: val } : r))
                            );
                          }}
                        />
                        <TextInput
                          size="xs"
                          style={{ flex: '1 1 150px' }}
                          label={t('wizard.recusedMemberLabel')}
                          classNames={{ input: 'mono' }}
                          value={rec.memberId}
                          onChange={(e) => {
                            const val = e.currentTarget.value;
                            setRecusals((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, memberId: val } : r))
                            );
                          }}
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="subtle"
                          color="red"
                          onClick={() =>
                            setRecusals((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          {t('common.remove')}
                        </Button>
                      </Group>
                    ))
                  )}
                </Stack>

                <Divider />

                {/* First payout decision */}
                <Stack gap="sm">
                  <Group justify="space-between" align="center" wrap="wrap">
                    <Text fw={700} size="sm">
                      {t('srvCreate.firstDecisionHeading')}
                    </Text>
                    <Badge color="blue" variant="light" size="sm">
                      {t('newDecision.testnetUaPill')}
                    </Badge>
                  </Group>

                  <TextInput
                    size="sm"
                    label={t('newDecision.recipientLabel')}
                    placeholder={t('newDecision.recipientPlaceholder')}
                    classNames={{ input: 'mono' }}
                    data-testid="srv-create-recipient"
                    value={recipient}
                    onChange={(e) => setRecipient(e.currentTarget.value)}
                    required
                  />

                  <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                    <TextInput
                      size="sm"
                      label={t('newDecision.amountLabel')}
                      placeholder={t('newDecision.amountPlaceholder')}
                      classNames={{ input: 'mono' }}
                      data-testid="srv-create-amount"
                      value={amountTaz}
                      onChange={(e) => setAmountTaz(e.currentTarget.value)}
                      error={
                        tazPreview && !tazPreview.ok
                          ? formatTazError(tazPreview.error, dict).message
                          : undefined
                      }
                      required
                    />
                    <TextInput
                      size="sm"
                      label={t('newDecision.memoLabel', {
                        bytes: memoBytes,
                        max: MAX_MEMO_BYTES,
                      })}
                      placeholder={t('newDecision.memoPlaceholder')}
                      data-testid="srv-create-memo"
                      value={memo}
                      onChange={(e) => setMemo(e.currentTarget.value)}
                      error={
                        memoBytes > MAX_MEMO_BYTES
                          ? `${memoBytes} / ${MAX_MEMO_BYTES}`
                          : undefined
                      }
                    />
                  </SimpleGrid>

                  {memoPii.hasWarning && memoPii.message && (
                    <Alert
                      color="yellow"
                      variant="light"
                      role="status"
                      title={t('newDecision.piiTitle')}
                    >
                      <Text size="sm">{memoPii.message}</Text>
                    </Alert>
                  )}
                </Stack>

                {resolvedErrors.length > 0 && (
                  <Alert color="red" variant="light" role="alert" data-testid="srv-create-errors">
                    <Stack gap={4}>
                      {resolvedErrors.map((err, i) => (
                        <Text key={i} size="sm">
                          {err}
                        </Text>
                      ))}
                    </Stack>
                  </Alert>
                )}

                <Group justify="flex-end" gap="xs">
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    onClick={() => onNavigate({ kind: 'landing' })}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button
                    type="submit"
                    variant="filled"
                    size="sm"
                    disabled={submitting}
                    data-testid="srv-create-submit"
                  >
                    {submitting ? t('srvCreate.submitting') : t('srvCreate.submit')}
                  </Button>
                </Group>
              </Stack>
            </form>
          </Card>
        )}
      </Stack>
    </Container>
  );
}

/**
 * Invite link page (#/g/<id>/invite/<member>/<token>):
 * "You are invited to the <grant> committee as <name>" -> Create my key
 * (reusing committee-keys logic: download key file, optional remember) -> POST pubkey ->
 * "Done. You will sign here: <grant link>".
 */
export function InvitePage({
  grantId,
  memberId,
  inviteToken,
  api,
  initialGrantState,
  loadedKey,
  rememberKey,
  onSetLoadedKey,
  onToggleRememberKey,
  lang,
  setLang,
  t,
  onNavigate,
}: {
  grantId: string;
  memberId: string;
  inviteToken: string;
  api: GrantApiClient;
  initialGrantState?: GrantStateResponse | null;
  loadedKey: CommitteeKeyFile | null;
  rememberKey: boolean;
  onSetLoadedKey: (key: CommitteeKeyFile) => void;
  onToggleRememberKey: (checked: boolean) => void;
  lang: Lang;
  setLang: (next: Lang) => void;
  t: ServerTranslate;
  onNavigate: (route: AppRoute) => void;
}) {
  const [grantState, setGrantState] = useState<GrantStateResponse | null>(
    initialGrantState ?? null
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(!initialGrantState);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [localKey, setLocalKey] = useState<CommitteeKeyFile | null>(() =>
    loadedKey && loadedKey.memberId === memberId ? loadedKey : null
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialGrantState) return;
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
            ? t('srvInvite.notFound')
            : err instanceof Error
              ? err.message
              : String(err)
        );
        setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [api, grantId, initialGrantState, t]);

  const memberSlot = grantState?.draft.members.find((m) => m.id === memberId) ?? null;
  const memberDisplayName = memberSlot?.name ?? memberId;
  const grantUrl = buildGrantUrl(grantId);
  const alreadyRegisteredOnServer = Boolean(memberSlot?.pubkey);
  const grantAlreadyActive = grantState?.status === 'active';

  const registerPubkey = useCallback(
    async (key: CommitteeKeyFile) => {
      setSubmitting(true);
      setSubmitError(null);
      try {
        await api.submitMemberPubkey(grantId, memberId, inviteToken, key.pubkey);
        setDone(true);
      } catch (err) {
        if (err instanceof GrantApiError && err.status === 403) {
          setSubmitError(t('srvInvite.badToken'));
        } else {
          setSubmitError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setSubmitting(false);
      }
    },
    [api, grantId, memberId, inviteToken, t]
  );

  function handleCreateMyKey() {
    setSubmitError(null);
    const created = generateCommitteeKey(memberId);
    if (!created.ok) {
      setSubmitError(
        created.code === 'crypto-unavailable'
          ? t('myKey.cryptoUnavailable')
          : t('myKey.invalidMemberId')
      );
      return;
    }
    setLocalKey(created.key);
    onSetLoadedKey(created.key);
    triggerJsonDownload(created.filename, serializeCommitteeKeyFile(created.key));
    void registerPubkey(created.key);
  }

  async function handleLoadKeyFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSubmitError(null);
    let buffer: ArrayBuffer;
    try {
      buffer = await file.arrayBuffer();
    } catch {
      setSubmitError(t('myKey.loadReadFailed'));
      return;
    }
    const decoded = decodeUtf8Strict(buffer);
    if (!decoded.ok) {
      setSubmitError(t('myKey.loadInvalidUtf8'));
      return;
    }
    const parsed = parseCommitteeKeyFileText(decoded.text);
    if (!parsed.ok) {
      setSubmitError(t('myKey.loadInvalidJson'));
      return;
    }
    if (parsed.key.memberId !== memberId) {
      setSubmitError(
        t('srvInvite.wrongMemberFile', {
          actual: parsed.key.memberId,
          expected: memberId,
        })
      );
      return;
    }
    setLocalKey(parsed.key);
    onSetLoadedKey(parsed.key);
    await registerPubkey(parsed.key);
  }

  const filename = localKey ? committeeKeyFilename(localKey.memberId) : committeeKeyFilename(memberId);

  return (
    <Container size={900} py="md" px="md" className="zgg-app-container" data-testid="invite-page">
      <Stack gap="md">
        <ServerShellHeader lang={lang} setLang={setLang} t={t} onNavigate={onNavigate} />

        {loading ? (
          <Card padding="lg" withBorder radius="lg">
            <Text size="sm" c="dimmed">
              {t('srvGrant.loading', { grant: grantId })}
            </Text>
          </Card>
        ) : loadError ? (
          <Alert color="red" variant="light" role="alert" data-testid="invite-load-error">
            <Text size="sm">{loadError}</Text>
          </Alert>
        ) : (
          <Card padding="lg" withBorder radius="lg">
            <Stack gap="md">
              <Stack gap={4}>
                <Title order={2} size="h3" data-testid="invite-heading">
                  {t('srvInvite.heading', { grant: grantId, name: memberDisplayName })}
                </Title>
                <Text size="sm" c="dimmed">
                  {t('srvInvite.subline')}
                </Text>
              </Stack>

              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                hidden
                data-testid="invite-load-key-input"
                onChange={(e) => {
                  void handleLoadKeyFile(e);
                }}
              />

              {done || grantAlreadyActive || alreadyRegisteredOnServer ? (
                <Stack gap="md" data-testid="invite-done-card">
                  <Alert
                    color="teal"
                    variant="light"
                    icon={<CheckCircleIcon size={18} />}
                    title={
                      done
                        ? t('srvInvite.doneTitle')
                        : grantAlreadyActive
                          ? t('srvInvite.alreadyActive')
                          : t('srvInvite.alreadyRegistered', { grant: grantId })
                    }
                  >
                    <Stack gap="xs">
                      <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                        <a
                          href={grantUrl}
                          className="mono break-all"
                          data-testid="invite-grant-link"
                          onClick={(e) => {
                            e.preventDefault();
                            onNavigate({ kind: 'grant', grantId });
                          }}
                        >
                          {grantUrl}
                        </a>
                        <CopyButton value={grantUrl} timeout={1600}>
                          {({ copied, copy }) => (
                            <Button
                              type="button"
                              size="compact-xs"
                              variant="default"
                              leftSection={copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                              onClick={copy}
                            >
                              {copied ? t('common.copied') : t('common.copy')}
                            </Button>
                          )}
                        </CopyButton>
                      </Group>
                      <Text size="xs" c="dimmed">
                        {t('srvInvite.doneHint')}
                      </Text>
                    </Stack>
                  </Alert>

                  {localKey && (
                    <Stack gap="sm">
                      <Alert
                        color="yellow"
                        variant="light"
                        icon={<LockIcon size={15} />}
                        title={t('myKey.fileLabel', { filename })}
                      >
                        <Text size="xs">{t('myKey.privateWarning')}</Text>
                      </Alert>
                      <Group gap="xs" wrap="wrap">
                        <Button
                          type="button"
                          size="xs"
                          variant="default"
                          data-testid="invite-download-key-btn"
                          onClick={() =>
                            triggerJsonDownload(filename, serializeCommitteeKeyFile(localKey))
                          }
                        >
                          {t('myKey.downloadButton')} ({filename})
                        </Button>
                        <Badge color="teal" variant="light" size="sm">
                          {t('myKey.signedInAs', {
                            id: localKey.memberId,
                            short: formatKeyShortId(localKey.pubkey),
                          })}
                        </Badge>
                      </Group>
                      <Checkbox
                        size="xs"
                        data-testid="invite-remember-checkbox"
                        checked={rememberKey}
                        onChange={(e) => onToggleRememberKey(e.currentTarget.checked)}
                        label={t('myKey.rememberCheckbox')}
                        description={t('myKey.rememberHint')}
                      />
                    </Stack>
                  )}

                  <Group>
                    <Button
                      type="button"
                      size="sm"
                      variant="filled"
                      data-testid="invite-open-grant-btn"
                      onClick={() => onNavigate({ kind: 'grant', grantId })}
                    >
                      {t('srvInvite.openGrantBtn')}
                    </Button>
                  </Group>
                </Stack>
              ) : (
                <Stack gap="md">
                  <Checkbox
                    size="xs"
                    data-testid="invite-remember-checkbox"
                    checked={rememberKey}
                    onChange={(e) => onToggleRememberKey(e.currentTarget.checked)}
                    label={t('myKey.rememberCheckbox')}
                    description={t('myKey.rememberHint')}
                  />

                  <Group gap="xs" wrap="wrap">
                    <Button
                      type="button"
                      size="md"
                      variant="filled"
                      disabled={submitting}
                      data-testid="invite-create-key-btn"
                      onClick={handleCreateMyKey}
                    >
                      {submitting
                        ? t('srvInvite.submitting')
                        : t('srvInvite.createAndRegister')}
                    </Button>
                    <Button
                      type="button"
                      size="md"
                      variant="default"
                      disabled={submitting}
                      data-testid="invite-load-key-btn"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {t('srvInvite.loadExisting')}
                    </Button>
                  </Group>

                  {localKey && submitError && (
                    <Box>
                      <Button
                        type="button"
                        size="xs"
                        variant="light"
                        disabled={submitting}
                        onClick={() => {
                          void registerPubkey(localKey);
                        }}
                      >
                        {t('srvInvite.retryRegister')}
                      </Button>
                    </Box>
                  )}

                  {submitError && (
                    <Alert
                      color="red"
                      variant="light"
                      role="alert"
                      icon={<AlertTriangleIcon size={16} />}
                      data-testid="invite-submit-error"
                    >
                      <Text size="sm">{submitError}</Text>
                    </Alert>
                  )}
                </Stack>
              )}
            </Stack>
          </Card>
        )}
      </Stack>
    </Container>
  );
}
