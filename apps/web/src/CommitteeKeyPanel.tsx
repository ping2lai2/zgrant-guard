import { useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  CopyButton,
  Divider,
  Group,
  Paper,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import type { Rules } from './core.ts';
import type { Dictionary, Key } from './i18n/en.ts';
import type { I18nArgs } from './i18n/index.ts';
import { verifyOwnKeyMatchesMember } from './grant-flow.ts';
import { formatOwnKeyInspectionError } from './ux-errors.ts';
import type { ReadableError } from './ux-errors.ts';
import {
  committeeKeyFilename,
  formatKeyShortId,
} from './committee-keys.ts';
import type { CommitteeKeyFile } from './committee-keys.ts';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CheckIcon,
  CopyIcon,
  LockIcon,
} from './Icons.tsx';

type TranslateFn = (key: Key, args?: I18nArgs) => string;

export interface CommitteeKeyPanelProps {
  loadedKey: CommitteeKeyFile | null;
  justCreated: boolean;
  rememberOnDevice: boolean;
  currentRules: Rules;
  isRulesPending: boolean;
  canEndorseRules: boolean;
  canApprove: boolean;
  alreadyEndorsed: boolean;
  alreadyApproved: boolean;
  signDisabledReason: string | null;
  endorseDisabledReason: string | null;
  isDemoMode: boolean;
  highlightCreateWhenEmpty?: boolean;
  panelError: ReadableError | null;
  panelSuccess: {
    title: string;
    detail: string;
    memberId: string;
  } | null;
  onCreateKey: (memberId: string) => void;
  onLoadKeyFile: (file: File) => void;
  onLoadPastedKey: (rawText: string) => boolean;
  onDownloadKey: () => void;
  onToggleRemember: (checked: boolean) => void;
  onForgetKey: () => void;
  onOneClickSign: () => void;
  t: TranslateFn;
  dict: Dictionary;
}

/**
 * Prominent "My committee key" panel in the Committee tab.
 *
 * Security invariants:
 * - NEVER renders `loadedKey.secretKey` anywhere in the DOM, text, attributes, or URLs.
 * - Download is triggered via a transient Blob created only on button click in the parent.
 * - Default persistence is OFF (in-memory only); "Remember on this device" writes only
 *   to its dedicated key (`zgg:committee-key:v1`), never to journal keys (`zgg:v1`).
 */
export function CommitteeKeyPanel({
  loadedKey,
  justCreated,
  rememberOnDevice,
  currentRules,
  isRulesPending,
  canEndorseRules,
  canApprove,
  alreadyEndorsed,
  alreadyApproved,
  signDisabledReason,
  endorseDisabledReason,
  isDemoMode,
  highlightCreateWhenEmpty,
  panelError,
  panelSuccess,
  onCreateKey,
  onLoadKeyFile,
  onLoadPastedKey,
  onDownloadKey,
  onToggleRemember,
  onForgetKey,
  onOneClickSign,
  t,
  dict,
}: CommitteeKeyPanelProps) {
  const [memberIdDraft, setMemberIdDraft] = useState('');
  const [showPasteFallback, setShowPasteFallback] = useState(false);
  const [pasteDraft, setPasteDraft] = useState('');
  const keyFileInputRef = useRef<HTMLInputElement | null>(null);

  const keyMatch = loadedKey
    ? verifyOwnKeyMatchesMember({
        memberId: loadedKey.memberId,
        derivedPubkey: loadedKey.pubkey,
        currentRules,
      })
    : null;

  // In demo mode every rule uses public DEMO fixture keys, so a locally created
  // (or otherwise non-matching) key is expected and normal — explain it once,
  // calmly, instead of repeating the "key does not match" inspection errors.
  const demoKeyNotice = isDemoMode && Boolean(loadedKey && keyMatch && !keyMatch.ok);

  const canOneClickAction = Boolean(
    loadedKey &&
      keyMatch?.ok &&
      (isRulesPending ? canEndorseRules && !alreadyEndorsed : canApprove && !alreadyApproved)
  );

  const oneClickDisabledReason = !loadedKey
    ? null
    : demoKeyNotice
      ? null
      : keyMatch && !keyMatch.ok
        ? formatOwnKeyInspectionError(keyMatch.code, keyMatch.reason, dict).message
        : isRulesPending
          ? alreadyEndorsed
            ? t('myKey.alreadyEndorsed', { id: loadedKey.memberId })
            : !canEndorseRules
              ? endorseDisabledReason
              : null
          : alreadyApproved
            ? t('myKey.alreadyApproved', { id: loadedKey.memberId })
            : !canApprove
              ? signDisabledReason
              : null;

  function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    onCreateKey(memberIdDraft);
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    onLoadKeyFile(file);
  }

  function handlePasteSubmit(e: FormEvent) {
    e.preventDefault();
    const ok = onLoadPastedKey(pasteDraft);
    // Always clear the draft input after attempting to load so secret text never lingers in DOM.
    setPasteDraft('');
    if (ok) {
      setShowPasteFallback(false);
    }
  }

  const filename = loadedKey ? committeeKeyFilename(loadedKey.memberId) : '';

  return (
    <Paper
      withBorder
      p="md"
      radius="md"
      data-testid="my-committee-key-panel"
    >
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
          <Stack gap={2} style={{ flex: '1 1 220px', minWidth: 0 }}>
            <Group gap="xs" wrap="wrap">
              <Title order={3} size="h5">
                {t('myKey.title')}
              </Title>
              {loadedKey ? (
                <Badge
                  color={rememberOnDevice ? 'blue' : 'yellow'}
                  variant="light"
                  size="sm"
                  data-testid="my-key-persistence-badge"
                >
                  {rememberOnDevice ? t('myKey.badgeRemembered') : t('myKey.badgeInMemory')}
                </Badge>
              ) : (
                <Badge color="gray" variant="light" size="sm" data-testid="my-key-persistence-badge">
                  {t('myKey.badgeNone')}
                </Badge>
              )}
            </Group>
            <Text size="xs" c="dimmed">
              {t('myKey.subtitle')}
            </Text>
          </Stack>
        </Group>

        {/* Hidden file picker for loading .zgg-key.json without pasting secrets */}
        <input
          ref={keyFileInputRef}
          type="file"
          accept=".json,application/json"
          hidden
          data-testid="load-key-file-input"
          onChange={handleFileChange}
        />

        {!loadedKey ? (
          <Stack gap="sm">
            <form onSubmit={handleCreateSubmit} data-testid="create-committee-key-form">
              <Group align="flex-end" gap="xs" wrap="wrap">
                <TextInput
                  size="xs"
                  style={{ flex: '1 1 180px' }}
                  label={t('myKey.memberIdLabel')}
                  placeholder={t('myKey.memberIdPlaceholder')}
                  classNames={{ input: 'mono' }}
                  data-testid="create-key-member-id"
                  value={memberIdDraft}
                  onChange={(e) => setMemberIdDraft(e.currentTarget.value)}
                />
                <Button
                  type="submit"
                  size="xs"
                  variant={(highlightCreateWhenEmpty ?? !isDemoMode) ? 'filled' : 'default'}
                  data-testid="create-key-submit"
                >
                  {t('myKey.createButton')}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  data-testid="load-key-file-btn"
                  onClick={() => keyFileInputRef.current?.click()}
                >
                  {t('myKey.loadFileButton')}
                </Button>
              </Group>
            </form>

            <Group gap="xs" wrap="wrap">
              <Button
                type="button"
                variant="subtle"
                size="compact-xs"
                data-testid="paste-key-fallback-toggle"
                onClick={() => setShowPasteFallback((prev) => !prev)}
              >
                {t('myKey.pasteFallbackToggle')}
              </Button>
            </Group>

            {showPasteFallback && (
              <form
                onSubmit={handlePasteSubmit}
                data-testid="paste-key-fallback-form"
                autoComplete="off"
              >
                <Group align="flex-end" gap="xs" wrap="wrap">
                  <TextInput
                    type="password"
                    name="zgg-committee-key-paste"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    size="xs"
                    style={{ flex: '1 1 240px' }}
                    label={t('myKey.pasteFallbackLabel')}
                    placeholder={t('advanced.jsonPlaceholder')}
                    classNames={{ input: 'mono' }}
                    data-testid="paste-key-fallback-input"
                    value={pasteDraft}
                    onChange={(e) => setPasteDraft(e.currentTarget.value)}
                  />
                  <Button
                    type="submit"
                    size="xs"
                    variant="default"
                    data-testid="paste-key-fallback-submit"
                    disabled={pasteDraft.trim().length === 0}
                  >
                    {t('myKey.pasteFallbackLoad')}
                  </Button>
                </Group>
              </form>
            )}
          </Stack>
        ) : (
          <Stack gap="sm">
            {/* Signed-in identity header */}
            <Alert
              color={keyMatch?.ok ? 'teal' : 'yellow'}
              variant="light"
              icon={keyMatch?.ok ? <CheckCircleIcon size={16} /> : <AlertTriangleIcon size={16} />}
              data-testid="my-key-signed-in"
              title={t('myKey.signedInAs', {
                id: loadedKey.memberId,
                short: formatKeyShortId(loadedKey.pubkey),
              })}
            >
              {keyMatch?.ok ? (
                <Text size="xs">
                  {t('myKey.registeredMatch', { name: keyMatch.member.name })}
                </Text>
              ) : (
                <Stack gap={4} data-testid="my-key-mismatch-alert">
                  {demoKeyNotice ? (
                    <Text size="xs">{t('myKey.demoNotInGrant')}</Text>
                  ) : (
                    <>
                      <Text size="xs">
                        {keyMatch
                          ? formatOwnKeyInspectionError(keyMatch.code, keyMatch.reason, dict)
                              .message
                          : ''}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {t('myKey.notRegisteredWarning', { id: loadedKey.memberId })}
                      </Text>
                    </>
                  )}
                </Stack>
              )}
            </Alert>

            {/* One-click Endorse / Approve action */}
            <Group gap="xs" wrap="wrap" align="center">
              <Button
                type="button"
                size="sm"
                variant={canOneClickAction ? 'filled' : 'default'}
                className="zgg-mobile-full"
                data-testid="my-key-action-btn"
                disabled={!canOneClickAction}
                title={oneClickDisabledReason ?? undefined}
                onClick={onOneClickSign}
              >
                {isRulesPending
                  ? t('myKey.endorseRulesAs', { id: loadedKey.memberId })
                  : t('myKey.approveDecisionAs', { id: loadedKey.memberId })}
              </Button>

              <Button
                type="button"
                size="xs"
                variant={justCreated ? 'filled' : 'default'}
                color={justCreated ? 'blue' : undefined}
                data-testid="download-key-file-btn"
                onClick={onDownloadKey}
              >
                {t('myKey.downloadButton')} ({filename})
              </Button>

              <Button
                type="button"
                size="xs"
                variant="default"
                data-testid="load-key-file-btn"
                onClick={() => keyFileInputRef.current?.click()}
              >
                {t('myKey.loadAnotherButton')}
              </Button>

              <Button
                type="button"
                size="xs"
                variant="light"
                color="red"
                data-testid="my-key-forget-btn"
                onClick={onForgetKey}
              >
                {t('myKey.forgetButton')}
              </Button>
            </Group>

            {oneClickDisabledReason && (
              <Text size="xs" c="dimmed" data-testid="my-key-action-reason">
                {oneClickDisabledReason}
              </Text>
            )}

            {/* Private file warning (always shown alongside file name; secretKey is NEVER rendered) */}
            <Alert
              color={justCreated ? 'yellow' : 'gray'}
              variant="light"
              icon={<LockIcon size={15} />}
              data-testid="my-key-private-warning"
              title={t('myKey.fileLabel', { filename })}
            >
              <Text size="xs">{t('myKey.privateWarning')}</Text>
            </Alert>

            {/* Public key display + Copy button */}
            <Paper withBorder p="xs" radius="sm" data-testid="my-key-pubkey-box">
              <Stack gap={4}>
                <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                  <Text size="xs" fw={600}>
                    {t('myKey.pubkeyLabel')}
                  </Text>
                  <CopyButton value={loadedKey.pubkey} timeout={1600}>
                    {({ copied, copy }) => (
                      <Button
                        type="button"
                        variant="default"
                        size="compact-xs"
                        data-testid="my-key-copy-pubkey-btn"
                        leftSection={copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                        onClick={copy}
                      >
                        {copied ? t('common.copied') : t('common.copy')}
                      </Button>
                    )}
                  </CopyButton>
                </Group>
                <code
                  className="mono break-all"
                  style={{ fontSize: '0.78rem' }}
                  data-testid="my-key-pubkey-value"
                >
                  {loadedKey.pubkey}
                </code>
                <Text size="xs" c="dimmed" data-testid="my-key-send-only-pubkey">
                  {t('myKey.sendOnlyPubkey')}
                </Text>
              </Stack>
            </Paper>

            <Divider />

            {/* Optional Remember on this device (off by default, dedicated storage key) */}
            <Checkbox
              size="xs"
              data-testid="remember-key-checkbox"
              checked={rememberOnDevice}
              onChange={(e) => onToggleRemember(e.currentTarget.checked)}
              label={t('myKey.rememberCheckbox')}
              description={t('myKey.rememberHint')}
            />
          </Stack>
        )}

        {panelError && (
          <Alert color="red" variant="light" role="alert" data-testid="my-key-error">
            <Text size="sm">{panelError.message}</Text>
            {panelError.technical && (
              <Text size="xs" c="dimmed" className="mono break-all">
                {panelError.technical}
              </Text>
            )}
          </Alert>
        )}

        {panelSuccess && (
          <Alert color="teal" variant="light" role="status" data-testid="my-key-success">
            <Stack gap={2}>
              <Text fw={700} size="sm">
                {panelSuccess.title} (<code className="mono">{panelSuccess.memberId}</code>)
              </Text>
              <Text size="xs" c="dimmed">
                {panelSuccess.detail}
              </Text>
            </Stack>
          </Alert>
        )}
      </Stack>
    </Paper>
  );
}
