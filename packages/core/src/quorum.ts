// Quorum evaluation: eligible, non-recused votes per decision version.
import { decisionHash, rulesHash } from './canon.ts';
import { verifyApproval } from './sign.ts';
import type { Approval, Decision, DecisionTally, Rules, Verdict, VoteResult, VoteStatus } from './types.ts';
import { validateDecision, validateRules } from './validate.ts';

function decisionMilestone(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  return (value as Record<string, unknown>).milestoneId;
}

function approvalStringField(value: unknown, key: 'memberId' | 'decisionHash'): string {
  if (typeof value !== 'object' || value === null) return '';
  const field = (value as Record<string, unknown>)[key];
  return typeof field === 'string' ? field : '';
}

export function evaluate(rules: Rules, decisions: Decision[], approvals: Approval[]): Verdict {
  const rulesCheck = validateRules(rules);
  if (!rulesCheck.ok) throw new TypeError(`invalid rules: ${rulesCheck.errors.join('; ')}`);
  const validRules = rulesCheck.value;
  const rh = rulesHash(validRules);

  // Check the milestone on every supplied decision, valid or not, before filtering.
  let milestoneId: string | undefined;
  if (decisions.length > 0) {
    const first = decisionMilestone(decisions[0]);
    for (const decision of decisions) {
      if (decisionMilestone(decision) !== first) {
        throw new TypeError('decisions must all share the same milestoneId');
      }
    }
    if (typeof first === 'string') milestoneId = first;
  }

  // Validate and dedupe decisions by their recomputed hash, preserving input order.
  const decisionByHash = new Map<string, Decision>();
  const orderedHashes: string[] = [];
  for (const decision of decisions) {
    const check = validateDecision(decision, validRules);
    if (!check.ok) continue;
    const hash = decisionHash(check.value);
    if (decisionByHash.has(hash)) continue;
    decisionByHash.set(hash, check.value);
    orderedHashes.push(hash);
  }

  const recused = new Set(
    milestoneId === undefined
      ? []
      : validRules.recusals.filter((r) => r.milestoneId === milestoneId).map((r) => r.memberId)
  );
  const eligibleMembers = validRules.members
    .map((m) => m.id)
    .filter((id) => !recused.has(id))
    .sort();

  const talliesByHash = new Map<string, DecisionTally>();
  for (const hash of orderedHashes) talliesByHash.set(hash, { decisionHash: hash, counted: 0, memberIds: [] });
  const countedMembersByHash = new Map<string, Set<string>>();
  const countedHashesByMember = new Map<string, Set<string>>();
  const perVote: VoteResult[] = [];

  approvals.forEach((approval, index) => {
    const memberId = approvalStringField(approval, 'memberId');
    const hash = approvalStringField(approval, 'decisionHash');

    const decision = decisionByHash.get(hash);
    let status: VoteStatus;
    if (!decision) status = 'unknown-decision';
    else if (decision.rulesHash !== rh) status = 'rules-mismatch';
    else if (!verifyApproval(approval, validRules)) status = 'rejected';
    else if (recused.has(memberId)) status = 'recused';
    else if (countedMembersByHash.get(hash)?.has(memberId)) status = 'duplicate';
    else status = 'counted';

    if (status === 'counted') {
      let members = countedMembersByHash.get(hash);
      if (!members) {
        members = new Set();
        countedMembersByHash.set(hash, members);
      }
      members.add(memberId);
      let hashes = countedHashesByMember.get(memberId);
      if (!hashes) {
        hashes = new Set();
        countedHashesByMember.set(memberId, hashes);
      }
      hashes.add(hash);
      const tally = talliesByHash.get(hash)!;
      tally.counted += 1;
      tally.memberIds.push(memberId);
    }

    perVote.push({ index, memberId, decisionHash: hash, status, equivocation: false });
  });

  const equivocators = [...countedHashesByMember.entries()]
    .filter(([, hashes]) => hashes.size >= 2)
    .map(([id]) => id)
    .sort();
  const equivocatorSet = new Set(equivocators);
  for (const vote of perVote) {
    if ((vote.status === 'counted' || vote.status === 'duplicate') && equivocatorSet.has(vote.memberId)) {
      vote.equivocation = true;
    }
  }

  const tallies = orderedHashes.map((hash) => {
    const tally = talliesByHash.get(hash)!;
    tally.memberIds.sort();
    return tally;
  });
  const threshold = validRules.threshold;
  const qualified = tallies.filter((t) => t.counted >= threshold);
  let status: Verdict['status'];
  let approvedHash: Verdict['approvedHash'];
  if (qualified.length >= 2) status = 'conflict';
  else if (qualified.length === 1) {
    status = 'approved';
    approvedHash = qualified[0].decisionHash;
  } else if (eligibleMembers.length < threshold) status = 'unreachable';
  else status = 'pending';

  const verdict: Verdict = {
    status,
    rulesHash: rh,
    threshold,
    eligibleMembers,
    tallies,
    perVote,
    equivocators,
  };
  if (approvedHash !== undefined) verdict.approvedHash = approvedHash;
  return verdict;
}
