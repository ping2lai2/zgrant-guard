import type {
  Hex,
  JournalVerifyResult,
  PayoutStatus,
  ReconcileResult,
  Rules,
  Verdict,
} from './core.ts';
import type { CurrentPeriodEndorsements } from './real-mode.ts';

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

/**
 * R6-13 / UX-3: Clear endorsement badge wording that never reads as count > total.
 * Example: "3 of 3 members endorsed · 2 required"
 */
export function formatRulesEndorsedLabel(
  endorsedCount: number,
  totalMembers: number,
  threshold: number
): string {
  const noun = totalMembers === 1 ? 'member' : 'members';
  return `${endorsedCount} of ${totalMembers} ${noun} endorsed · ${threshold} required`;
}

/**
 * UX-3: Plain-language committee summary always kept visible above collapsed technical details.
 * Example: "2 of 3 approved · Aliya recused · threshold 2"
 */
export function formatCommitteePlainSummary(params: {
  rules: Rules;
  verdict?: Verdict;
  milestoneId: string;
  activeDecisionHash?: Hex;
}): string {
  const totalMembers = params.rules.members.length;
  const threshold = params.verdict?.threshold ?? params.rules.threshold;
  let approvedCount = 0;
  if (params.verdict) {
    if (params.verdict.approvedHash) {
      const approvedTally = params.verdict.tallies.find(
        (t) => t.decisionHash === params.verdict!.approvedHash
      );
      approvedCount = approvedTally?.counted ?? 0;
    } else if (params.activeDecisionHash) {
      const activeTally = params.verdict.tallies.find(
        (t) => t.decisionHash === params.activeDecisionHash
      );
      approvedCount = activeTally?.counted ?? 0;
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

  const parts = [`${approvedCount} of ${totalMembers} approved`];
  if (recusedNames.length > 0) {
    parts.push(`${recusedNames.join(', ')} recused`);
  }
  parts.push(`threshold ${threshold}`);
  return parts.join(' · ');
}

function getCountedVoteProgress(verdict?: Verdict, thresholdFallback = 2): {
  counted: number;
  threshold: number;
} {
  const threshold = verdict?.threshold ?? thresholdFallback;
  if (!verdict) return { counted: 0, threshold };
  if (verdict.approvedHash) {
    const approvedTally = verdict.tallies.find((t) => t.decisionHash === verdict.approvedHash);
    return { counted: approvedTally?.counted ?? threshold, threshold };
  }
  const maxCounted = verdict.tallies.reduce((acc, t) => Math.max(acc, t.counted), 0);
  return { counted: maxCounted, threshold };
}

/**
 * UX-1: Derive the 5-step progress stepper and exact "Next step: ..." guidance line
 * directly from core PayoutStatus, Verdict, endorsement state, and reconciliation state.
 */
export function buildFlowStepper(params: {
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
}): FlowStepperModel {
  const state = params.journalVerify.ok ? params.journalVerify.state : undefined;
  const status: PayoutStatus | undefined = state?.status;
  const verdict = state?.verdict;
  const { counted, threshold } = getCountedVoteProgress(verdict, params.rules.threshold);
  const endorsedCount = params.endorsements?.endorsedCount ?? 0;
  const endorseThreshold = params.endorsements?.threshold ?? params.rules.threshold;
  const rulesLabel = 'Rules endorsed';
  const votesLabel = `Votes (${counted} of ${threshold})`;

  const makeSteps = (states: Record<StepId, StepState>, details?: Partial<Record<StepId, string>>): StepperItem[] => [
    { id: 'rules', label: rulesLabel, detail: details?.rules, state: states.rules },
    { id: 'votes', label: votesLabel, detail: details?.votes, state: states.votes },
    { id: 'request', label: 'Payment request', detail: details?.request, state: states.request },
    { id: 'sent', label: 'Sent', detail: details?.sent, state: states.sent },
    { id: 'closed', label: 'Closed', detail: details?.closed, state: states.closed },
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
      blockedReason: `Journal integrity error: ${reason}`,
      needsReconciliation: false,
      nextStepText: 'Next step: Download a raw backup if needed, then click Reset demo to restore a clean journal.',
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
          { votes: 'Conflict' }
        ),
        currentStepId: null,
        blockedReason:
          'Conflict: two different decision versions both reached quorum — payout stopped.',
        needsReconciliation: false,
        nextStepText:
          'Next step: Payout is blocked by conflicting quorums. Click Export bundle.json to preserve evidence, or Reset demo to start over.',
      };
    }

    if (verdict?.status === 'unreachable') {
      const eligible = verdict.eligibleMembers.length;
      const memberWord = eligible === 1 ? 'member' : 'members';
      return {
        steps: makeSteps(
          {
            rules: params.endorsements?.isEndorsed ? 'done' : 'upcoming',
            votes: 'blocked',
            request: 'upcoming',
            sent: 'upcoming',
            closed: 'upcoming',
          },
          { votes: 'Unreachable' }
        ),
        currentStepId: null,
        blockedReason: `Quorum unreachable: only ${eligible} eligible ${memberWord} left for threshold ${verdict.threshold} (threshold is never lowered).`,
        needsReconciliation: false,
        nextStepText:
          'Next step: Quorum cannot be reached under these rules. Click Export bundle.json to keep the record, or Start a new grant / Reset demo.',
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
        hasOpenReq ? { request: 'Blocked' } : undefined
      ),
      currentStepId: null,
      blockedReason: `Blocked (tampered or invalid journal): ${firstErr}`,
      needsReconciliation: false,
      nextStepText: hasOpenReq && !state.claim
        ? 'Next step: An open payment request is blocked without a claim. Click Export bundle.json to preserve the record before resetting.'
        : 'Next step: Payout is blocked by a verification failure. Click Export bundle.json to inspect, or Reset demo to start fresh.',
    };
  }

  // Step 1: rules-pending
  if (status === 'rules-pending') {
    const remaining = Math.max(1, endorseThreshold - endorsedCount);
    const unendorsedDemo = params.endorsements?.perMember
      .filter((m) => !m.endorsed)
      .map((m) => `Endorse rules as ${memberShortName(m.member.name)}`);

    let nextStepText: string;
    if (params.needsFirstDecision) {
      nextStepText = params.isDemoMode && unendorsedDemo && unendorsedDemo.length > 0
        ? `Next step: Click ${unendorsedDemo[0]} (${remaining} more needed) and click Add first decision below.`
        : `Next step: Endorse the rules with Sign with my key (${remaining} more needed) and click Add first decision below.`;
    } else if (params.isDemoMode && unendorsedDemo && unendorsedDemo.length > 0) {
      const btnHint = unendorsedDemo.slice(0, 2).join(' or ');
      nextStepText = `Next step: Click ${btnHint} (${remaining} more ${remaining === 1 ? 'signature' : 'signatures'} needed to open voting).`;
    } else {
      nextStepText = `Next step: Open Sign with my key or Add external signature to endorse the rules (${remaining} more ${remaining === 1 ? 'signature' : 'signatures'} needed).`;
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
        { rules: `${endorsedCount} of ${endorseThreshold}` }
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

    let nextStepText: string;
    if (params.needsFirstDecision) {
      nextStepText =
        'Next step: Fill out the payout fields below and click Add first decision.';
    } else if (params.activeRulesMismatch) {
      nextStepText =
        'Next step: Click Edit a copy to bind a decision to the current rules before signing.';
    } else if (params.isDemoMode && eligibleUnvoted.length > 0) {
      const buttons = eligibleUnvoted
        .slice(0, 2)
        .map((m) => `Sign as ${memberShortName(m.name)}`)
        .join(' or ');
      nextStepText = `Next step: Click ${buttons} (${remaining} more ${remaining === 1 ? 'approval' : 'approvals'} needed for quorum).`;
    } else {
      nextStepText = `Next step: Collect ${remaining} more ${remaining === 1 ? 'approval' : 'approvals'} using Sign with my key or Add external signature.`;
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
        { rules: `${endorsedCount} endorsed` }
      ),
      currentStepId: 'votes',
      blockedReason: null,
      needsReconciliation: false,
      nextStepText,
    };
  }

  // Step 3: approved (quorum reached, ready to open payment request)
  if (status === 'approved') {
    return {
      steps: makeSteps(
        {
          rules: 'done',
          votes: 'done',
          request: 'current',
          sent: 'upcoming',
          closed: 'upcoming',
        },
        { votes: 'Quorum reached', request: 'Ready' }
      ),
      currentStepId: 'request',
      blockedReason: null,
      needsReconciliation: false,
      nextStepText:
        'Next step: Click Open payment request in Section 2 (Treasurer) to generate the verified ZIP-321 link and QR.',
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
          { request: 'Check failed' }
        ),
        currentStepId: null,
        blockedReason: `Payment request failed ZIP-321 verification (${params.openReconcile.problems.join(', ')}) — link and QR hidden.`,
        needsReconciliation: false,
        nextStepText:
          'Next step: Enter a reason and click Cancel request in Section 2 (Treasurer).',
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
          request: needsReconciliation ? 'Needs reconciliation' : 'Open',
          sent: needsReconciliation ? 'Confirm txid or cancel' : 'Awaiting txid',
        }
      ),
      currentStepId: 'sent',
      blockedReason: null,
      needsReconciliation,
      nextStepText: needsReconciliation
        ? 'Next step: Needs reconciliation — enter the txid and click Mark as sent (paid-claimed), or enter a reason and click Cancel request.'
        : 'Next step: Pay via Open in Zcash wallet (zcash:) or Copy URI, then enter the txid (or tick demo txid) and click Mark as sent (paid-claimed).',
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
        { sent: state.claim?.demo ? 'Demo txid' : 'Claimed' }
      ),
      currentStepId: 'closed',
      blockedReason: null,
      needsReconciliation: false,
      nextStepText: 'Next step: Click Close milestone in Section 2 (Treasurer) to finalize the payout.',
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
      { closed: 'Finalized' }
    ),
    currentStepId: null,
    blockedReason: null,
    needsReconciliation: false,
    nextStepText:
      'Next step: Milestone closed. Click Export bundle.json to save proof for CLI verification, or check a wallet memo in Section 3.',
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
export function getOpenRequestDisabledReason(params: {
  journalVerify: JournalVerifyResult;
  endorsements: CurrentPeriodEndorsements | null;
  needsFirstDecision: boolean;
  canOpenRequest: boolean;
}): string | null {
  if (params.canOpenRequest) return null;
  if (!params.journalVerify.ok) return 'Journal integrity error — actions are locked.';
  const state = params.journalVerify.state;
  const status = state?.status;
  const verdict = state?.verdict;
  if (status === 'rules-pending') {
    const c = params.endorsements?.endorsedCount ?? 0;
    const t = params.endorsements?.threshold ?? verdict?.threshold ?? 2;
    return `Rules not yet endorsed by the committee (${c} of ${t} required).`;
  }
  if (status === 'blocked') {
    if (verdict?.status === 'conflict') {
      return 'Blocked: conflicting decisions both reached quorum.';
    }
    if (verdict?.status === 'unreachable') {
      return 'Blocked: quorum unreachable — threshold is never lowered.';
    }
    return 'Blocked: journal verification reported an error.';
  }
  if (params.needsFirstDecision) {
    return 'Add the first payout decision before voting.';
  }
  if (status === 'voting') {
    const { counted, threshold } = getCountedVoteProgress(verdict, 2);
    const remaining = Math.max(1, threshold - counted);
    return `Needs ${remaining} more ${remaining === 1 ? 'approval' : 'approvals'} (${counted} of ${threshold}).`;
  }
  if (status === 'request-open') return 'A payment request is already open.';
  if (status === 'sent-claimed') return 'Payment has already been marked as sent.';
  if (status === 'closed') return 'Milestone is closed.';
  return 'Waiting for committee quorum.';
}

/** UX-2: Human-readable disabled reason for committee signing actions. */
export function getCommitteeSignDisabledReason(params: {
  journalOk: boolean;
  status?: PayoutStatus;
  verdictStatus?: Verdict['status'];
  activeRulesMismatch: boolean;
  needsFirstDecision: boolean;
  endorsements: CurrentPeriodEndorsements | null;
  canApprove: boolean;
}): string | null {
  if (params.canApprove) return null;
  if (!params.journalOk) return 'Journal integrity error — signing is locked.';
  if (params.status === 'rules-pending') {
    const c = params.endorsements?.endorsedCount ?? 0;
    const t = params.endorsements?.threshold ?? 2;
    return `Rules not yet endorsed by the committee (${c} of ${t} required).`;
  }
  if (params.needsFirstDecision) {
    return 'Add the first decision below before signing.';
  }
  if (params.activeRulesMismatch) {
    return 'Selected decision uses old rules — click Edit a copy first.';
  }
  if (params.status === 'request-open') return 'Signing is locked while a payment request is open.';
  if (params.status === 'sent-claimed') return 'Signing is locked after payment is marked as sent.';
  if (params.status === 'closed') return 'Milestone is closed — no further approvals allowed.';
  if (params.status === 'blocked') {
    if (params.verdictStatus === 'unreachable') {
      return 'Quorum unreachable — threshold is never lowered.';
    }
    if (params.verdictStatus === 'conflict') {
      return 'Conflicting quorums detected — signing is blocked.';
    }
    return 'Signing is blocked due to a journal verification error.';
  }
  return 'Signing is unavailable in the current state.';
}

/** UX-2: Human-readable disabled reason for "Edit a copy". */
export function getEditCopyDisabledReason(params: {
  canEditCopy: boolean;
  status?: PayoutStatus;
}): string | null {
  if (params.canEditCopy) return null;
  if (params.status === 'request-open') return 'Locked while a payment request is open.';
  if (params.status === 'sent-claimed') return 'Locked after payment has been marked as sent.';
  if (params.status === 'closed') return 'Milestone is closed — decisions are immutable.';
  return 'Editing a copy is unavailable in the current state.';
}
