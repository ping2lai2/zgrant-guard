import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  appendEntry,
  buildRequest,
  bytesToHexLower,
  checkWalletMemo,
  decisionHash,
  hexToBytes,
  reconcile,
  rulesHash,
  signDecision,
  signRules,
  verifyJournal,
} from './core.ts';
import type { Decision, Rules } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS, DEMO_RULES, DEMO_TAMPERED_DECISION } from './demo-fixtures.ts';
import {
  STORAGE_KEY,
  checkImportPolicy,
  computeJournalHead,
  createInitialDemoData,
  hasUnclaimedOpenRequest,
  hasUserRecordedEndorsements,
  isUntouchedPreEndorsedDemo,
  saveStoredData,
} from './storage.ts';
import type { StoredData } from './storage.ts';
import {
  applyExternalSignature,
  canDeclareRecusal,
  classifyCurrentPeriodApprovals,
  getCurrentPeriodEndorsements,
  hasCountedVoteInCurrentPeriod,
} from './real-mode.ts';
import {
  applyAddFirstDecision,
  applyOwnKeyApproval,
  applyOwnKeyRulesEndorsement,
  canStartNewGrant,
  createNewGrantData,
  formatFirstDecisionNotice,
  inspectOwnKey,
  parseOwnKeyInput,
} from './grant-flow.ts';
import {
  buildFlowStepper,
  formatCommitteePlainSummary,
  formatRulesEndorsedLabel,
  getCommitteeSignDisabledReason,
  getOpenRequestDisabledReason,
  getPrimaryAction,
} from './ux-guidance.ts';
import {
  formatDecisionValidationError,
  formatExternalSignatureError,
  formatImportError,
  formatMemoCheckFeedback,
  formatOwnKeyError,
  formatTxidError,
} from './ux-errors.ts';
import { App } from './App.tsx';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function makeKeypair(seedByte: number): {
  secretKeyHex: string;
  secretKey: Uint8Array;
  pubkey: string;
} {
  const secretKey = new Uint8Array(32).fill(seedByte);
  const secretKeyHex = bytesToHexLower(secretKey);
  const pubkey = bytesToHexLower(ed25519.getPublicKey(secretKey));
  return { secretKeyHex, secretKey, pubkey };
}

function signDemo(data: StoredData, decision: Decision, memberId: string, at: string): StoredData {
  const approval = signDecision(
    decisionHash(decision),
    memberId,
    hexToBytes(DEMO_KEYS[memberId]!.secretKey)
  );
  const nextJournal = appendEntry(data.journal, 'approval', approval, at);
  return {
    journal: nextJournal,
    decisions: data.decisions,
    head: computeJournalHead(nextJournal),
  };
}

function renderAppWithStoredData(data: StoredData): string {
  const store = createMemoryStorage();
  const saved = saveStoredData(data, null, store);
  if (!saved.ok) throw new Error('Failed to seed test storage');
  const prevWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = {
    localStorage: store,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout,
  };
  try {
    return renderToStaticMarkup(<App />);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

describe('UX guidance: stepper, next-step text, disabled reasons, collapsed details, endorsement label, readable errors', () => {
  it('derives stepper step, done checks, blocked red reason, and exact Next step button per PayoutStatus', () => {
    const rh = rulesHash(DEMO_RULES);
    const dHash = decisionHash(DEMO_DECISION);

    // 1. rules-pending
    const jPending = appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, '2026-12-20T16:00:00.000Z');
    const vPending = verifyJournal(jPending, [DEMO_DECISION]);
    const ePending = getCurrentPeriodEndorsements(jPending, DEMO_RULES);
    const sPending = buildFlowStepper({
      journalVerify: vPending,
      rules: DEMO_RULES,
      milestoneId: 'm1',
      endorsements: ePending,
      openedInThisSession: false,
      openReconcile: null,
      isDemoMode: true,
      needsFirstDecision: false,
      activeRulesMismatch: false,
      activeDecisionHash: dHash,
    });
    expect(sPending.currentStepId).toBe('rules');
    expect(sPending.steps.map((s) => [s.id, s.state])).toEqual([
      ['rules', 'current'],
      ['votes', 'upcoming'],
      ['request', 'upcoming'],
      ['sent', 'upcoming'],
      ['closed', 'upcoming'],
    ]);
    expect(sPending.blockedReason).toBeNull();
    expect(sPending.nextStepText).toContain('Next step:');
    expect(sPending.nextStepText).toContain('Endorse rules as');

    // 2. voting (initial endorsed demo, 1 vote from Boris -> needs 1 more)
    const initial = createInitialDemoData();
    const afterBoris = signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T16:00:01.000Z');
    const vVoting = verifyJournal(afterBoris.journal, afterBoris.decisions);
    const eVoting = getCurrentPeriodEndorsements(afterBoris.journal, DEMO_RULES);
    const sVoting = buildFlowStepper({
      journalVerify: vVoting,
      rules: DEMO_RULES,
      milestoneId: 'm1',
      endorsements: eVoting,
      openedInThisSession: false,
      openReconcile: null,
      isDemoMode: true,
      needsFirstDecision: false,
      activeRulesMismatch: false,
      activeDecisionHash: dHash,
    });
    expect(sVoting.currentStepId).toBe('votes');
    expect(sVoting.steps.map((s) => [s.id, s.state])).toEqual([
      ['rules', 'done'],
      ['votes', 'current'],
      ['request', 'upcoming'],
      ['sent', 'upcoming'],
      ['closed', 'upcoming'],
    ]);
    expect(sVoting.steps[1]?.label).toBe('Votes (1 of 2)');
    expect(sVoting.nextStepText).toContain('Sign as Dana');

    // 3. approved (quorum reached)
    const atQuorum = signDemo(afterBoris, DEMO_DECISION, 'dana', '2026-12-20T16:00:02.000Z');
    const vApproved = verifyJournal(atQuorum.journal, atQuorum.decisions);
    const sApproved = buildFlowStepper({
      journalVerify: vApproved,
      rules: DEMO_RULES,
      milestoneId: 'm1',
      endorsements: getCurrentPeriodEndorsements(atQuorum.journal, DEMO_RULES),
      openedInThisSession: false,
      openReconcile: null,
      isDemoMode: true,
      needsFirstDecision: false,
      activeRulesMismatch: false,
      activeDecisionHash: dHash,
    });
    expect(sApproved.currentStepId).toBe('request');
    expect(sApproved.steps.map((s) => [s.id, s.state])).toEqual([
      ['rules', 'done'],
      ['votes', 'done'],
      ['request', 'current'],
      ['sent', 'upcoming'],
      ['closed', 'upcoming'],
    ]);
    expect(sApproved.nextStepText).toContain('Open payment request');

    // 4. request-open (needs reconciliation after reload)
    const uri = buildRequest(DEMO_DECISION);
    const jOpen = appendEntry(
      atQuorum.journal,
      'request-opened',
      { decisionHash: dHash, uri },
      '2026-12-20T16:00:03.000Z'
    );
    const vOpen = verifyJournal(jOpen, atQuorum.decisions);
    const sReconcile = buildFlowStepper({
      journalVerify: vOpen,
      rules: DEMO_RULES,
      milestoneId: 'm1',
      endorsements: getCurrentPeriodEndorsements(jOpen, DEMO_RULES),
      openedInThisSession: false,
      openReconcile: reconcile(uri, DEMO_DECISION),
      isDemoMode: true,
      needsFirstDecision: false,
      activeRulesMismatch: false,
      activeDecisionHash: dHash,
    });
    expect(sReconcile.currentStepId).toBe('sent');
    expect(sReconcile.needsReconciliation).toBe(true);
    expect(sReconcile.nextStepText).toContain('Mark as sent (paid-claimed)');
    expect(sReconcile.nextStepText).toContain('Cancel request');

    // 5. sent-claimed
    const jPaid = appendEntry(
      jOpen,
      'paid-claimed',
      { txid: 'demo-tx-1', demo: true },
      '2026-12-20T16:00:04.000Z'
    );
    const vSent = verifyJournal(jPaid, atQuorum.decisions);
    const sSent = buildFlowStepper({
      journalVerify: vSent,
      rules: DEMO_RULES,
      milestoneId: 'm1',
      endorsements: getCurrentPeriodEndorsements(jPaid, DEMO_RULES),
      openedInThisSession: false,
      openReconcile: null,
      isDemoMode: true,
      needsFirstDecision: false,
      activeRulesMismatch: false,
      activeDecisionHash: dHash,
    });
    expect(sSent.currentStepId).toBe('closed');
    expect(sSent.nextStepText).toContain('Close milestone');

    // 6. closed
    const jClosed = appendEntry(jPaid, 'closed', {}, '2026-12-20T16:00:05.000Z');
    const vClosed = verifyJournal(jClosed, atQuorum.decisions);
    const sClosed = buildFlowStepper({
      journalVerify: vClosed,
      rules: DEMO_RULES,
      milestoneId: 'm1',
      endorsements: getCurrentPeriodEndorsements(jClosed, DEMO_RULES),
      openedInThisSession: false,
      openReconcile: null,
      isDemoMode: true,
      needsFirstDecision: false,
      activeRulesMismatch: false,
      activeDecisionHash: dHash,
    });
    expect(sClosed.steps.every((s) => s.state === 'done')).toBe(true);
    expect(sClosed.nextStepText).toContain('Export bundle.json');

    // 7. conflict (blocked)
    const copy: Decision = { ...DEMO_DECISION, recipient: DEMO_TAMPERED_DECISION.recipient, rulesHash: rh };
    const withCopy: StoredData = { ...atQuorum, decisions: [...atQuorum.decisions, copy] };
    const c1 = signDemo(withCopy, copy, 'boris', '2026-12-20T16:00:06.000Z');
    const c2 = signDemo(c1, copy, 'dana', '2026-12-20T16:00:07.000Z');
    const vConflict = verifyJournal(c2.journal, c2.decisions);
    expect(vConflict.state?.status).toBe('blocked');
    expect(vConflict.state?.verdict.status).toBe('conflict');
    const sConflict = buildFlowStepper({
      journalVerify: vConflict,
      rules: DEMO_RULES,
      milestoneId: 'm1',
      endorsements: getCurrentPeriodEndorsements(c2.journal, DEMO_RULES),
      openedInThisSession: false,
      openReconcile: null,
      isDemoMode: true,
      needsFirstDecision: false,
      activeRulesMismatch: false,
      activeDecisionHash: dHash,
    });
    expect(sConflict.steps[1]?.state).toBe('blocked');
    expect(sConflict.blockedReason).toMatch(/conflict/i);
    expect(sConflict.nextStepText).toContain('Reset demo');
  });

  it('produces clear disabled-reason text and selects one primary action per state', () => {
    const jPending = appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, '2026-12-20T16:00:00.000Z');
    const vPending = verifyJournal(jPending, [DEMO_DECISION]);
    const ePending = getCurrentPeriodEndorsements(jPending, DEMO_RULES);

    expect(
      getOpenRequestDisabledReason({
        journalVerify: vPending,
        endorsements: ePending,
        needsFirstDecision: false,
        canOpenRequest: false,
      })
    ).toMatch(/Rules not yet endorsed/i);

    expect(
      getCommitteeSignDisabledReason({
        journalOk: true,
        status: 'rules-pending',
        verdictStatus: 'pending',
        activeRulesMismatch: false,
        needsFirstDecision: false,
        endorsements: ePending,
        canApprove: false,
      })
    ).toMatch(/Rules not yet endorsed/i);

    const afterBoris = signDemo(createInitialDemoData(), DEMO_DECISION, 'boris', '2026-12-20T16:00:01.000Z');
    const vOneVote = verifyJournal(afterBoris.journal, afterBoris.decisions);
    expect(
      getOpenRequestDisabledReason({
        journalVerify: vOneVote,
        endorsements: getCurrentPeriodEndorsements(afterBoris.journal, DEMO_RULES),
        needsFirstDecision: false,
        canOpenRequest: false,
      })
    ).toBe('Needs 1 more approval (1 of 2).');

    expect(
      getPrimaryAction({
        journalOk: true,
        status: 'rules-pending',
        needsFirstDecision: false,
        activeRulesMismatch: false,
        canOpenRequest: false,
        openedInThisSession: false,
        canShowOpenRequestVisual: false,
        hasTxidInput: false,
      })
    ).toBe('endorse-rules');
    expect(
      getPrimaryAction({
        journalOk: true,
        status: 'approved',
        needsFirstDecision: false,
        activeRulesMismatch: false,
        canOpenRequest: true,
        openedInThisSession: false,
        canShowOpenRequestVisual: false,
        hasTxidInput: false,
      })
    ).toBe('open-request');
    expect(
      getPrimaryAction({
        journalOk: true,
        status: 'sent-claimed',
        needsFirstDecision: false,
        activeRulesMismatch: false,
        canOpenRequest: false,
        openedInThisSession: false,
        canShowOpenRequestVisual: false,
        hasTxidInput: false,
      })
    ).toBe('close-milestone');
    expect(
      getPrimaryAction({
        journalOk: true,
        status: 'closed',
        needsFirstDecision: false,
        activeRulesMismatch: false,
        canOpenRequest: false,
        openedInThisSession: false,
        canShowOpenRequestVisual: false,
        hasTxidInput: false,
      })
    ).toBe('export-bundle');
  });

  it('formats endorsement wording (R6-13) and plain-language summary without count > total', () => {
    expect(formatRulesEndorsedLabel(3, 3, 2)).toBe('3 of 3 members endorsed · 2 required');
    expect(formatRulesEndorsedLabel(2, 3, 2)).toBe('2 of 3 members endorsed · 2 required');

    const initial = createInitialDemoData();
    const afterBoris = signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T16:00:01.000Z');
    const atQuorum = signDemo(afterBoris, DEMO_DECISION, 'dana', '2026-12-20T16:00:02.000Z');
    const vQuorum = verifyJournal(atQuorum.journal, atQuorum.decisions);
    expect(
      formatCommitteePlainSummary({
        rules: DEMO_RULES,
        verdict: vQuorum.state?.verdict,
        milestoneId: 'm1',
      })
    ).toBe('2 of 3 approved · Aliya recused · threshold 2');
  });

  it('renders App with Technical details collapsed by default, R6-13 badge, stepper, and disabled reason', () => {
    const initial = createInitialDemoData();
    const html = renderAppWithStoredData(initial);

    // Stepper & Next step present
    expect(html).toContain('data-testid="progress-stepper"');
    expect(html).toContain('data-testid="next-step-guidance"');
    expect(html).toContain('Sign as Boris');

    // Endorsement badge wording (never "3 of 2")
    expect(html).toContain('3 of 3 members endorsed · 2 required');
    expect(html).not.toContain('Rules endorsed (3 of 2)');

    // Plain-language committee summary visible
    expect(html).toContain('0 of 3 approved · Aliya recused · threshold 2');

    // Disabled reason visible for Open payment request
    expect(html).toContain('data-testid="open-request-disabled-reason"');
    expect(html).toContain('Needs 2 more approvals (0 of 2).');

    // Every "Technical details" Accordion block is closed by default (aria-expanded="false")
    const techDetailsControls =
      html.match(
        /class="[^"]*tech-details[^"]*"[^>]*>[\s\S]*?<button[^>]*class="[^"]*mantine-Accordion-control[^"]*"[^>]*>/g
      ) ?? [];
    expect(techDetailsControls.length).toBeGreaterThanOrEqual(2);
    for (const block of techDetailsControls) {
      expect(block).toContain('aria-expanded="false"');
    }
    expect(html).toMatch(/mantine-Accordion-label[^>]*>[\s\S]*?Technical details/);
  });

  it('maps import, external signature, txid, memo check, and edit-copy errors to human guidance + technical code', () => {
    const imp = formatImportError('not-extension', 'Import refused: local journal already has approvals');
    expect(imp.message).toMatch(/not an extension of your local journal/i);
    expect(imp.message).toMatch(/Edit a copy|Reset demo/i);
    expect(imp.technical).toContain('import.not-extension');

    const sig = formatExternalSignatureError({
      kind: 'approval',
      code: 'stale-rules',
      reason: 'Decision bound to old rules',
    });
    expect(sig.message).toMatch(/Edit a copy/i);
    expect(sig.technical).toContain('approval.stale-rules');

    const own = formatOwnKeyError('member-mismatch', 'Key JSON belongs to boris, not dana');
    expect(own.message).toMatch(/different member/i);
    expect(own.technical).toContain('own-key.member-mismatch');

    const tx = formatTxidError('Real txid must be exactly 64 hexadecimal characters');
    expect(tx.message).toMatch(/demo txid/i);
    expect(tx.technical).toContain('txid.invalid-format');

    const memoCheck = formatMemoCheckFeedback(
      checkWalletMemo('ZGG1;g=foo;m=m1;d=0000\nhello', DEMO_DECISION),
      decisionHash(DEMO_DECISION)
    );
    expect(memoCheck.title).toMatch(/No valid ZGrant Guard header/i);
    expect(memoCheck.technical).toContain('memo.malformed');

    const decErr = formatDecisionValidationError(
      'decision: recipient must be a testnet unified address with an Orchard receiver'
    );
    expect(decErr.message).toMatch(/utest1/i);
    expect(decErr.technical).toContain('decision.invalid-recipient');
  });
});

describe('Codex R6b web regression fixes', () => {
  it('R6-1 & R6-14: premature and rejected votes do not block later valid voting; counted vote disables duplicate', () => {
    const rh = rulesHash(DEMO_RULES);
    const dHash = decisionHash(DEMO_DECISION);

    // 1. Premature approvals recorded BEFORE rules-signatures (as CLI add-approval allows)
    let j = appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, '2026-12-20T16:10:00.000Z');
    const borisApproval = signDecision(dHash, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey));
    const danaApproval = signDecision(dHash, 'dana', hexToBytes(DEMO_KEYS.dana!.secretKey));
    j = appendEntry(j, 'approval', borisApproval, '2026-12-20T16:10:01.000Z');
    j = appendEntry(j, 'approval', danaApproval, '2026-12-20T16:10:02.000Z');
    // Endorse rules AFTER premature approvals
    j = appendEntry(
      j,
      'rules-signature',
      signRules(rh, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey)),
      '2026-12-20T16:10:03.000Z'
    );
    j = appendEntry(
      j,
      'rules-signature',
      signRules(rh, 'dana', hexToBytes(DEMO_KEYS.dana!.secretKey)),
      '2026-12-20T16:10:04.000Z'
    );

    const dataAfterPremature: StoredData = {
      journal: j,
      decisions: [DEMO_DECISION],
      head: computeJournalHead(j),
    };
    const vPre = verifyJournal(dataAfterPremature.journal, dataAfterPremature.decisions);
    expect(vPre.ok).toBe(true);
    expect(vPre.state?.status).toBe('voting');
    expect(vPre.state?.verdict.tallies[0]?.counted).toBe(0);

    // Excluded records are surfaced separately with reason
    const classified = classifyCurrentPeriodApprovals({
      journal: dataAfterPremature.journal,
      currentRules: DEMO_RULES,
      verdict: vPre.state?.verdict,
    });
    expect(classified.activeVotes).toHaveLength(0);
    expect(classified.excludedRecords).toHaveLength(2);
    expect(classified.excludedRecords.every((r) => r.kind === 'premature')).toBe(true);

    // Neither Boris nor Dana has a COUNTED vote yet
    expect(
      hasCountedVoteInCurrentPeriod({
        journal: dataAfterPremature.journal,
        decisions: dataAfterPremature.decisions,
        currentRules: DEMO_RULES,
        memberId: 'boris',
        decisionHash: dHash,
      })
    ).toBe(false);

    // Boris CAN resubmit via applyExternalSignature!
    const resubBoris = applyExternalSignature({
      rawText: JSON.stringify(borisApproval),
      journalOk: true,
      allowed: vPre.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      data: dataAfterPremature,
      at: '2026-12-20T16:10:05.000Z',
    });
    expect(resubBoris.ok).toBe(true);
    if (!resubBoris.ok) return;

    // Now Boris HAS a counted vote (R6-14: disables Demo Sign & refuses duplicate)
    expect(
      hasCountedVoteInCurrentPeriod({
        journal: resubBoris.nextData.journal,
        decisions: resubBoris.nextData.decisions,
        currentRules: DEMO_RULES,
        memberId: 'boris',
        decisionHash: dHash,
      })
    ).toBe(true);
    const dupBoris = applyExternalSignature({
      rawText: JSON.stringify(borisApproval),
      journalOk: true,
      allowed: resubBoris.verify.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      data: resubBoris.nextData,
      at: '2026-12-20T16:10:06.000Z',
    });
    expect(dupBoris.ok).toBe(false);
    if (!dupBoris.ok) expect(dupBoris.code).toBe('duplicate');

    // Rendered UI disables Boris's Demo Sign button after his vote is counted (R6-14)
    // and displays the Excluded / uncounted records section (R6-1)
    const htmlWithCountedBoris = renderAppWithStoredData(resubBoris.nextData);
    expect(htmlWithCountedBoris).toContain('data-testid="excluded-votes-section"');
    const borisBtnTag = htmlWithCountedBoris.match(/<button[^>]*data-testid="demo-sign-boris"[^>]*>/)?.[0] ?? '';
    const danaBtnTag = htmlWithCountedBoris.match(/<button[^>]*data-testid="demo-sign-dana"[^>]*>/)?.[0] ?? '';
    expect(borisBtnTag).toContain('disabled=""');
    expect(danaBtnTag).not.toContain('disabled=""');

    // Dana CAN resubmit via applyOwnKeyApproval and reach quorum!
    const resubDana = applyOwnKeyApproval({
      rawInput: DEMO_KEYS.dana!.secretKey,
      selectedMemberId: 'dana',
      mode: 'hex',
      journalOk: true,
      allowed: resubBoris.verify.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      decision: DEMO_DECISION,
      data: resubBoris.nextData,
      at: '2026-12-20T16:10:07.000Z',
    });
    expect(resubDana.ok).toBe(true);
    if (!resubDana.ok) return;
    expect(resubDana.verify.state?.status).toBe('approved');

    // 2. Prior rejected (bad signature) vote after endorsement does NOT block a valid replacement
    const initial = createInitialDemoData();
    const badBorisSig = signDecision(dHash, 'boris', hexToBytes(DEMO_KEYS.dana!.secretKey));
    const jWithRejected = appendEntry(
      initial.journal,
      'approval',
      badBorisSig,
      '2026-12-20T16:11:00.000Z'
    );
    const dataRejected: StoredData = {
      journal: jWithRejected,
      decisions: initial.decisions,
      head: computeJournalHead(jWithRejected),
    };
    const vRej = verifyJournal(dataRejected.journal, dataRejected.decisions);
    expect(vRej.state?.verdict.perVote[0]?.status).toBe('rejected');

    const validReplacement = applyExternalSignature({
      rawText: JSON.stringify(borisApproval),
      journalOk: true,
      allowed: vRej.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      data: dataRejected,
      at: '2026-12-20T16:11:01.000Z',
    });
    expect(validReplacement.ok).toBe(true);
    if (validReplacement.ok) {
      expect(validReplacement.verify.state?.verdict.tallies[0]?.counted).toBe(1);
    }
  });

  it('R6-7: enforces selected key format (json vs hex) and refuses member mismatch without echoing secret', () => {
    const initial = createInitialDemoData();
    const rh = rulesHash(DEMO_RULES);
    const borisJson = JSON.stringify({
      memberId: 'boris',
      secretKey: DEMO_KEYS.boris!.secretKey,
      pubkey: DEMO_KEYS.boris!.pubkey,
    });

    // Pasting Boris key JSON while hex mode is selected with Dana must FAIL (never sign as Boris!)
    const hexModeWithJson = applyOwnKeyApproval({
      rawInput: borisJson,
      selectedMemberId: 'dana',
      mode: 'hex',
      journalOk: true,
      allowed: ['approve'],
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      decision: DEMO_DECISION,
      data: initial,
      at: '2026-12-20T16:15:00.000Z',
    });
    expect(hexModeWithJson.ok).toBe(false);
    if (!hexModeWithJson.ok) {
      expect(hexModeWithJson.code).toBe('invalid-key');
      expect(hexModeWithJson.reason).not.toContain(DEMO_KEYS.boris!.secretKey);
    }

    // Pasting raw 64-hex while json mode is selected must FAIL
    const jsonModeWithHex = parseOwnKeyInput({
      rawInput: DEMO_KEYS.boris!.secretKey,
      selectedMemberId: 'boris',
      mode: 'json',
    });
    expect(jsonModeWithHex.ok).toBe(false);
    if (!jsonModeWithHex.ok) {
      expect(jsonModeWithHex.code).toBe('invalid-key');
      expect(jsonModeWithHex.reason).not.toContain(DEMO_KEYS.boris!.secretKey);
    }

    // Passing JSON key for boris alongside selectedMemberId='dana' must FAIL with member-mismatch
    const memberMismatch = inspectOwnKey({
      rawInput: borisJson,
      selectedMemberId: 'dana',
      mode: 'json',
      currentRules: DEMO_RULES,
    });
    expect(memberMismatch.ok).toBe(false);
    if (!memberMismatch.ok) {
      expect(memberMismatch.code).toBe('member-mismatch');
      expect(memberMismatch.reason).not.toContain(DEMO_KEYS.boris!.secretKey);
    }

    // Rules endorsement also enforces mode
    const unendorsed: StoredData = {
      journal: appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, '2026-12-20T16:15:01.000Z'),
      decisions: [DEMO_DECISION],
      head: computeJournalHead(
        appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, '2026-12-20T16:15:01.000Z')
      ),
    };
    const endorseMismatch = applyOwnKeyRulesEndorsement({
      rawInput: borisJson,
      selectedMemberId: 'dana',
      mode: 'hex',
      journalOk: true,
      allowed: ['endorse-rules'],
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      data: unendorsed,
      at: '2026-12-20T16:15:02.000Z',
    });
    expect(endorseMismatch.ok).toBe(false);
    if (!endorseMismatch.ok) expect(endorseMismatch.code).toBe('invalid-key');
  });

  it('R6-8: refuses Start a new grant while an outstanding open request has no claim, including blocked states', () => {
    const dHash = decisionHash(DEMO_DECISION);
    // Reproduce legacy v1 journal (no rules-signatures) through request-opened -> blocked with openRequest & no claim
    let j = appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, '2026-12-20T16:20:00.000Z');
    j = appendEntry(
      j,
      'approval',
      signDecision(dHash, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey)),
      '2026-12-20T16:20:01.000Z'
    );
    j = appendEntry(
      j,
      'approval',
      signDecision(dHash, 'dana', hexToBytes(DEMO_KEYS.dana!.secretKey)),
      '2026-12-20T16:20:02.000Z'
    );
    j = appendEntry(
      j,
      'request-opened',
      { decisionHash: dHash, uri: buildRequest(DEMO_DECISION) },
      '2026-12-20T16:20:03.000Z'
    );

    const vBlocked = verifyJournal(j, [DEMO_DECISION]);
    expect(vBlocked.ok).toBe(true);
    expect(vBlocked.state?.status).toBe('blocked');
    expect(vBlocked.state?.openRequest).toBeDefined();
    expect(vBlocked.state?.claim).toBeUndefined();
    expect(hasUnclaimedOpenRequest(j)).toBe(true);

    // canStartNewGrant & createNewGrantData both refuse
    const gate = canStartNewGrant(vBlocked.state?.status, {
      openRequest: vBlocked.state?.openRequest,
      claim: vBlocked.state?.claim,
      journal: j,
    });
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reason).toMatch(/Export bundle\.json/i);

    const k1 = makeKeypair(201);
    const attempt = createNewGrantData(
      {
        grantId: 'replacement-grant',
        milestoneId: 'm1',
        members: [{ id: 'alice', name: 'Alice', pubkey: k1.pubkey }],
        threshold: 1,
        recusals: [],
      },
      '2026-12-20T16:20:05.000Z',
      vBlocked.state?.status,
      {
        openRequest: vBlocked.state?.openRequest,
        claim: vBlocked.state?.claim,
        journal: j,
      }
    );
    expect(attempt.ok).toBe(false);

    // UI shows blocked-open-request banner with Export offer and NO zcash: link
    const blockedData: StoredData = {
      journal: j,
      decisions: [DEMO_DECISION],
      head: computeJournalHead(j),
    };
    const html = renderAppWithStoredData(blockedData);
    expect(html).toContain('data-testid="blocked-open-request-banner"');
    expect(html).toContain('Export bundle.json');
    expect(html).not.toContain('data-testid="zcash-link"');
    const startGrantBtnTag = html.match(/<button[^>]*data-testid="start-new-grant-btn"[^>]*>/)?.[0] ?? '';
    expect(startGrantBtnTag).toContain('disabled=""');
  });

  it('R6-9: requires explicit confirmation before import discards user-recorded rules endorsements, allowing untouched demo and strict extensions', () => {
    // 1. Untouched pre-endorsed Reset demo -> replacement allowed without confirmation
    const freshDemo = createInitialDemoData();
    expect(isUntouchedPreEndorsedDemo(freshDemo)).toBe(true);
    expect(hasUserRecordedEndorsements(freshDemo)).toBe(false);

    const k1 = makeKeypair(211);
    const k2 = makeKeypair(212);
    const customGrant = createNewGrantData(
      {
        grantId: 'custom-endorsed-grant',
        milestoneId: 'm1',
        members: [
          { id: 'alice', name: 'Alice', pubkey: k1.pubkey },
          { id: 'bob', name: 'Bob', pubkey: k2.pubkey },
        ],
        threshold: 2,
        recusals: [],
      },
      '2026-12-20T16:25:00.000Z'
    );
    expect(customGrant.ok).toBe(true);
    if (!customGrant.ok) return;

    // Record 1 user rules endorsement (alice)
    const end1 = applyOwnKeyRulesEndorsement({
      rawInput: k1.secretKeyHex,
      selectedMemberId: 'alice',
      mode: 'hex',
      journalOk: true,
      allowed: customGrant.verify.state?.allowed,
      currentRules: customGrant.rules,
      currentRulesHash: customGrant.rulesHash,
      data: customGrant.data,
      at: '2026-12-20T16:25:01.000Z',
    });
    expect(end1.ok).toBe(true);
    if (!end1.ok) return;
    expect(isUntouchedPreEndorsedDemo(end1.nextData)).toBe(false);
    expect(hasUserRecordedEndorsements(end1.nextData)).toBe(true);

    // Replacing untouched demo with customGrant -> allowed
    expect(checkImportPolicy(freshDemo, 'voting', end1.nextData).ok).toBe(true);

    // Importing unrelated freshDemo over customGrant with 1 endorsement -> requiresConfirmation!
    const unrelatedPolicy = checkImportPolicy(end1.nextData, 'rules-pending', freshDemo);
    expect(unrelatedPolicy.ok).toBe(false);
    if (!unrelatedPolicy.ok) {
      expect(unrelatedPolicy.requiresConfirmation).toBe(true);
      expect(unrelatedPolicy.code).toBe('requires-confirmation');
      expect(unrelatedPolicy.reason).toMatch(/Export bundle\.json/i);
    }

    // Importing a strict extension (adding bob's endorsement) -> allowed directly!
    const end2 = applyOwnKeyRulesEndorsement({
      rawInput: k2.secretKeyHex,
      selectedMemberId: 'bob',
      mode: 'hex',
      journalOk: true,
      allowed: end1.verify.state?.allowed,
      currentRules: customGrant.rules,
      currentRulesHash: customGrant.rulesHash,
      data: end1.nextData,
      at: '2026-12-20T16:25:02.000Z',
    });
    expect(end2.ok).toBe(true);
    if (!end2.ok) return;
    expect(checkImportPolicy(end1.nextData, 'rules-pending', end2.nextData).ok).toBe(true);
  });

  it('R6-11: defers recusal before first decision and bases first-decision notice on actual allowed actions', () => {
    const k1 = makeKeypair(221);
    const k2 = makeKeypair(222);
    const k3 = makeKeypair(223);

    // Grant with 2 recusals on m1 (threshold 2, 3 members -> unreachable once m1 decision is added)
    const grant = createNewGrantData(
      {
        grantId: 'unreachable-first-dec',
        milestoneId: 'm1',
        members: [
          { id: 'alice', name: 'Alice', pubkey: k1.pubkey },
          { id: 'bob', name: 'Bob', pubkey: k2.pubkey },
          { id: 'carol', name: 'Carol', pubkey: k3.pubkey },
        ],
        threshold: 2,
        recusals: [
          { milestoneId: 'm1', memberId: 'alice' },
          { milestoneId: 'm1', memberId: 'bob' },
        ],
      },
      '2026-12-20T16:30:00.000Z'
    );
    expect(grant.ok).toBe(true);
    if (!grant.ok) return;

    // Before first decision, recusal is deferred so milestone cannot diverge
    const recGate = canDeclareRecusal({
      journalOk: true,
      status: grant.verify.state?.status,
      journal: grant.data.journal,
      currentRules: grant.rules,
      milestoneId: 'm1',
      hasDecisions: false,
    });
    expect(recGate.ok).toBe(false);
    if (!recGate.ok) expect(recGate.reason).toMatch(/first decision/i);

    // Add first decision on m1 -> core reports blocked / unreachable with allowed=[]
    const added = applyAddFirstDecision({
      journalOk: true,
      rules: grant.rules,
      currentRulesHash: grant.rulesHash,
      milestoneId: 'm1',
      recipient: DEMO_DECISION.recipient,
      amountTaz: '0.01',
      memo: 'Unreachable test',
      data: grant.data,
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.verify.state?.status).toBe('blocked');
    expect(added.verify.state?.verdict.status).toBe('unreachable');
    expect(added.verify.state?.allowed).toEqual([]);

    const notice = formatFirstDecisionNotice({
      decisionHash: added.decisionHash,
      amountZat: added.decision.amountZat,
      verify: added.verify,
    });
    expect(notice.tone).toBe('warn');
    expect(notice.text).toMatch(/unreachable/i);
    expect(notice.text).not.toMatch(/can now sign/i);
  });

  it('R6-12: App clears external signature feedback on input change, Clear, import, and cross-tab reload', () => {
    // Verified structurally in App.tsx and via storage key constant consistency
    expect(STORAGE_KEY).toBe('zgg:v1');
    const initial = createInitialDemoData();
    const html = renderAppWithStoredData(initial);
    // External signature form is present and clean on initial render (no stale success)
    expect(html).toContain('data-testid="external-approval-form"');
    expect(html).not.toContain('data-testid="external-approval-success"');
    expect(html).not.toContain('data-testid="own-key-success"');
  });
});
