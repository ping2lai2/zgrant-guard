import type { ReactNode } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Divider,
  Group,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import type { MantineColor } from '@mantine/core';
import type { Decision, Hex, PayoutStatus, Rules, Verdict } from './core.ts';
import type { Key } from './i18n/en.ts';
import type { I18nArgs } from './i18n/index.ts';
import type { EntryRole } from './ui-prefs.ts';
import type { StepId } from './ux-guidance.ts';
import { formatTaz, isDemoModeRules } from './grant-flow.ts';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  InfoCircleIcon,
  LockIcon,
  XCircleIcon,
} from './Icons.tsx';

type TranslateFn = (key: Key, args?: I18nArgs) => string;

function shortHash(hex: string): string {
  if (hex.length <= 18) return hex;
  return `${hex.slice(0, 10)}…${hex.slice(-8)}`;
}

function memberShortName(name: string): string {
  return name.replace(/\s*\(DEMO\)$/i, '');
}

/**
 * Which progress stepper steps belong to a given real role.
 * Other roles' steps stay visible for context but are locked (non-clickable).
 */
export function roleOwnsStep(role: EntryRole, stepId: StepId): boolean {
  switch (role) {
    case 'demo':
      return true;
    case 'coordinator':
    case 'member':
      return stepId === 'rules' || stepId === 'votes';
    case 'treasurer':
      return stepId === 'request' || stepId === 'sent' || stepId === 'closed';
    case 'auditor':
      return stepId === 'closed';
  }
}

export function roleBadgeColor(role: EntryRole): MantineColor {
  switch (role) {
    case 'demo':
      return 'zcash';
    case 'coordinator':
      return 'blue';
    case 'member':
      return 'teal';
    case 'treasurer':
      return 'orange';
    case 'auditor':
      return 'grape';
  }
}

export function formatRoleBadgeLabel(
  role: EntryRole,
  loadedMemberId: string | null,
  t: TranslateFn
): string {
  let roleName: string;
  switch (role) {
    case 'demo':
      roleName = t('header.roleName.demo');
      break;
    case 'coordinator':
      roleName = t('header.roleName.coordinator');
      break;
    case 'member':
      roleName = loadedMemberId
        ? t('header.roleName.memberWithId', { id: loadedMemberId })
        : t('header.roleName.member');
      break;
    case 'treasurer':
      roleName = t('header.roleName.treasurer');
      break;
    case 'auditor':
      roleName = t('header.roleName.auditor');
      break;
  }
  return t('header.roleBadge', { role: roleName });
}

export function joinNamesNaturally(names: string[], andJoin: string): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]}${andJoin}${names[1]}`;
  return `${names.slice(0, -1).join(', ')}${andJoin}${names[names.length - 1]}`;
}

export interface RoleNextStepInput {
  role: Exclude<EntryRole, 'demo'>;
  status?: PayoutStatus;
  isDemoMode: boolean;
  /** True on a server-backed grant page: changes sync to the shared grant, so
   *  next-step hints must not ask to send/export the grant file. */
  isServerGrant?: boolean;
  needsFirstDecision: boolean;
  isRulesPending: boolean;
  hasLoadedKey: boolean;
  loadedMemberId: string | null;
  loadedKeyMatchesGrant: boolean;
  memberIsRecused: boolean;
  memberAlreadyEndorsed: boolean;
  memberAlreadyApproved: boolean;
  openedInThisSession: boolean;
  canShowOpenRequestVisual: boolean;
  requestFailedReconcile: boolean;
  memoMatches: boolean;
}

/**
 * Role-aware stepper "Next step" line for strict real-role views.
 * Never mentions tools or buttons that are hidden in the active role.
 */
export function buildRoleNextStepText(input: RoleNextStepInput, t: TranslateFn): string {
  const prefix = t('next.prefix');

  switch (input.role) {
    case 'coordinator': {
      if (input.status === 'blocked') {
        return `${prefix}${t('next.role.coordinator.blocked')}`;
      }
      if (input.isDemoMode) {
        return `${prefix}${t('next.role.coordinator.startGrant', {
          action: t('action.startNewGrant'),
        })}`;
      }
      if (input.needsFirstDecision) {
        return `${prefix}${t('next.role.coordinator.addFirstDecision', {
          action: t('action.addFirstDecision'),
        })}`;
      }
      if (input.isRulesPending || input.status === 'voting') {
        return `${prefix}${t('next.role.coordinator.collectSigned')}`;
      }
      if (input.status === 'approved') {
        return `${prefix}${t('next.role.coordinator.quorumReached')}`;
      }
      return `${prefix}${t('next.role.coordinator.handedOff')}`;
    }

    case 'member': {
      const srv = Boolean(input.isServerGrant);
      if (input.status === 'blocked') {
        return `${prefix}${t('next.role.member.blocked')}`;
      }
      if (!input.hasLoadedKey || !input.loadedMemberId) {
        return `${prefix}${t(srv ? 'srvNext.member.loadKey' : 'next.role.member.loadKey')}`;
      }
      if (!input.loadedKeyMatchesGrant) {
        if (input.isDemoMode) {
          return `${prefix}${t('next.role.member.demoKeyShare')}`;
        }
        return `${prefix}${t(
          srv ? 'srvNext.member.openMatchingGrant' : 'next.role.member.openMatchingGrant',
          {
            id: input.loadedMemberId,
          }
        )}`;
      }
      if (input.isRulesPending) {
        if (input.memberAlreadyEndorsed) {
          return `${prefix}${t(srv ? 'srvNext.member.sendNext' : 'next.role.member.sendNext')}`;
        }
        return `${prefix}${t(srv ? 'srvNext.member.endorse' : 'next.role.member.endorse', {
          action: t('myKey.endorseRulesAs', { id: input.loadedMemberId }),
        })}`;
      }
      if (input.needsFirstDecision) {
        return `${prefix}${t('next.role.member.waitDecision')}`;
      }
      if (input.status === 'voting') {
        if (input.memberIsRecused) {
          return `${prefix}${t(srv ? 'srvNext.member.recused' : 'next.role.member.recused')}`;
        }
        if (input.memberAlreadyApproved) {
          return `${prefix}${t(srv ? 'srvNext.member.sendNext' : 'next.role.member.sendNext')}`;
        }
        return `${prefix}${t(srv ? 'srvNext.member.approve' : 'next.role.member.approve', {
          action: t('myKey.approveDecisionAs', { id: input.loadedMemberId }),
        })}`;
      }
      return `${prefix}${t(srv ? 'srvNext.member.done' : 'next.role.member.done')}`;
    }

    case 'treasurer': {
      if (input.status === 'blocked') {
        return `${prefix}${t('next.role.treasurer.blocked')}`;
      }
      if (input.status === 'rules-pending' || input.status === 'voting' || input.needsFirstDecision) {
        return `${prefix}${t('next.role.treasurer.waitingQuorum')}`;
      }
      if (input.status === 'approved') {
        return `${prefix}${t('next.role.treasurer.openRequest', {
          action: t('action.openPaymentRequest'),
        })}`;
      }
      if (input.status === 'request-open') {
        if (input.requestFailedReconcile) {
          return `${prefix}${t('next.role.treasurer.cancelFailed', {
            action: t('action.cancelRequest'),
          })}`;
        }
        if (!input.openedInThisSession || !input.canShowOpenRequestVisual) {
          return `${prefix}${t('next.role.treasurer.reconcile', {
            action: t('action.markSent'),
            cancelAction: t('action.cancelRequest'),
          })}`;
        }
        return `${prefix}${t('next.role.treasurer.pay', {
          walletAction: t('action.openWallet'),
          copyAction: t('action.copyUri'),
          action: t('action.markSent'),
        })}`;
      }
      if (input.status === 'sent-claimed') {
        return `${prefix}${t('next.role.treasurer.close', {
          action: t('action.closeMilestone'),
        })}`;
      }
      return `${prefix}${t('next.role.treasurer.closed')}`;
    }

    case 'auditor': {
      if (input.status === 'blocked') {
        return `${prefix}${t('next.role.auditor.blocked')}`;
      }
      if (input.memoMatches) {
        return `${prefix}${t('next.role.auditor.memoVerified')}`;
      }
      return `${prefix}${t('next.role.auditor.verify')}`;
    }
  }
}

export interface AuditorOutcomeInput {
  rules: Rules;
  milestoneId: string;
  status?: PayoutStatus;
  countedApproverIds: string[];
  recusedMemberIds: string[];
  claim?: { txid: string; demo: boolean };
}

export function buildAuditorOutcomeLine(
  input: AuditorOutcomeInput,
  t: TranslateFn
): string {
  const nameById = new Map(input.rules.members.map((m) => [m.id, memberShortName(m.name)]));
  const andJoin = t('roleView.auditor.andJoin');
  const approverNames = input.countedApproverIds.map((id) => nameById.get(id) ?? id);
  const recusedNames = input.recusedMemberIds.map((id) => nameById.get(id) ?? id);

  const isQuorumOrLater =
    input.status === 'approved' ||
    input.status === 'request-open' ||
    input.status === 'sent-claimed' ||
    input.status === 'closed';

  const parts: string[] = [];

  if (isQuorumOrLater && approverNames.length > 0) {
    parts.push(
      t('roleView.auditor.approvedBy', {
        names: joinNamesNaturally(approverNames, andJoin),
      })
    );
  } else if (input.status === 'rules-pending') {
    parts.push(t('status.rulesPending'));
  } else if (input.status === 'blocked') {
    parts.push(t('status.blocked'));
  } else if (approverNames.length > 0) {
    parts.push(
      t('roleView.auditor.votesProgress', {
        names: joinNamesNaturally(approverNames, andJoin),
        count: approverNames.length,
        threshold: input.rules.threshold,
      })
    );
  } else {
    parts.push(
      t('roleView.auditor.awaitingApprovals', {
        threshold: input.rules.threshold,
      })
    );
  }

  if (recusedNames.length > 0) {
    parts.push(
      t('roleView.auditor.recusedPart', {
        names: joinNamesNaturally(recusedNames, andJoin),
      })
    );
  }

  if (input.claim) {
    const displayTxid = input.claim.demo ? input.claim.txid : shortHash(input.claim.txid);
    parts.push(
      input.claim.demo
        ? t('roleView.auditor.paidTxidDemo', { txid: displayTxid })
        : t('roleView.auditor.paidTxid', { txid: displayTxid })
    );
  } else if (input.status === 'request-open') {
    parts.push(t('roleView.auditor.requestOpenPart'));
  } else if (input.status === 'approved') {
    parts.push(t('roleView.auditor.awaitingPaymentPart'));
  }

  if (input.status === 'closed') {
    parts.push(t('roleView.auditor.closedPart'));
  } else if (input.status === 'sent-claimed') {
    parts.push(t('roleView.auditor.sentPart'));
  }

  return parts.join(' · ');
}

export interface CoordinatorDecisionEntry {
  decision: Decision;
  hash: Hex;
  index: number;
}

export interface CoordinatorViewProps {
  rules: Rules;
  milestoneId: string;
  status?: PayoutStatus;
  verdict?: Verdict;
  verdictBadgeText: string;
  verdictBadgeColor: MantineColor;
  endorsedMemberIds: string[];
  countedApproverIds: string[];
  recusedMemberIds: string[];
  needsFirstDecision: boolean;
  creatingGrant: boolean;
  canStartNewGrant: boolean;
  startGrantDisabledReason?: string;
  activeEntry: CoordinatorDecisionEntry | null;
  decisionEntries: CoordinatorDecisionEntry[];
  tallyCountForActive: number;
  firstDecisionFormNode: ReactNode;
  onStartNewGrant: () => void;
  onImportBundle?: () => void;
  onExportBundle: () => void;
  onSelectVersion: (hash: Hex) => void;
  t: TranslateFn;
}

export function CoordinatorView({
  rules,
  milestoneId,
  verdictBadgeText,
  verdictBadgeColor,
  endorsedMemberIds,
  countedApproverIds,
  recusedMemberIds,
  needsFirstDecision,
  creatingGrant,
  canStartNewGrant,
  startGrantDisabledReason,
  activeEntry,
  decisionEntries,
  tallyCountForActive,
  firstDecisionFormNode,
  onStartNewGrant,
  onImportBundle,
  onExportBundle,
  onSelectVersion,
  t,
}: CoordinatorViewProps) {
  const endorsedSet = new Set(endorsedMemberIds);
  const approvedSet = new Set(countedApproverIds);
  const recusedSet = new Set(recusedMemberIds);
  const recusedNames = rules.members
    .filter((m) => recusedSet.has(m.id))
    .map((m) => `${memberShortName(m.name)} (${m.id})`);

  return (
    <Card padding="lg" data-testid="role-view-coordinator">
      <Stack gap="lg">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
          <Stack gap={4} style={{ flex: '1 1 260px', minWidth: 0 }}>
            <Text
              size="xs"
              fw={700}
              tt="uppercase"
              c="dimmed"
              style={{ letterSpacing: '0.06em' }}
            >
              {t('roleView.coordinator.kicker')}
            </Text>
            <Title order={2} size="h3">
              {t('roleView.coordinator.heading')}
            </Title>
            <Text size="sm" c="dimmed">
              {t('roleView.coordinator.helper')}
            </Text>
          </Stack>
          <Badge color={verdictBadgeColor} variant="light" size="lg">
            {verdictBadgeText}
          </Badge>
        </Group>

        {/* Primary coordinator actions: Start a new grant, Import signed bundle, Export grant file */}
        <Group gap="xs" wrap="wrap">
          {!creatingGrant && (
            <Button
              type="button"
              size="sm"
              variant={needsFirstDecision ? 'default' : 'filled'}
              data-testid="coordinator-start-grant-btn"
              disabled={!canStartNewGrant}
              title={canStartNewGrant ? undefined : startGrantDisabledReason}
              onClick={onStartNewGrant}
            >
              {t('action.startNewGrant')}
            </Button>
          )}
          {onImportBundle && (
            <Button
              type="button"
              size="sm"
              variant="default"
              data-testid="coordinator-import-bundle-btn"
              onClick={onImportBundle}
            >
              {t('roleView.coordinator.importSigned')}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="default"
            data-testid="coordinator-export-bundle-btn"
            onClick={onExportBundle}
          >
            {t('roleView.coordinator.exportGrant')}
          </Button>
        </Group>

        {/* First decision form when a newly created grant has 0 decisions */}
        {needsFirstDecision && firstDecisionFormNode}

        <Divider />

        {/* Grant summary (members, threshold, recusals, rules endorsed k of n, votes k of threshold) */}
        <Stack gap="md" data-testid="coordinator-grant-summary">
          <SimpleGrid cols={{ base: 1, sm: 2, md: 4 }} spacing="sm">
            <Paper withBorder p="sm" radius="md">
              <Stack gap={2}>
                <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                  {t('roleView.coordinator.thresholdLabel')}
                </Text>
                <Text fw={700} size="sm" data-testid="coordinator-threshold">
                  {t('roleView.coordinator.thresholdValue', {
                    threshold: rules.threshold,
                    total: rules.members.length,
                  })}
                </Text>
              </Stack>
            </Paper>

            <Paper withBorder p="sm" radius="md">
              <Stack gap={2}>
                <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                  {t('roleView.coordinator.rulesEndorsedLabel')}
                </Text>
                <Text fw={700} size="sm" data-testid="coordinator-rules-endorsed">
                  {t('roleView.coordinator.rulesEndorsedValue', {
                    count: endorsedMemberIds.length,
                    total: rules.members.length,
                    threshold: rules.threshold,
                  })}
                </Text>
              </Stack>
            </Paper>

            <Paper withBorder p="sm" radius="md">
              <Stack gap={2}>
                <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                  {t('roleView.coordinator.votesLabel')}
                </Text>
                <Text fw={700} size="sm" data-testid="coordinator-votes-count">
                  {t('roleView.coordinator.votesValue', {
                    count: tallyCountForActive,
                    threshold: rules.threshold,
                  })}
                </Text>
              </Stack>
            </Paper>

            <Paper withBorder p="sm" radius="md">
              <Stack gap={2}>
                <Text size="xs" tt="uppercase" fw={700} c="dimmed">
                  {t('roleView.coordinator.recusalsLabel', { milestone: milestoneId })}
                </Text>
                <Text fw={600} size="sm" data-testid="coordinator-recusals">
                  {recusedNames.length > 0
                    ? recusedNames.join(', ')
                    : t('roleView.coordinator.noRecusals')}
                </Text>
              </Stack>
            </Paper>
          </SimpleGrid>

          {/* Read-only committee roster (NO signing buttons) */}
          <Stack gap="xs">
            <Title order={3} size="h6" tt="uppercase" c="dimmed">
              {t('roleView.coordinator.membersHeading', { count: rules.members.length })}
            </Title>
            <Stack gap="xs" className="zgg-list-rows">
              {rules.members.map((member) => {
                const isEndorsed = endorsedSet.has(member.id);
                const isApproved = approvedSet.has(member.id);
                const isRecused = recusedSet.has(member.id);
                return (
                  <Paper
                    key={member.id}
                    withBorder
                    p="sm"
                    radius="md"
                    className={
                      isApproved
                        ? 'zgg-member-approved'
                        : isRecused
                          ? 'zgg-member-recused'
                          : undefined
                    }
                  >
                    <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                      <Group gap="xs" wrap="wrap">
                        <Text fw={700} size="sm">
                          {member.name}
                        </Text>
                        <code className="mono">{member.id}</code>
                        <Text size="xs" c="dimmed" className="mono">
                          {shortHash(member.pubkey)}
                        </Text>
                      </Group>
                      <Group gap="xs" wrap="wrap">
                        <Badge
                          color={isEndorsed ? 'teal' : 'yellow'}
                          variant="light"
                          size="sm"
                        >
                          {isEndorsed
                            ? t('committee.endorsedPill')
                            : t('committee.awaitingSignaturePill')}
                        </Badge>
                        {isRecused ? (
                          <Badge color="orange" variant="light" size="sm">
                            {t('committee.recusedPill', { milestone: milestoneId })}
                          </Badge>
                        ) : isApproved ? (
                          <Badge color="teal" variant="light" size="sm">
                            {t('committee.approvedPill')}
                          </Badge>
                        ) : (
                          <Badge color="gray" variant="light" size="sm">
                            {t('roleView.coordinator.pendingPill')}
                          </Badge>
                        )}
                      </Group>
                    </Group>
                  </Paper>
                );
              })}
            </Stack>
          </Stack>

          {/* Current payout decision summary (when at least one decision exists) */}
          {activeEntry && (
            <Stack gap="xs">
              <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                <Title order={3} size="h6" tt="uppercase" c="dimmed">
                  {t('roleView.coordinator.decisionSummaryHeading')}
                </Title>
                {decisionEntries.length > 1 && (
                  <Group gap="xs" wrap="wrap">
                    {decisionEntries.map((entry) => (
                      <Button
                        key={entry.hash}
                        type="button"
                        size="compact-xs"
                        variant={activeEntry.hash === entry.hash ? 'light' : 'default'}
                        color={activeEntry.hash === entry.hash ? 'zcash' : undefined}
                        onClick={() => onSelectVersion(entry.hash)}
                      >
                        {entry.index === 0
                          ? t('committee.originalLabel')
                          : t('committee.copyLabel', { index: entry.index })}
                      </Button>
                    ))}
                  </Group>
                )}
              </Group>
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
                </dl>
              </Paper>
            </Stack>
          )}
        </Stack>
      </Stack>
    </Card>
  );
}

export interface MemberViewProps {
  rules: Rules;
  milestoneId: string;
  isRulesPending: boolean;
  endorsedMemberIds: string[];
  countedApproverIds: string[];
  recusedMemberIds: string[];
  loadedMemberId: string | null;
  loadedKeyMatchesGrant: boolean;
  memberAlreadyDone: boolean;
  needsFirstDecision: boolean;
  activeEntry: CoordinatorDecisionEntry | null;
  decisionEntries: CoordinatorDecisionEntry[];
  committeeKeyPanelNode: ReactNode;
  /** True on a server-backed grant page: no "pass the grant file along" copy. */
  isServerGrant?: boolean;
  onOpenGrantFile?: () => void;
  onExportBundle: () => void;
  onSelectVersion: (hash: Hex) => void;
  t: TranslateFn;
}

export function MemberView({
  rules,
  milestoneId,
  endorsedMemberIds,
  countedApproverIds,
  recusedMemberIds,
  loadedMemberId,
  loadedKeyMatchesGrant,
  memberAlreadyDone,
  needsFirstDecision,
  activeEntry,
  decisionEntries,
  committeeKeyPanelNode,
  isServerGrant,
  onOpenGrantFile,
  onExportBundle,
  onSelectVersion,
  t,
}: MemberViewProps) {
  const nameById = new Map(rules.members.map((m) => [m.id, memberShortName(m.name)]));
  const recusedSet = new Set(recusedMemberIds);
  const endorsedSet = new Set(endorsedMemberIds);
  const approvedSet = new Set(countedApproverIds);
  const endorsedNames = endorsedMemberIds.map((id) => nameById.get(id) ?? id);
  const approvedNames = countedApproverIds.map((id) => nameById.get(id) ?? id);
  const recusedNames = recusedMemberIds.map((id) => nameById.get(id) ?? id);
  const isDemo = isDemoModeRules(rules);
  const isSelfRecused = Boolean(
    loadedMemberId && loadedKeyMatchesGrant && recusedSet.has(loadedMemberId)
  );
  const isSelfEligible = Boolean(
    loadedMemberId && loadedKeyMatchesGrant && !recusedSet.has(loadedMemberId)
  );
  const hasUnmatchedKey = Boolean(loadedMemberId && !loadedKeyMatchesGrant);

  return (
    <Card padding="lg" data-testid="role-view-member">
      <Stack gap="lg">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
          <Stack gap={4} style={{ flex: '1 1 260px', minWidth: 0 }}>
            <Text
              size="xs"
              fw={700}
              tt="uppercase"
              c="dimmed"
              style={{ letterSpacing: '0.06em' }}
            >
              {t('roleView.member.kicker')}
            </Text>
            <Title order={2} size="h3">
              {t('roleView.member.heading')}
            </Title>
            <Text size="sm" c="dimmed">
              {t(isServerGrant ? 'srvMember.helper' : 'roleView.member.helper')}
            </Text>
          </Stack>
          <Group gap="xs" wrap="wrap">
            {onOpenGrantFile && (
              <Button
                type="button"
                size="xs"
                variant="default"
                data-testid="member-open-grant-btn"
                onClick={onOpenGrantFile}
              >
                {t('roleView.member.openGrantFile')}
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant={memberAlreadyDone ? 'filled' : 'default'}
              data-testid="member-export-grant-btn"
              onClick={onExportBundle}
            >
              {t(isServerGrant ? 'srvMember.exportLabel' : 'roleView.member.exportToPassAlong')}
            </Button>
          </Group>
        </Group>

        {/* My committee key + single primary action (Endorse rules as X / Approve this decision as X) */}
        {committeeKeyPanelNode}

        <Divider />

        {/* Read-only plain-language decision summary */}
        <Stack gap="sm" data-testid="member-decision-summary">
          <Group justify="space-between" align="center" wrap="wrap" gap="xs">
            <Title order={3} size="h6" tt="uppercase" c="dimmed">
              {t('roleView.member.decisionHeading')}
            </Title>
            {decisionEntries.length > 1 && activeEntry && (
              <Group gap="xs" wrap="wrap">
                {decisionEntries.map((entry) => (
                  <Button
                    key={entry.hash}
                    type="button"
                    size="compact-xs"
                    variant={activeEntry.hash === entry.hash ? 'light' : 'default'}
                    color={activeEntry.hash === entry.hash ? 'zcash' : undefined}
                    onClick={() => onSelectVersion(entry.hash)}
                  >
                    {entry.index === 0
                      ? t('committee.originalLabel')
                      : t('committee.copyLabel', { index: entry.index })}
                  </Button>
                ))}
              </Group>
            )}
          </Group>

          {/* Whether I am recused */}
          <div data-testid="member-recusal-status">
            {isSelfRecused && loadedMemberId ? (
              <Alert
                color="orange"
                variant="light"
                icon={<AlertTriangleIcon size={16} />}
              >
                <Text size="sm" fw={600}>
                  {t('roleView.member.recusedSelf', {
                    id: loadedMemberId,
                    milestone: milestoneId,
                  })}
                </Text>
              </Alert>
            ) : isSelfEligible && loadedMemberId ? (
              <Alert
                color="teal"
                variant="light"
                icon={<CheckCircleIcon size={16} />}
              >
                <Text size="sm">
                  {t('roleView.member.eligibleSelf', {
                    id: loadedMemberId,
                    milestone: milestoneId,
                  })}
                </Text>
              </Alert>
            ) : hasUnmatchedKey && !isDemo ? (
              <Text size="xs" c="dimmed">
                {t(isServerGrant ? 'srvMember.keyNotInGrant' : 'next.role.member.openMatchingGrant', {
                  id: loadedMemberId ?? '',
                })}
              </Text>
            ) : !hasUnmatchedKey ? (
              <Text size="xs" c="dimmed">
                {t('roleView.member.loadKeyToCheck')}
              </Text>
            ) : null}
          </div>

          {needsFirstDecision || !activeEntry ? (
            <Alert color="blue" variant="light" icon={<InfoCircleIcon size={16} />}>
              <Text size="sm">{t('roleView.member.waitingDecision')}</Text>
            </Alert>
          ) : (
            <Paper withBorder p="md" radius="md">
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
                  <dt>{t('roleView.member.rulesStatusLabel')}</dt>
                  <dd>
                    {t('roleView.member.endorsedCountOf', {
                      count: endorsedNames.length,
                      total: rules.members.length,
                      threshold: rules.threshold,
                    })}
                    {endorsedNames.length > 0 ? ` — ${endorsedNames.join(', ')}` : ''}
                  </dd>
                </div>
                <div className="zgg-kv-row">
                  <dt>{t('roleView.member.committeeLabel')}</dt>
                  <dd data-testid="member-committee-roster">
                    {rules.members
                      .map((member) => {
                        const status = recusedSet.has(member.id)
                          ? t('committee.recusedPill', { milestone: milestoneId })
                          : approvedSet.has(member.id)
                            ? t('committee.approvedPill')
                            : endorsedSet.has(member.id)
                              ? t('committee.endorsedPill')
                              : t('roleView.coordinator.pendingPill');
                        return `${nameById.get(member.id) ?? member.id} — ${status}`;
                      })
                      .join(', ')}
                  </dd>
                </div>
                <div className="zgg-kv-row">
                  <dt>{t('roleView.member.whoSignedLabel')}</dt>
                  <dd>
                    {approvedNames.length > 0
                      ? `${approvedNames.join(', ')} (${t('roleView.member.approvedCountOf', {
                          count: approvedNames.length,
                          threshold: rules.threshold,
                        })})`
                      : `${t('roleView.member.noneYet')} (${t('roleView.member.approvedCountOf', {
                          count: 0,
                          threshold: rules.threshold,
                        })})`}
                  </dd>
                </div>
                <div className="zgg-kv-row">
                  <dt>{t('roleView.member.myStatusLabel')}</dt>
                  <dd data-testid="member-my-status">
                    {isSelfRecused
                      ? t('roleView.member.selfRecused')
                      : isSelfEligible
                        ? t('roleView.member.selfEligible')
                        : t('roleView.member.selfNoKey')}
                  </dd>
                </div>
                <div className="zgg-kv-row">
                  <dt>{t('roleView.member.recusalsLabel')}</dt>
                  <dd data-testid="member-recusals-list">
                    {recusedNames.length > 0
                      ? recusedNames.join(', ')
                      : t('roleView.member.recusalsNone')}
                  </dd>
                </div>
              </dl>
            </Paper>
          )}
        </Stack>
      </Stack>
    </Card>
  );
}

export interface TreasurerApprovalSummaryProps {
  rules: Rules;
  milestoneId: string;
  status?: PayoutStatus;
  countedApproverIds: string[];
  recusedMemberIds: string[];
  targetDecision: Decision | null;
  onOpenGrantFile?: () => void;
  onExportBundle: () => void;
  t: TranslateFn;
}

export function TreasurerApprovalSummary({
  rules,
  status,
  countedApproverIds,
  recusedMemberIds,
  targetDecision,
  onOpenGrantFile,
  onExportBundle,
  t,
}: TreasurerApprovalSummaryProps) {
  const nameById = new Map(rules.members.map((m) => [m.id, memberShortName(m.name)]));
  const andJoin = t('roleView.auditor.andJoin');
  const approverNames = countedApproverIds.map((id) => nameById.get(id) ?? id);
  const recusedNames = recusedMemberIds.map((id) => nameById.get(id) ?? id);

  const quorumReached =
    status === 'approved' ||
    status === 'request-open' ||
    status === 'sent-claimed' ||
    status === 'closed';

  const statusColor: MantineColor = quorumReached
    ? 'teal'
    : status === 'blocked'
      ? 'red'
      : status === 'rules-pending'
        ? 'yellow'
        : 'blue';

  return (
    <Paper withBorder p="md" radius="md" data-testid="treasurer-approval-summary">
      <Stack gap="sm">
        <Group justify="space-between" align="center" wrap="wrap" gap="xs">
          <Group gap="xs" wrap="wrap">
            <Title order={3} size="h5">
              {t('roleView.treasurer.approvalHeading')}
            </Title>
            <Badge
              color={statusColor}
              variant="light"
              size="sm"
              leftSection={
                quorumReached ? (
                  <CheckCircleIcon size={13} />
                ) : status === 'blocked' ? (
                  <XCircleIcon size={13} />
                ) : (
                  <LockIcon size={12} />
                )
              }
            >
              {quorumReached
                ? t('roleView.treasurer.quorumReached')
                : status === 'blocked'
                  ? t('status.blocked')
                  : status === 'rules-pending'
                    ? t('status.rulesPending')
                    : t('roleView.treasurer.quorumNotReached')}
            </Badge>
          </Group>
          <Group gap="xs" wrap="wrap">
            {onOpenGrantFile && (
              <Button
                type="button"
                size="xs"
                variant="default"
                data-testid="treasurer-open-grant-btn"
                onClick={onOpenGrantFile}
              >
                {t('roleView.member.openGrantFile')}
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="default"
              data-testid="treasurer-export-grant-btn"
              onClick={onExportBundle}
            >
              {t('roleView.treasurer.exportGrant')}
            </Button>
          </Group>
        </Group>

        <dl className="zgg-kv-grid">
          <div className="zgg-kv-row">
            <dt>{t('roleView.treasurer.approvedByLabel')}</dt>
            <dd>
              {approverNames.length > 0
                ? `${joinNamesNaturally(approverNames, andJoin)} (${approverNames.length} of ${rules.threshold})`
                : `${t('roleView.member.noneYet')} (0 of ${rules.threshold})`}
            </dd>
          </div>
          <div className="zgg-kv-row">
            <dt>{t('roleView.treasurer.recusedExcludedLabel')}</dt>
            <dd>
              {recusedNames.length > 0
                ? recusedNames.join(', ')
                : t('roleView.treasurer.noneExcluded')}
            </dd>
          </div>
          {targetDecision && (
            <>
              <div className="zgg-kv-row">
                <dt>{t('decision.amount')}</dt>
                <dd>
                  <strong>{formatTaz(targetDecision.amountZat)}</strong>
                </dd>
              </div>
              <div className="zgg-kv-row">
                <dt>{t('decision.recipient')}</dt>
                <dd className="mono break-all">{targetDecision.recipient}</dd>
              </div>
              <div className="zgg-kv-row">
                <dt>{t('decision.memo')}</dt>
                <dd>{targetDecision.memo}</dd>
              </div>
            </>
          )}
        </dl>
      </Stack>
    </Paper>
  );
}

export interface AuditorOutcomeSummaryProps {
  rules: Rules;
  milestoneId: string;
  status?: PayoutStatus;
  statusLabel: string;
  statusColor: MantineColor;
  countedApproverIds: string[];
  recusedMemberIds: string[];
  claim?: { txid: string; demo: boolean };
  targetDecision: Decision | null;
  onOpenGrantFile?: () => void;
  t: TranslateFn;
}

export function AuditorOutcomeSummary({
  rules,
  milestoneId,
  status,
  statusLabel,
  statusColor,
  countedApproverIds,
  recusedMemberIds,
  claim,
  targetDecision,
  onOpenGrantFile,
  t,
}: AuditorOutcomeSummaryProps) {
  const outcomeLine = buildAuditorOutcomeLine(
    {
      rules,
      milestoneId,
      status,
      countedApproverIds,
      recusedMemberIds,
      claim,
    },
    t
  );

  return (
    <Card padding="lg" data-testid="auditor-outcome-summary">
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
          <Stack gap={4} style={{ flex: '1 1 260px', minWidth: 0 }}>
            <Text
              size="xs"
              fw={700}
              tt="uppercase"
              c="dimmed"
              style={{ letterSpacing: '0.06em' }}
            >
              {t('roleView.auditor.outcomeKicker')}
            </Text>
            <Title order={2} size="h3">
              {t('roleView.auditor.outcomeHeading')}
            </Title>
            <Text size="sm" fw={600} data-testid="auditor-outcome-line">
              {outcomeLine}
            </Text>
          </Stack>
          <Group gap="xs" wrap="wrap">
            <Badge color={statusColor} variant="light" size="md">
              {statusLabel}
            </Badge>
            {onOpenGrantFile && (
              <Button
                type="button"
                size="xs"
                variant="default"
                data-testid="auditor-open-grant-btn"
                onClick={onOpenGrantFile}
              >
                {t('roleView.member.openGrantFile')}
              </Button>
            )}
          </Group>
        </Group>

        {targetDecision && (
          <Paper withBorder p="sm" radius="md">
            <dl className="zgg-kv-grid">
              <div className="zgg-kv-row">
                <dt>{t('decision.amount')}</dt>
                <dd>
                  <strong>{formatTaz(targetDecision.amountZat)}</strong>{' '}
                  <Text component="span" size="xs" c="dimmed">
                    ({t('decision.testnetNote')})
                  </Text>
                </dd>
              </div>
              <div className="zgg-kv-row">
                <dt>{t('decision.recipient')}</dt>
                <dd className="mono break-all">{targetDecision.recipient}</dd>
              </div>
              <div className="zgg-kv-row">
                <dt>{t('decision.memo')}</dt>
                <dd>{targetDecision.memo}</dd>
              </div>
              <div className="zgg-kv-row">
                <dt>{t('roleView.auditor.txidLabel')}</dt>
                <dd className="mono break-all">
                  {claim
                    ? `${claim.txid}${claim.demo ? ' (demo)' : ''}`
                    : t('roleView.auditor.notPaidYet')}
                </dd>
              </div>
            </dl>
          </Paper>
        )}
      </Stack>
    </Card>
  );
}
