import type {
  Decision,
  Hex,
  JournalVerifyResult,
  PayoutStatus,
  ReconcileResult,
  Rules,
  Verdict,
} from './core.ts';
import type { CurrentPeriodEndorsements } from './real-mode.ts';
import { en } from './i18n/en.ts';
import type { Dictionary } from './i18n/en.ts';
import { translate } from './i18n/index.ts';

export type StepId = 'rules' | 'votes' | 'request' | 'sent' | 'closed';
export type StepState = 'done' | 'current' | 'upcoming' | 'blocked';

export interface StepperItem {
  id: StepId;
  label: string;
  detail?: string;
  state: StepState;
}

export interface FlowStepperModel {
  steps: StepperItem[];
  currentStepId: StepId | null;
  blockedReason: string | null;
  needsReconciliation: boolean;
  nextStepText: string;
  /** R7-2: warning when suggested signers already approved a different version. */
  equivocationNote?: string | null;
}

export type PrimaryActionKind =
  | 'endorse-rules'
  | 'add-first-decision'
  | 'edit-copy'
  | 'sign-vote'
  | 'open-request'
  | 'open-wallet'
  | 'mark-sent'
  | 'close-milestone'
  | 'export-bundle'
  | 'none';

function memberShortName(name: string): string {
  return name.replace(/\s*\(DEMO\)$/i, '');
}

function shortHex(hex: string): string {
  if (hex.length <= 18) return hex;
  return `${hex.slice(0, 10)}…${hex.slice(-8)}`;
}

/**
 * R6-13 / UX-3: Clear endorsement badge wording that never reads as count > total.
 * Example: "3 of 3 members endorsed · 2 required"
 */
export function formatRulesEndorsedLabel(
  endorsedCount: number,
  totalMembers: number,
  threshold: number,
  dict: Dictionary = en
): string {
  return translate(dict, 'summary.endorsedLabel', {
    count: endorsedCount,
    total: totalMembers,
    threshold,
  });
}

/**
 * UX-3: Plain-language committee summary always kept visible above collapsed technical details.
 * Example: "2 of 3 approved · Aliya recused · threshold 2"
 */
export function formatCommitteePlainSummary(
  params: {
    rules: Rules;
    verdict?: Verdict;
    milestoneId: string;
    activeDecisionHash?: Hex;
  },
  dict: Dictionary = en
): string {
  const totalMembers = params.rules.members.length;
  const threshold = params.verdict?.threshold ?? params.rules.threshold;
  let approvedCount = 0;
  if (params.verdict) {
    // M6: the summary reflects the SELECTED decision version; when none is
    // selected, the approved version (payment authority) drives the count.
    if (params.activeDecisionHash) {
      const activeTally = params.verdict.tallies.find(
        (t) => t.decisionHash === params.activeDecisionHash
      );
      approvedCount = activeTally?.counted ?? 0;
    } else if (params.verdict.approvedHash) {
      const approvedTally = params.verdict.tallies.find(
        (t) => t.decisionHash === params.verdict!.approvedHash
      );
      approvedCount = approvedTally?.counted ?? 0;
    } else {
      approvedCount = params.verdict.tallies.reduce((acc, t) => Math.max(acc, t.counted), 0);
    }
  }

  const recusedNames = params.rules.recusals
    .filter((r) => r.milestoneId === params.milestoneId)
    .map((r) => {
      const member = params.rules.members.find((m) => m.id === r.memberId);
      return member ? memberShortName(member.name) : r.memberId;
    });

  const parts = [translate(dict, 'summary.approved', { count: approvedCount, total: totalMembers })];
  if (recusedNames.length > 0) {
    parts.push(translate(dict, 'summary.recused', { names: recusedNames.join(', ') }));
  }
  parts.push(translate(dict, 'summary.threshold', { threshold }));
  return parts.join(' · ');
}

/**
 * R7-2: vote progress for guidance follows the ACTIVE decision hash while voting.
 * M6: even after quorum, viewing a decision version that is NOT the approved one
 * reports THAT version's tally (e.g. "0 of 2") instead of the approved tally.
 * Once a version is approved, its tally drives the payment flow (approvedHash is
 * the payment authority) and the stepper reflects that version.
 */
function getVoteProgress(
  verdict: Verdict | undefined,
  activeDecisionHash: Hex | undefined,
  thresholdFallback = 2
): {
  counted: number;
  threshold: number;
} {
  const threshold = verdict?.threshold ?? thresholdFallback;
  if (!verdict) return { counted: 0, threshold };
  if (activeDecisionHash && verdict.approvedHash !== activeDecisionHash) {
    const activeTally = verdict.tallies.find((t) => t.decisionHash === activeDecisionHash);
    return { counted: activeTally?.counted ?? 0, threshold };
  }
  if (verdict.status === 'approved' && verdict.approvedHash) {
    const approvedTally = verdict.tallies.find((t) => t.decisionHash === verdict.approvedHash);
    return { counted: approvedTally?.counted ?? threshold, threshold };
  }
  if (activeDecisionHash) {
    const activeTally = verdict.tallies.find((t) => t.decisionHash === activeDecisionHash);
    return { counted: activeTally?.counted ?? 0, threshold };
  }
  const maxCounted = verdict.tallies.reduce((acc, t) => Math.max(acc, t.counted), 0);
  return { counted: maxCounted, threshold };
}

/**
 * UX-1: Derive the 5-step progress stepper and exact "Next step: ..." guidance line
 * directly from core PayoutStatus, Verdict, endorsement state, and reconciliation state.
 */
export function buildFlowStepper(
  params: {
    journalVerify: JournalVerifyResult;
    rules: Rules;
    milestoneId: string;
    endorsements: CurrentPeriodEndorsements | null;
    openedInThisSession: boolean;
    openReconcile: ReconcileResult | null;
    isDemoMode: boolean;
    needsFirstDecision: boolean;
    activeRulesMismatch: boolean;
    activeDecisionHash?: Hex;
  },
  dict: Dictionary = en
): FlowStepperModel {
  const t = (key: Parameters<typeof translate>[1], args?: Parameters<typeof translate>[2]) =>
    translate(dict, key, args);
  const prefix = t('next.prefix');
  const action = {
    endorseAs: (name: string) => t('action.endorseAs', { name }),
    signAs: (name: string) => t('action.signAs', { name }),
    addFirstDecision: t('action.addFirstDecision'),
    signWithMyKey: t('action.signWithMyKey'),
    addExternalSignature: t('action.addExternalSignature'),
    editCopy: t('action.editCopy'),
    openPaymentRequest: t('action.openPaymentRequest'),
    cancelRequest: t('action.cancelRequest'),
    markSent: t('action.markSent'),
    closeMilestone: t('action.closeMilestone'),
    exportBundle: t('action.exportBundle'),
    resetDemo: t('action.resetDemo'),
    startNewGrant: t('action.startNewGrant'),
    openWallet: t('action.openWallet'),
    copyUri: t('action.copyUri'),
  };

  const state = params.journalVerify.ok ? params.journalVerify.state : undefined;
  const status: PayoutStatus | undefined = state?.status;
  const verdict = state?.verdict;
  const { counted, threshold } = getVoteProgress(
    verdict,
    params.activeDecisionHash,
    params.rules.threshold
  );
  const endorsedCount = params.endorsements?.endorsedCount ?? 0;
  const endorseThreshold = params.endorsements?.threshold ?? params.rules.threshold;
  const rulesLabel = t('stepper.rulesLabel');
  const votesLabel = t('stepper.votesLabel', { count: counted, threshold });

  const makeSteps = (
    states: Record<StepId, StepState>,
    details?: Partial<Record<StepId, string>>
  ): StepperItem[] => [
    { id: 'rules', label: rulesLabel, detail: details?.rules, state: states.rules },
    { id: 'votes', label: votesLabel, detail: details?.votes, state: states.votes },
    { id: 'request', label: t('stepper.requestLabel'), detail: details?.request, state: states.request },
    { id: 'sent', label: t('stepper.sentLabel'), detail: details?.sent, state: states.sent },
    { id: 'closed', label: t('stepper.closedLabel'), detail: details?.closed, state: states.closed },
  ];

  // Corrupt journal (verifyJournal ok=false)
  if (!params.journalVerify.ok || !state) {
    const reason = params.journalVerify.errors[0] ?? 'Stored journal failed integrity verification.';
    return {
      steps: makeSteps({
        rules: 'blocked',
        votes: 'upcoming',
        request: 'upcoming',
        sent: 'upcoming',
        closed: 'upcoming',
      }),
      currentStepId: null,
      blockedReason: t('next.corruptReason', { reason }),
      needsReconciliation: false,
      nextStepText: prefix + t('next.corrupt', { reset: action.resetDemo }),
    };
  }

  // Blocked states: conflict, unreachable, tampered/semantic error
  if (status === 'blocked') {
    if (verdict?.status === 'conflict') {
      return {
        steps: makeSteps(
          {
            rules: params.endorsements?.isEndorsed ? 'done' : 'upcoming',
            votes: 'blocked',
            request: 'upcoming',
            sent: 'upcoming',
            closed: 'upcoming',
          },
          { votes: t('stepper.detail.conflict') }
        ),
        currentStepId: null,
        blockedReason: t('next.conflictReason'),
        needsReconciliation: false,
        nextStepText: prefix + t('next.conflict', { export: action.exportBundle, reset: action.resetDemo }),
      };
    }

    if (verdict?.status === 'unreachable') {
      const eligible = verdict.eligibleMembers.length;
      return {
        steps: makeSteps(
          {
            rules: params.endorsements?.isEndorsed ? 'done' : 'upcoming',
            votes: 'blocked',
            request: 'upcoming',
            sent: 'upcoming',
            closed: 'upcoming',
          },
          { votes: t('stepper.detail.unreachable') }
        ),
        currentStepId: null,
        blockedReason: t('next.unreachableReason', {
          count: eligible,
          threshold: verdict.threshold,
        }),
        needsReconciliation: false,
        nextStepText:
          prefix + t('next.unreachable', { export: action.exportBundle, startNew: action.startNewGrant, reset: action.resetDemo }),
      };
    }

    // Tampered / semantic failure (e.g. request URI mismatch or bad rules signature)
    const hasOpenReq = Boolean(state.openRequest);
    const firstErr = params.journalVerify.errors[0] ?? 'Verification check failed.';
    return {
      steps: makeSteps(
        {
          rules: params.endorsements?.isEndorsed ? 'done' : hasOpenReq ? 'blocked' : 'blocked',
          votes: hasOpenReq && params.endorsements?.isEndorsed ? 'done' : hasOpenReq ? 'upcoming' : 'blocked',
          request: hasOpenReq ? 'blocked' : 'upcoming',
          sent: 'upcoming',
          closed: 'upcoming',
        },
        hasOpenReq ? { request: t('stepper.detail.blocked') } : undefined
      ),
      currentStepId: null,
      blockedReason: t('next.tamperedReason', { error: firstErr }),
      needsReconciliation: false,
      nextStepText: hasOpenReq && !state.claim
        ? prefix + t('next.tamperedOpenReq', { export: action.exportBundle })
        : prefix + t('next.tampered', { export: action.exportBundle, reset: action.resetDemo }),
    };
  }

  // Step 1: rules-pending
  if (status === 'rules-pending') {
    const remaining = Math.max(1, endorseThreshold - endorsedCount);
    const unendorsedDemo = params.endorsements?.perMember
      .filter((m) => !m.endorsed)
      .map((m) => action.endorseAs(memberShortName(m.member.name)));

    let nextStepText: string;
    if (params.needsFirstDecision) {
      nextStepText = params.isDemoMode && unendorsedDemo && unendorsedDemo.length > 0
        ? prefix + t('next.rulesPendingFirstDecisionDemo', {
            button: unendorsedDemo[0],
            count: remaining,
            action: action.addFirstDecision,
          })
        : prefix + t('next.rulesPendingFirstDecision', {
            action: action.signWithMyKey,
            count: remaining,
            addAction: action.addFirstDecision,
          });
    } else if (params.isDemoMode && unendorsedDemo && unendorsedDemo.length > 0) {
      const btnHint = unendorsedDemo.slice(0, 2).join(t('next.or'));
      nextStepText =
        prefix +
        t('next.rulesPendingDemo', {
          buttons: btnHint,
          count: remaining,
          word: t('common.signatureWord', { count: remaining }),
        });
    } else {
      nextStepText =
        prefix +
        t('next.rulesPending', {
          actionA: action.signWithMyKey,
          actionB: action.addExternalSignature,
          count: remaining,
          word: t('common.signatureWord', { count: remaining }),
        });
    }

    return {
      steps: makeSteps(
        {
          rules: 'current',
          votes: 'upcoming',
          request: 'upcoming',
          sent: 'upcoming',
          closed: 'upcoming',
        },
        { rules: t('stepper.countOf', { count: endorsedCount, threshold: endorseThreshold }) }
      ),
      currentStepId: 'rules',
      blockedReason: null,
      needsReconciliation: false,
      nextStepText,
    };
  }

  // Step 2: voting
  if (status === 'voting') {
    const remaining = Math.max(1, threshold - counted);
    const recusedIds = new Set(
      params.rules.recusals
        .filter((r) => r.milestoneId === params.milestoneId)
        .map((r) => r.memberId)
    );
    const countedIdsForActive = new Set(
      (verdict?.perVote ?? [])
        .filter(
          (v) =>
            v.status === 'counted' &&
            (!params.activeDecisionHash || v.decisionHash === params.activeDecisionHash)
        )
        .map((v) => v.memberId)
    );
    const eligibleUnvoted = params.rules.members.filter(
      (m) => !recusedIds.has(m.id) && !countedIdsForActive.has(m.id)
    );
    // R7-2: flag suggested signers who already have a counted vote on ANOTHER
    // version — signing this one would mark equivocation.
    const signedOtherVersion = eligibleUnvoted.filter((m) =>
      (verdict?.perVote ?? []).some(
        (v) =>
          v.memberId === m.id &&
          v.status === 'counted' &&
          v.decisionHash !== params.activeDecisionHash
      )
    );
    const equivocationNote =
      signedOtherVersion.length > 0
        ? t('next.votingEquivocation', {
            names: signedOtherVersion.map((m) => memberShortName(m.name)).join(', '),
          })
        : null;

    let nextStepText: string;
    if (params.needsFirstDecision) {
      nextStepText = prefix + t('next.votingFirstDecision', { action: action.addFirstDecision });
    } else if (params.activeRulesMismatch) {
      nextStepText = prefix + t('next.votingMismatch', { action: action.editCopy });
    } else if (params.isDemoMode && eligibleUnvoted.length > 0) {
      const buttons = eligibleUnvoted
        .slice(0, 2)
        .map((m) => action.signAs(memberShortName(m.name)))
        .join(t('next.or'));
      nextStepText =
        prefix +
        t('next.votingDemo', {
          buttons,
          count: remaining,
          word: t('common.approvalWord', { count: remaining }),
        });
    } else {
      nextStepText =
        prefix +
        t('next.voting', {
          count: remaining,
          word: t('common.approvalWord', { count: remaining }),
          actionA: action.signWithMyKey,
          actionB: action.addExternalSignature,
        });
    }

    return {
      steps: makeSteps(
        {
          rules: 'done',
          votes: 'current',
          request: 'upcoming',
          sent: 'upcoming',
          closed: 'upcoming',
        },
        { rules: t('stepper.endorsedDetail', { count: endorsedCount }) }
      ),
      currentStepId: 'votes',
      blockedReason: null,
      needsReconciliation: false,
      nextStepText,
      equivocationNote,
    };
  }

  // Step 3: approved (quorum reached, ready to open payment request)
  if (status === 'approved') {
    // M6: when the selected version is not the approved one, the votes step
    // must not claim "Quorum reached" for that version.
    const viewingUnapprovedVersion = Boolean(
      params.activeDecisionHash &&
        verdict?.approvedHash &&
        params.activeDecisionHash !== verdict.approvedHash
    );
    return {
      steps: makeSteps(
        {
          rules: 'done',
          votes: 'done',
          request: 'current',
          sent: 'upcoming',
          closed: 'upcoming',
        },
        {
          votes: viewingUnapprovedVersion
            ? t('stepper.detail.selectedNotApproved', { count: counted, threshold })
            : t('stepper.detail.quorumReached'),
          request: t('stepper.detail.ready'),
        }
      ),
      currentStepId: 'request',
      blockedReason: null,
      needsReconciliation: false,
      nextStepText:
        prefix +
        t('next.approved', { action: action.openPaymentRequest, section: t('next.treasurerSection') }),
    };
  }

  // Step 4: request-open (either opened in this session, needs reconciliation, or failed ZIP-321 check)
  if (status === 'request-open') {
    if (params.openReconcile && (!params.openReconcile.ok || params.openReconcile.problems.length > 0)) {
      return {
        steps: makeSteps(
          {
            rules: 'done',
            votes: 'done',
            request: 'blocked',
            sent: 'upcoming',
            closed: 'upcoming',
          },
          { request: t('stepper.detail.checkFailed') }
        ),
        currentStepId: null,
        blockedReason: t('next.requestFailedReason', { problems: params.openReconcile.problems.join(', ') }),
        needsReconciliation: false,
        nextStepText:
          prefix + t('next.requestFailed', { action: action.cancelRequest, section: t('next.treasurerSection') }),
      };
    }

    const needsReconciliation = !params.openedInThisSession;
    return {
      steps: makeSteps(
        {
          rules: 'done',
          votes: 'done',
          request: 'done',
          sent: 'current',
          closed: 'upcoming',
        },
        {
          request: needsReconciliation ? t('stepper.detail.needsReconciliation') : t('stepper.detail.open'),
          sent: needsReconciliation ? t('stepper.detail.confirmTxidOrCancel') : t('stepper.detail.awaitingTxid'),
        }
      ),
      currentStepId: 'sent',
      blockedReason: null,
      needsReconciliation,
      nextStepText: needsReconciliation
        ? prefix +
          t('next.reconcile', { action: action.markSent, cancelAction: action.cancelRequest })
        : prefix +
          t('next.pay', {
            walletAction: action.openWallet,
            copyAction: action.copyUri,
            demoLabel: t('treasurer.demoTxidShort'),
            action: action.markSent,
          }),
    };
  }

  // Step 5: sent-claimed
  if (status === 'sent-claimed') {
    return {
      steps: makeSteps(
        {
          rules: 'done',
          votes: 'done',
          request: 'done',
          sent: 'done',
          closed: 'current',
        },
        { sent: state.claim?.demo ? t('stepper.detail.demoTxid') : t('stepper.detail.claimed') }
      ),
      currentStepId: 'closed',
      blockedReason: null,
      needsReconciliation: false,
      nextStepText:
        prefix + t('next.sent', { action: action.closeMilestone, section: t('next.treasurerSection') }),
    };
  }

  // Completed: closed
  return {
    steps: makeSteps(
      {
        rules: 'done',
        votes: 'done',
        request: 'done',
        sent: 'done',
        closed: 'done',
      },
      { closed: t('stepper.detail.finalized') }
    ),
    currentStepId: null,
    blockedReason: null,
    needsReconciliation: false,
    nextStepText:
      prefix + t('next.closed', { action: action.exportBundle, section: t('next.verifySection') }),
  };
}

/**
 * UX-2: Single primary action selector so only the action that advances the current flow
 * receives `.btn-primary`, and every competing button is `.btn-secondary`.
 */
export function getPrimaryAction(params: {
  journalOk: boolean;
  status?: PayoutStatus;
  needsFirstDecision: boolean;
  activeRulesMismatch: boolean;
  canOpenRequest: boolean;
  openedInThisSession: boolean;
  canShowOpenRequestVisual: boolean;
  hasTxidInput: boolean;
}): PrimaryActionKind {
  if (!params.journalOk || !params.status || params.status === 'blocked') {
    return 'none';
  }
  switch (params.status) {
    case 'rules-pending':
      return 'endorse-rules';
    case 'voting':
      if (params.needsFirstDecision) return 'add-first-decision';
      if (params.activeRulesMismatch) return 'edit-copy';
      return 'sign-vote';
    case 'approved':
      return params.canOpenRequest ? 'open-request' : 'none';
    case 'request-open':
      if (params.openedInThisSession && params.canShowOpenRequestVisual && !params.hasTxidInput) {
        return 'open-wallet';
      }
      return 'mark-sent';
    case 'sent-claimed':
      return 'close-milestone';
    case 'closed':
      return 'export-bundle';
  }
}

/** UX-2: Human-readable disabled reason for "Open payment request". */
export function getOpenRequestDisabledReason(
  params: {
    journalVerify: JournalVerifyResult;
    endorsements: CurrentPeriodEndorsements | null;
    needsFirstDecision: boolean;
    canOpenRequest: boolean;
    /** R7-2: vote counts follow the selected (active) decision hash while voting. */
    activeDecisionHash?: Hex;
  },
  dict: Dictionary = en
): string | null {
  const t = (key: Parameters<typeof translate>[1], args?: Parameters<typeof translate>[2]) =>
    translate(dict, key, args);
  if (params.canOpenRequest) return null;
  if (!params.journalVerify.ok) return t('openReqErr.journalError');
  const state = params.journalVerify.state;
  const status = state?.status;
  const verdict = state?.verdict;
  if (status === 'rules-pending') {
    const c = params.endorsements?.endorsedCount ?? 0;
    const th = params.endorsements?.threshold ?? verdict?.threshold ?? 2;
    return t('openReqErr.rulesPending', { count: c, threshold: th });
  }
  if (status === 'blocked') {
    if (verdict?.status === 'conflict') {
      return t('openReqErr.conflict');
    }
    if (verdict?.status === 'unreachable') {
      return t('openReqErr.unreachable');
    }
    return t('openReqErr.blocked');
  }
  if (params.needsFirstDecision) {
    return t('openReqErr.needsDecision');
  }
  if (status === 'voting') {
    const { counted: c, threshold: th } = getVoteProgress(verdict, params.activeDecisionHash, 2);
    const remaining = Math.max(1, th - c);
    return t('openReqErr.needsApprovals', {
      count: remaining,
      word: t('common.approvalWord', { count: remaining }),
      current: c,
      threshold: th,
    });
  }
  if (status === 'request-open') return t('openReqErr.alreadyOpen');
  if (status === 'sent-claimed') return t('openReqErr.sent');
  if (status === 'closed') return t('openReqErr.closed');
  return t('openReqErr.waiting');
}

/** UX-2: Human-readable disabled reason for committee signing actions. */
export function getCommitteeSignDisabledReason(
  params: {
    journalOk: boolean;
    status?: PayoutStatus;
    verdictStatus?: Verdict['status'];
    activeRulesMismatch: boolean;
    needsFirstDecision: boolean;
    endorsements: CurrentPeriodEndorsements | null;
    canApprove: boolean;
  },
  dict: Dictionary = en
): string | null {
  const t = (key: Parameters<typeof translate>[1], args?: Parameters<typeof translate>[2]) =>
    translate(dict, key, args);
  if (params.canApprove) return null;
  if (!params.journalOk) return t('signErr.journal');
  // R7-6: terminal, blocked and payment states take priority over stale-rules advice.
  if (params.status === 'closed') return t('signErr.closed');
  if (params.status === 'sent-claimed') return t('signErr.sent');
  if (params.status === 'request-open') return t('signErr.requestOpen');
  if (params.status === 'blocked') {
    if (params.verdictStatus === 'unreachable') {
      return t('signErr.unreachable');
    }
    if (params.verdictStatus === 'conflict') {
      return t('signErr.conflict');
    }
    return t('signErr.blocked');
  }
  if (params.status === 'rules-pending') {
    const c = params.endorsements?.endorsedCount ?? 0;
    const th = params.endorsements?.threshold ?? 2;
    return t('openReqErr.rulesPending', { count: c, threshold: th });
  }
  if (params.needsFirstDecision) {
    return t('signErr.needsDecision');
  }
  if (params.activeRulesMismatch) {
    return t('signErr.oldRules', { action: t('action.editCopy') });
  }
  return t('signErr.unavailable');
}

/** UX-2: Human-readable disabled reason for "Edit a copy". */
export function getEditCopyDisabledReason(
  params: {
    canEditCopy: boolean;
    status?: PayoutStatus;
  },
  dict: Dictionary = en
): string | null {
  if (params.canEditCopy) return null;
  if (params.status === 'request-open') return translate(dict, 'editCopyErr.requestOpen');
  if (params.status === 'sent-claimed') return translate(dict, 'editCopyErr.sent');
  if (params.status === 'closed') return translate(dict, 'editCopyErr.closed');
  return translate(dict, 'editCopyErr.unavailable');
}

/**
 * R7-7: disabled reason for "Mark as sent" — ticking the demo txid checkbox alone
 * is not enough; an identifier must also be entered.
 */
export function getMarkSentDisabledReason(
  params: {
    allowedClaimPaid: boolean;
    hasTxidInput: boolean;
    isDemoTxid: boolean;
  },
  dict: Dictionary = en
): string | null {
  if (!params.allowedClaimPaid) return translate(dict, 'treasurer.markSentNeedOpen');
  if (!params.hasTxidInput) {
    return params.isDemoTxid
      ? translate(dict, 'treasurer.markSentNeedDemoTxid')
      : translate(dict, 'treasurer.markSentNeedTxid');
  }
  return null;
}

export interface DecisionVersionEntry {
  decision: Decision;
  hash: Hex;
  index: number;
}

/**
 * Pre-existing fix: "Edit a copy" seeds from the SELECTED entry (not always the
 * original) and returns a label identifying the source version.
 */
export function getEditCopySource(
  entries: readonly DecisionVersionEntry[],
  selectedHash: Hex | undefined,
  dict: Dictionary = en
): { decision: Decision; hash: Hex; label: string } | null {
  const selected = entries.find((e) => e.hash === selectedHash) ?? entries[0];
  if (!selected) return null;
  const label =
    selected.index === 0
      ? translate(dict, 'committee.originalLabel')
      : translate(dict, 'committee.modifiedCopyLabel', { index: selected.index });
  return { decision: selected.decision, hash: selected.hash, label };
}

/**
 * R7-3: approval success message identifying the ACTUAL signed version (short hash),
 * shared by the own-key and external signature panels.
 */
export function formatApprovalSuccess(
  params: {
    scope: 'own-key' | 'external';
    memberName: string;
    decisionHash: Hex;
    isRecused: boolean;
    milestoneId: string;
  },
  dict: Dictionary = en
): { title: string; detail: string } {
  const title =
    params.scope === 'own-key'
      ? translate(dict, 'advanced.signedTitle', {
          name: params.memberName,
          hash: shortHex(params.decisionHash),
        })
      : translate(dict, 'advanced.externalApprovalVerified', {
          name: params.memberName,
          hash: shortHex(params.decisionHash),
        });
  return {
    title,
    detail: params.isRecused
      ? translate(dict, 'advanced.recusedRecorded', { milestone: params.milestoneId })
      : translate(dict, 'advanced.appendedJournal'),
  };
}
