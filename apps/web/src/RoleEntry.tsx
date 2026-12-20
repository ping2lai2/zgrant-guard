import {
  Badge,
  Button,
  Card,
  Group,
  Menu,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  ThemeIcon,
  Title,
  UnstyledButton,
} from '@mantine/core';
import type { PayoutStatus } from './core.ts';
import type { Key } from './i18n/en.ts';
import type { I18nArgs } from './i18n/index.ts';
import type { EntryRole } from './ui-prefs.ts';
import type { ShareTarget } from './share-link.ts';
import {
  ArrowRightIcon,
  AuditorIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  CommitteeIcon,
  LockIcon,
  PlayIcon,
  ShieldIcon,
  SlidersIcon,
  TreasurerIcon,
} from './Icons.tsx';

type TranslateFn = (key: Key, args?: I18nArgs) => string;

export type ChecklistStepState = 'done' | 'next' | 'locked' | 'skipped';

export interface RoleChecklistItem {
  id: string;
  label: string;
  state: ChecklistStepState;
}

export interface RoleChecklistContext {
  status?: PayoutStatus;
  isDemoMode: boolean;
  needsFirstDecision: boolean;
  isRulesPending: boolean;
  endorsedCount: number;
  hasLoadedKey: boolean;
  loadedMemberId: string | null;
  loadedKeyMatchesGrant: boolean;
  memberAlreadyEndorsed: boolean;
  memberAlreadyApproved: boolean;
  memberIsRecused: boolean;
  memoMatches: boolean;
}

export function buildRoleChecklist(
  role: EntryRole,
  ctx: RoleChecklistContext,
  t: TranslateFn
): RoleChecklistItem[] {
  const isApprovedOrLater =
    ctx.status === 'approved' ||
    ctx.status === 'request-open' ||
    ctx.status === 'sent-claimed' ||
    ctx.status === 'closed';
  const isRequestOrLater =
    ctx.status === 'request-open' ||
    ctx.status === 'sent-claimed' ||
    ctx.status === 'closed';
  const isSentOrClosed = ctx.status === 'sent-claimed' || ctx.status === 'closed';
  const isClosed = ctx.status === 'closed';

  switch (role) {
    case 'demo':
      return [
        {
          id: 'demo-1',
          label: t('checklist.demo.1'),
          state: isApprovedOrLater ? 'done' : 'next',
        },
        {
          id: 'demo-2',
          label: t('checklist.demo.2'),
          state: isSentOrClosed ? 'done' : isApprovedOrLater ? 'next' : 'locked',
        },
        {
          id: 'demo-3',
          // M4: closing only records the 'closed' journal entry; the export and
          // wallet-memo check in this step are not journaled, so the step stays
          // an instruction ("Next") instead of claiming Done.
          label: t('checklist.demo.3'),
          state: isSentOrClosed ? 'next' : 'locked',
        },
      ];

    case 'coordinator': {
      const hasRealGrant = !ctx.isDemoMode;
      const hasFirstDecision = hasRealGrant && !ctx.needsFirstDecision;
      const sharedOrProgressed =
        hasFirstDecision && (ctx.endorsedCount > 0 || !ctx.isRulesPending);
      return [
        {
          id: 'coord-1',
          label: t('checklist.coordinator.1'),
          state: hasRealGrant ? 'done' : 'next',
        },
        {
          id: 'coord-2',
          label: t('checklist.coordinator.2'),
          state: hasFirstDecision ? 'done' : hasRealGrant ? 'next' : 'locked',
        },
        {
          id: 'coord-3',
          label: t('checklist.coordinator.3'),
          state: sharedOrProgressed ? 'done' : hasFirstDecision ? 'next' : 'locked',
        },
        {
          id: 'coord-4',
          label: t('checklist.coordinator.4'),
          state: isApprovedOrLater ? 'done' : hasFirstDecision ? 'next' : 'locked',
        },
      ];
    }

    case 'member': {
      const memberLabel = ctx.loadedMemberId ?? t('entry.memberFallbackName');
      const step1Done = ctx.hasLoadedKey;
      const step2Done = ctx.loadedKeyMatchesGrant || !ctx.isDemoMode;
      // M4: Done comes ONLY from this member's own journal records.
      const step3Done = step2Done && ctx.memberAlreadyEndorsed;
      const step4Done = ctx.memberAlreadyApproved;
      // Core still allows 'approve' while status is voting or approved.
      const canStillApprove =
        step2Done && !ctx.isRulesPending && (ctx.status === 'voting' || ctx.status === 'approved');
      // Once the flow moved past signing (approve no longer allowed), a missing
      // own signature means the step was skipped, not done.
      const pastSigning =
        ctx.status === 'request-open' ||
        ctx.status === 'sent-claimed' ||
        ctx.status === 'closed';
      return [
        {
          id: 'member-1',
          label: t('checklist.member.1'),
          state: step1Done ? 'done' : 'next',
        },
        {
          id: 'member-2',
          label: t('checklist.member.2'),
          state: step2Done ? 'done' : step1Done ? 'next' : 'locked',
        },
        {
          id: 'member-3',
          label: t('checklist.member.3', { member: memberLabel }),
          state: step3Done
            ? 'done'
            : step2Done && !ctx.isRulesPending
              ? 'skipped'
              : step1Done && ctx.loadedKeyMatchesGrant && ctx.isRulesPending
                ? 'next'
                : 'locked',
        },
        {
          id: 'member-4',
          label: t('checklist.member.4', { member: memberLabel }),
          state: step4Done
            ? 'done'
            : ctx.memberIsRecused || pastSigning
              ? 'skipped'
              : canStillApprove
                ? 'next'
                : 'locked',
        },
      ];
    }

    case 'treasurer':
      return [
        {
          id: 'treasurer-1',
          label: t('checklist.treasurer.1'),
          state: isApprovedOrLater ? 'done' : 'next',
        },
        {
          id: 'treasurer-2',
          // M4: the wallet send happens outside the app and is never journaled —
          // it stays an instruction ("Next") and becomes "Skipped" once the flow
          // moves past the open request.
          label: t('checklist.treasurer.2'),
          state: isSentOrClosed
            ? 'skipped'
            : ctx.status === 'approved' || ctx.status === 'request-open'
              ? 'next'
              : 'locked',
        },
        {
          id: 'treasurer-3',
          // M4: the txid record and close are journaled, but the export in this
          // step is not — the step stays the next instruction instead of Done.
          label: t('checklist.treasurer.3'),
          state: isRequestOrLater ? 'next' : 'locked',
        },
      ];

    case 'auditor':
      return [
        {
          id: 'auditor-1',
          label: t('checklist.auditor.1'),
          state: !ctx.isDemoMode || isClosed ? 'done' : 'next',
        },
        {
          id: 'auditor-2',
          label: t('checklist.auditor.2'),
          state: ctx.memoMatches ? 'done' : 'next',
        },
        {
          id: 'auditor-3',
          // M4: offline CLI verification is external and never journaled — this
          // step stays an instruction and is never auto-marked Done.
          label: t('checklist.auditor.3'),
          state: 'next',
        },
      ];
  }
}

function entryRoleTitleKey(role: EntryRole): Key {
  switch (role) {
    case 'demo':
      return 'entry.demoTitle';
    case 'coordinator':
      return 'entry.coordinatorTitle';
    case 'member':
      return 'entry.memberTitle';
    case 'treasurer':
      return 'entry.treasurerTitle';
    case 'auditor':
      return 'entry.auditorTitle';
  }
}

export interface RoleEntryChooserProps {
  selectedRole: EntryRole | null;
  onSelectRole: (role: EntryRole) => void;
  t: TranslateFn;
}

export function RoleEntryChooser({
  selectedRole,
  onSelectRole,
  t,
}: RoleEntryChooserProps) {
  const choices: Array<{
    role: EntryRole;
    title: string;
    desc: string;
    color: string;
    icon: React.ReactNode;
  }> = [
    {
      role: 'demo',
      title: t('entry.demoTitle'),
      desc: t('entry.demoDesc'),
      color: 'zcash',
      icon: <PlayIcon size={20} />,
    },
    {
      role: 'coordinator',
      title: t('entry.coordinatorTitle'),
      desc: t('entry.coordinatorDesc'),
      color: 'blue',
      icon: <SlidersIcon size={20} />,
    },
    {
      role: 'member',
      title: t('entry.memberTitle'),
      desc: t('entry.memberDesc'),
      color: 'teal',
      icon: <CommitteeIcon size={20} />,
    },
    {
      role: 'treasurer',
      title: t('entry.treasurerTitle'),
      desc: t('entry.treasurerDesc'),
      color: 'orange',
      icon: <TreasurerIcon size={20} />,
    },
    {
      role: 'auditor',
      title: t('entry.auditorTitle'),
      desc: t('entry.auditorDesc'),
      color: 'grape',
      icon: <AuditorIcon size={20} />,
    },
  ];

  return (
    <Card
      component="section"
      padding="lg"
      aria-labelledby="sec-role-entry"
      data-testid="role-entry-chooser"
    >
      <Stack gap="md">
        <Stack gap={4}>
          <Group gap={6}>
            <ShieldIcon size={15} />
            <Title order={2} size="h3" id="sec-role-entry">
              {t('entry.heading')}
            </Title>
          </Group>
          <Text size="sm" c="dimmed">
            {t('entry.subline')}
          </Text>
        </Stack>

        <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="sm">
          {choices.map((item) => {
            const isActive = selectedRole === item.role;
            return (
              <UnstyledButton
                key={item.role}
                type="button"
                data-testid={`entry-card-${item.role}`}
                aria-pressed={isActive}
                onClick={() => onSelectRole(item.role)}
                style={{ width: '100%', height: '100%', display: 'flex' }}
              >
                <Paper
                  withBorder
                  radius="md"
                  p="md"
                  className="zgg-role-card"
                  data-active={isActive ? 'true' : undefined}
                  style={{ width: '100%' }}
                >
                  <Group align="flex-start" gap="sm" wrap="nowrap" className="zgg-role-card-inner">
                    <ThemeIcon color={item.color} variant="light" size={40} radius="md">
                      {item.icon}
                    </ThemeIcon>
                    <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
                      <Text fw={600} size="sm" className="zgg-role-card-title">
                        {item.title}
                      </Text>
                      <Text size="xs" c="dimmed" className="zgg-role-card-subtitle">
                        {item.desc}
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
  );
}

export interface SendToNextButtonProps {
  t: TranslateFn;
  /** Committee members from the active grant rules (for the "Committee member…" submenu). */
  memberOptions: ReadonlyArray<{ id: string; name: string }>;
  onPick: (target: ShareTarget) => void;
}

/**
 * "Send to next person" menu: shares the current bundle as a URL fragment
 * instead of a file. Placed next to every "Export bundle.json" button.
 */
export function SendToNextButton({ t, memberOptions, onPick }: SendToNextButtonProps) {
  return (
    <Menu withinPortal width={280} position="bottom-end">
      <Menu.Target>
        <Button
          type="button"
          size="xs"
          variant="default"
          title={t('share.sendToNextTitle')}
          data-testid="send-to-next-btn"
          rightSection={<ChevronDownIcon size={12} />}
        >
          {t('share.sendToNext')}
        </Button>
      </Menu.Target>
      <Menu.Dropdown data-testid="send-to-next-menu">
        {memberOptions.length > 0 ? (
          <Menu trigger="hover" position="right-start" withinPortal width={240}>
            <Menu.Target>
              <Menu.Item data-testid="share-target-member">{t('share.target.member')}</Menu.Item>
            </Menu.Target>
            <Menu.Dropdown>
              {memberOptions.map((member) => (
                <Menu.Item
                  key={member.id}
                  data-testid={`share-target-member-${member.id}`}
                  onClick={() => onPick({ kind: 'member', memberId: member.id })}
                >
                  {member.name
                    ? t('share.memberLabel', { name: member.name, id: member.id })
                    : member.id}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        ) : (
          <Menu.Item disabled data-testid="share-target-member">
            {t('share.target.member')}
          </Menu.Item>
        )}
        <Menu.Item
          data-testid="share-target-treasurer"
          onClick={() => onPick({ kind: 'treasurer' })}
        >
          {t('share.target.treasurer')}
        </Menu.Item>
        <Menu.Item data-testid="share-target-auditor" onClick={() => onPick({ kind: 'auditor' })}>
          {t('share.target.auditor')}
        </Menu.Item>
        <Menu.Item
          data-testid="share-target-coordinator"
          onClick={() => onPick({ kind: 'coordinator' })}
        >
          {t('share.target.coordinator')}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

export interface RoleChecklistCardProps {
  role: EntryRole;
  steps: RoleChecklistItem[];
  canStartNewGrant: boolean;
  startGrantDisabledReason?: string;
  onSwitchRole: () => void;
  onStartNewGrant: () => void;
  onImportGrantFile: () => void;
  onExportBundle: () => void;
  onPickShareTarget: (target: ShareTarget) => void;
  shareMemberOptions: ReadonlyArray<{ id: string; name: string }>;
  onResetDemo: () => void;
  t: TranslateFn;
}

export function RoleChecklistCard({
  role,
  steps,
  canStartNewGrant,
  startGrantDisabledReason,
  onSwitchRole,
  onStartNewGrant,
  onImportGrantFile,
  onExportBundle,
  onPickShareTarget,
  shareMemberOptions,
  onResetDemo,
  t,
}: RoleChecklistCardProps) {
  return (
    <Card
      component="section"
      padding="sm"
      aria-labelledby="sec-role-checklist"
      data-testid="role-checklist-card"
    >
      <Stack gap="xs">
        <Group justify="space-between" align="center" wrap="wrap" gap="xs">
          <Group gap="xs" wrap="wrap">
            <Badge color="zcash" variant="light" size="sm">
              {t(entryRoleTitleKey(role))}
            </Badge>
            <Title order={2} size="h5" id="sec-role-checklist">
              {t('entry.checklistHeading')}
            </Title>
          </Group>
          <Group gap="xs" wrap="wrap">
            {role === 'coordinator' && (
              <Button
                type="button"
                size="xs"
                variant="filled"
                data-testid="role-start-new-grant-btn"
                disabled={!canStartNewGrant}
                title={canStartNewGrant ? undefined : startGrantDisabledReason}
                onClick={onStartNewGrant}
              >
                {t('action.startNewGrant')}
              </Button>
            )}
            {(role === 'member' ||
              role === 'treasurer' ||
              role === 'auditor' ||
              role === 'coordinator') && (
              <Button
                type="button"
                size="xs"
                variant={role === 'coordinator' ? 'default' : 'light'}
                data-testid="role-import-bundle-btn"
                onClick={onImportGrantFile}
              >
                {t('entry.openGrantFile')}
              </Button>
            )}
            {role !== 'demo' && (
              <Button
                type="button"
                size="xs"
                variant="default"
                data-testid="role-export-bundle-btn"
                onClick={onExportBundle}
              >
                {t('action.exportBundle')}
              </Button>
            )}
            {role !== 'demo' && (
              <SendToNextButton t={t} memberOptions={shareMemberOptions} onPick={onPickShareTarget} />
            )}
            {role === 'demo' && (
              <Button
                type="button"
                size="xs"
                variant="light"
                color="red"
                onClick={onResetDemo}
              >
                {t('action.resetDemo')}
              </Button>
            )}
            {role === 'demo' && (
              <Button
                type="button"
                size="xs"
                variant="subtle"
                onClick={onSwitchRole}
              >
                {t('header.switchRole')}
              </Button>
            )}
          </Group>
        </Group>

        <Stack gap={4} component="ol" m={0} p={0} style={{ listStyle: 'none' }}>
          {steps.map((step, idx) => {
            const color =
              step.state === 'done'
                ? 'teal'
                : step.state === 'next'
                  ? 'zcash'
                  : step.state === 'skipped'
                    ? 'orange'
                    : 'gray';
            const badgeText =
              step.state === 'done'
                ? t('entry.stepState.done')
                : step.state === 'next'
                  ? t('entry.stepState.next')
                  : step.state === 'skipped'
                    ? t('entry.stepState.skipped')
                    : t('entry.stepState.locked');
            return (
              <Paper
                key={step.id}
                component="li"
                withBorder
                px="sm"
                py={4}
                radius="sm"
                data-testid={`checklist-step-${step.id}`}
                data-state={step.state}
              >
                <Group justify="space-between" align="center" wrap="nowrap" gap="sm">
                  <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                    <ThemeIcon color={color} variant="light" size={22} radius="xl">
                      {step.state === 'done' ? (
                        <CheckCircleIcon size={13} />
                      ) : step.state === 'next' || step.state === 'skipped' ? (
                        <ArrowRightIcon size={13} />
                      ) : (
                        <LockIcon size={12} />
                      )}
                    </ThemeIcon>
                    <Text
                      size="xs"
                      fw={step.state === 'next' ? 600 : 400}
                      c={step.state === 'locked' ? 'dimmed' : undefined}
                    >
                      {idx + 1}. {step.label}
                    </Text>
                  </Group>
                  <Badge color={color} variant="light" size="xs" style={{ flexShrink: 0 }}>
                    {badgeText}
                  </Badge>
                </Group>
              </Paper>
            );
          })}
        </Stack>
      </Stack>
    </Card>
  );
}
