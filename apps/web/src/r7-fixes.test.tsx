import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  appendEntry,
  buildRequest,
  bytesToHexLower,
  decisionHash,
  hexToBytes,
  rulesHash,
  signDecision,
  signRules,
  verifyJournal,
} from './core.ts';
import type { Decision, Rules } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS, DEMO_RULES, DEMO_TAMPERED_DECISION } from './demo-fixtures.ts';
import {
  MILESTONE_DRAFT_KEY,
  STORAGE_KEY,
  checkImportPolicy,
  clearMilestoneDraft,
  computeJournalHead,
  createInitialDemoData,
  evaluatePendingImportConfirmation,
  readMilestoneDraft,
  readStorageSnapshot,
  saveMilestoneDraft,
  saveStoredData,
} from './storage.ts';
import type { StoredData } from './storage.ts';
import {
  applyDeclareRecusal,
  applyExternalSignature,
  getCurrentPeriodEndorsements,
  hasCountedVoteInCurrentPeriod,
} from './real-mode.ts';
import {
  applyAddFirstDecision,
  applyOwnKeyRulesEndorsement,
  createNewGrantData,
} from './grant-flow.ts';
import {
  buildFlowStepper,
  formatApprovalSuccess,
  getCommitteeSignDisabledReason,
  getEditCopySource,
  getMarkSentDisabledReason,
  getOpenRequestDisabledReason,
  getPrimaryAction,
} from './ux-guidance.ts';
import { formatImportError, formatTxidError } from './ux-errors.ts';
import { App } from './App.tsx';
import { en } from './i18n/en.ts';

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

function shortHash(hex: string): string {
  if (hex.length <= 18) return hex;
  return `${hex.slice(0, 10)}…${hex.slice(-8)}`;
}

function renderAppWithStorage(store: Storage): string {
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

describe('Codex R7 web regression fixes', () => {
  it('R7-1: pending import confirmation is invalidated by a vote, an open request, a claim, and a close; confirm is refused and the journal stays unchanged', () => {
    const k1 = makeKeypair(301);
    const k2 = makeKeypair(302);
    const grant = createNewGrantData(
      {
        grantId: 'r7-1-grant',
        milestoneId: 'm1',
        members: [
          { id: 'alice', name: 'Alice', pubkey: k1.pubkey },
          { id: 'bob', name: 'Bob', pubkey: k2.pubkey },
        ],
        threshold: 2,
        recusals: [],
      },
      '2026-12-20T17:00:00.000Z'
    );
    if (!grant.ok) throw new Error('grant creation failed');
    const added = applyAddFirstDecision({
      journalOk: true,
      rules: grant.rules,
      currentRulesHash: grant.rulesHash,
      milestoneId: 'm1',
      recipient: DEMO_DECISION.recipient,
      amountTaz: '0.01',
      memo: 'R7-1 test',
      data: grant.data,
    });
    if (!added.ok) throw new Error('first decision failed');

    // Local journal with ONE user-recorded endorsement -> unrelated import needs confirmation.
    const endAlice = applyOwnKeyRulesEndorsement({
      rawInput: k1.secretKeyHex,
      selectedMemberId: 'alice',
      mode: 'hex',
      journalOk: true,
      allowed: ['endorse-rules'],
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: added.nextData,
      at: '2026-12-20T17:00:01.000Z',
    });
    if (!endAlice.ok) throw new Error('endorsement failed');
    const local0 = endAlice.nextData;
    const imported = createInitialDemoData();
    const policy = checkImportPolicy(local0, 'rules-pending', imported);
    expect(policy.ok).toBe(false);
    if (policy.ok) throw new Error('policy unexpectedly allowed the import');
    expect(policy.requiresConfirmation).toBe(true);

    const store = createMemoryStorage();
    const s0 = saveStoredData(local0, null, store);
    if (!s0.ok) throw new Error('seed failed');
    const snap0 = readStorageSnapshot(store);

    // Unchanged snapshot: confirmation re-runs the policy and applies (the user
    // explicitly approved exactly this requires-confirmation outcome).
    expect(
      evaluatePendingImportConfirmation({
        current: snap0,
        bound: { token: snap0.token, raw: snap0.raw },
        importedData: imported,
      })
    ).toEqual({ action: 'apply' });

    const confirmBound = { token: snap0.token, raw: snap0.raw };
    const expectStaleAndUnchanged = (expectedRaw: string) => {
      const check = evaluatePendingImportConfirmation({
        current: readStorageSnapshot(store),
        bound: confirmBound,
        importedData: imported,
      });
      expect(check.action).toBe('stale');
      expect(store.getItem(STORAGE_KEY)).toBe(expectedRaw);
    };

    // 1. External vote mutation invalidates the prompt.
    const endBob = applyOwnKeyRulesEndorsement({
      rawInput: k2.secretKeyHex,
      selectedMemberId: 'bob',
      mode: 'hex',
      journalOk: true,
      allowed: endAlice.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: local0,
      at: '2026-12-20T17:00:02.000Z',
    });
    if (!endBob.ok) throw new Error('bob endorsement failed');
    const voteAlice = applyExternalSignature({
      rawText: JSON.stringify(signDecision(added.decisionHash, 'alice', k1.secretKey)),
      journalOk: true,
      allowed: endBob.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: endBob.nextData,
      at: '2026-12-20T17:00:03.000Z',
    });
    if (!voteAlice.ok || voteAlice.kind !== 'approval') throw new Error('alice vote failed');
    const s1 = saveStoredData(voteAlice.nextData, s0.raw, store);
    if (!s1.ok) throw new Error('CAS after vote failed');
    expectStaleAndUnchanged(s1.raw);

    // 2. Opening the payment request invalidates the prompt.
    const voteBob = applyExternalSignature({
      rawText: JSON.stringify(signDecision(added.decisionHash, 'bob', k2.secretKey)),
      journalOk: true,
      allowed: voteAlice.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: voteAlice.nextData,
      at: '2026-12-20T17:00:04.000Z',
    });
    if (!voteBob.ok || voteBob.kind !== 'approval') throw new Error('bob vote failed');
    const jReq = appendEntry(
      voteBob.nextData.journal,
      'request-opened',
      { decisionHash: added.decisionHash, uri: buildRequest(added.decision) },
      '2026-12-20T17:00:05.000Z'
    );
    const dataOpen: StoredData = {
      journal: jReq,
      decisions: voteBob.nextData.decisions,
      head: computeJournalHead(jReq),
    };
    const s2 = saveStoredData(dataOpen, s1.raw, store);
    if (!s2.ok) throw new Error('CAS after open failed');
    expectStaleAndUnchanged(s2.raw);

    // 3. Claiming payment invalidates the prompt.
    const jPaid = appendEntry(
      dataOpen.journal,
      'paid-claimed',
      { txid: 'ab'.repeat(32), demo: false },
      '2026-12-20T17:00:06.000Z'
    );
    const dataPaid: StoredData = {
      journal: jPaid,
      decisions: dataOpen.decisions,
      head: computeJournalHead(jPaid),
    };
    const s3 = saveStoredData(dataPaid, s2.raw, store);
    if (!s3.ok) throw new Error('CAS after claim failed');
    expectStaleAndUnchanged(s3.raw);

    // 4. Closing the milestone invalidates the prompt.
    const jClosed = appendEntry(dataPaid.journal, 'closed', {}, '2026-12-20T17:00:07.000Z');
    const dataClosed: StoredData = {
      journal: jClosed,
      decisions: dataPaid.decisions,
      head: computeJournalHead(jClosed),
    };
    const s4 = saveStoredData(dataClosed, s3.raw, store);
    if (!s4.ok) throw new Error('CAS after close failed');
    expectStaleAndUnchanged(s4.raw);

    // With the closed snapshot as the bound snapshot, the re-run policy hard-refuses.
    const snapClosed = readStorageSnapshot(store);
    const closedCheck = evaluatePendingImportConfirmation({
      current: snapClosed,
      bound: { token: snapClosed.token, raw: snapClosed.raw },
      importedData: imported,
    });
    expect(closedCheck.action).toBe('refuse');
    if (closedCheck.action === 'refuse') expect(closedCheck.code).toBe('closed');
  });

  it('R7-2: voting guidance uses the ACTIVE decision hash for counts, remaining approvals and suggested signers, and flags members who signed another version', () => {
    const rh = rulesHash(DEMO_RULES);
    const dHash = decisionHash(DEMO_DECISION);
    const initial = createInitialDemoData();
    const afterBoris = signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T17:10:01.000Z');

    const copy: Decision = {
      ...DEMO_DECISION,
      recipient: DEMO_TAMPERED_DECISION.recipient,
      rulesHash: rh,
    };
    const copyHash = decisionHash(copy);
    const data: StoredData = {
      journal: afterBoris.journal,
      decisions: [DEMO_DECISION, copy],
      head: afterBoris.head,
    };
    const verify = verifyJournal(data.journal, data.decisions);
    expect(verify.ok).toBe(true);
    expect(verify.state?.status).toBe('voting');
    expect(verify.state?.verdict.tallies.find((t) => t.decisionHash === copyHash)?.counted).toBe(0);

    const stepper = buildFlowStepper(
      {
        journalVerify: verify,
        rules: DEMO_RULES,
        milestoneId: 'm1',
        endorsements: getCurrentPeriodEndorsements(data.journal, DEMO_RULES),
        openedInThisSession: false,
        openReconcile: null,
        isDemoMode: true,
        needsFirstDecision: false,
        activeRulesMismatch: false,
        activeDecisionHash: copyHash,
      },
      en
    );

    // Count, remaining approvals and suggestions all follow the active (copy) hash.
    expect(stepper.steps[1]?.label).toBe('Votes (0 of 2)');
    expect(stepper.nextStepText).toContain('2 more approvals');
    expect(stepper.nextStepText).not.toContain('1 more approval');
    expect(stepper.nextStepText).toContain('Sign as Boris');
    // Boris signed the ORIGINAL: he is flagged, not silently borrowed from.
    expect(stepper.equivocationNote).toContain('Boris');
    expect(stepper.equivocationNote).toMatch(/equivocation/i);

    // The open-request disabled reason uses the same active-hash count.
    expect(
      getOpenRequestDisabledReason(
        {
          journalVerify: verify,
          endorsements: getCurrentPeriodEndorsements(data.journal, DEMO_RULES),
          needsFirstDecision: false,
          canOpenRequest: false,
          activeDecisionHash: copyHash,
        },
        en
      )
    ).toBe('Needs 2 more approvals (0 of 2).');
    expect(
      getOpenRequestDisabledReason(
        {
          journalVerify: verify,
          endorsements: getCurrentPeriodEndorsements(data.journal, DEMO_RULES),
          needsFirstDecision: false,
          canOpenRequest: false,
          activeDecisionHash: dHash,
        },
        en
      )
    ).toBe('Needs 1 more approval (1 of 2).');

    expect(
      getPrimaryAction({
        journalOk: true,
        status: 'voting',
        needsFirstDecision: false,
        activeRulesMismatch: false,
        canOpenRequest: false,
        openedInThisSession: false,
        canShowOpenRequestVisual: false,
        hasTxidInput: false,
      })
    ).toBe('sign-vote');
  });

  it('R7-3: approval success messages show the signed version short hash for own-key and external signatures', () => {
    const copy: Decision = {
      ...DEMO_DECISION,
      recipient: DEMO_TAMPERED_DECISION.recipient,
      rulesHash: rulesHash(DEMO_RULES),
    };
    const copyHash = decisionHash(copy);

    const own = formatApprovalSuccess(
      {
        scope: 'own-key',
        memberName: 'Boris',
        decisionHash: copyHash,
        isRecused: false,
        milestoneId: 'm1',
      },
      en
    );
    expect(own.title).toBe(`Signed decision ${shortHash(copyHash)} as Boris`);
    expect(own.detail).toMatch(/Appended to the hash-chained journal/);

    const external = formatApprovalSuccess(
      {
        scope: 'external',
        memberName: 'Boris',
        decisionHash: copyHash,
        isRecused: true,
        milestoneId: 'm1',
      },
      en
    );
    expect(external.title).toBe(`Approval for decision ${shortHash(copyHash)} verified for Boris`);
    expect(external.detail).toMatch(/recused/i);

    // The success callouts never render on a clean initial state (no stale feedback).
    const html = renderAppWithStorage((() => {
      const store = createMemoryStorage();
      const saved = saveStoredData(createInitialDemoData(), null, store);
      if (!saved.ok) throw new Error('seed failed');
      return store;
    })());
    expect(html).not.toContain('data-testid="own-key-success"');
    expect(html).not.toContain('data-testid="external-approval-success"');
  });

  it('R7-4: selected decision details show and copy its bound rulesHash; current rules hash is shown separately with a mismatch note', () => {
    const rhA = rulesHash(DEMO_RULES);
    const decisionA: Decision = { ...DEMO_DECISION, rulesHash: rhA };
    const rulesB: Rules = {
      ...DEMO_RULES,
      recusals: [...DEMO_RULES.recusals, { milestoneId: 'm1', memberId: 'boris' }],
    };
    const rhB = rulesHash(rulesB);
    const journal = appendEntry(
      appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, '2026-12-20T17:20:00.000Z'),
      'rules-fixed',
      { rules: rulesB },
      '2026-12-20T17:20:01.000Z'
    );
    const data: StoredData = {
      journal,
      decisions: [decisionA],
      head: computeJournalHead(journal),
    };
    const verify = verifyJournal(data.journal, data.decisions);
    expect(verify.ok).toBe(true);
    expect(verify.state?.verdict.rulesHash).toBe(rhB);

    const store = createMemoryStorage();
    const saved = saveStoredData(data, null, store);
    if (!saved.ok) throw new Error('seed failed');
    const html = renderAppWithStorage(store);

    // Bound hash (A) is shown for the decision; current hash (B) separately.
    expect(html).toContain('rulesHash (bound to this decision)');
    expect(html).toContain('current rulesHash');
    expect(html).toContain(rhA);
    expect(html).toContain(rhB);
    expect(html).toContain('data-testid="bound-rules-mismatch-note"');
  });

  it('R7-5: reconciliation shows a read-only summary of the open request from openRequestEntry and keeps link/QR hidden after reload', () => {
    const rh = rulesHash(DEMO_RULES);
    const copy: Decision = {
      ...DEMO_DECISION,
      recipient: DEMO_TAMPERED_DECISION.recipient,
      rulesHash: rh,
    };
    const copyHash = decisionHash(copy);
    const initial = createInitialDemoData();
    const voteBoris = signDemo(initial, copy, 'boris', '2026-12-20T17:30:01.000Z');
    const atQuorum = signDemo(voteBoris, copy, 'dana', '2026-12-20T17:30:02.000Z');
    const jOpen = appendEntry(
      atQuorum.journal,
      'request-opened',
      { decisionHash: copyHash, uri: buildRequest(copy) },
      '2026-12-20T17:30:03.000Z'
    );
    const data: StoredData = {
      journal: jOpen,
      decisions: [DEMO_DECISION, copy],
      head: computeJournalHead(jOpen),
    };
    const verify = verifyJournal(data.journal, data.decisions);
    expect(verify.ok).toBe(true);
    expect(verify.state?.status).toBe('request-open');

    const store = createMemoryStorage();
    const saved = saveStoredData(data, null, store);
    if (!saved.ok) throw new Error('seed failed');
    const html = renderAppWithStorage(store);

    // Read-only identity of the outstanding payment during reconciliation.
    expect(html).toContain('data-testid="reconciliation-banner"');
    expect(html).toContain('data-testid="open-request-summary"');
    expect(html).toContain(DEMO_TAMPERED_DECISION.recipient);
    expect(html).toContain(shortHash(copyHash));
    expect(html).toContain('data-testid="open-request-mismatch-warn"');
    // Link and QR stay hidden after reload.
    expect(html).not.toContain('data-testid="zcash-link"');
  });

  it('R7-6: terminal, blocked and payment states take priority over stale-rules advice; only enabled actions are recommended', () => {
    // Closed journal with a stale version selected -> "closed", never "Edit a copy".
    expect(
      getCommitteeSignDisabledReason(
        {
          journalOk: true,
          status: 'closed',
          verdictStatus: 'pending',
          activeRulesMismatch: true,
          needsFirstDecision: false,
          endorsements: null,
          canApprove: false,
        },
        en
      )
    ).toBe('Milestone is closed — no further approvals allowed.');
    expect(
      getCommitteeSignDisabledReason(
        {
          journalOk: true,
          status: 'sent-claimed',
          verdictStatus: 'pending',
          activeRulesMismatch: true,
          needsFirstDecision: false,
          endorsements: null,
          canApprove: false,
        },
        en
      )
    ).toMatch(/marked as sent/i);
    expect(
      getCommitteeSignDisabledReason(
        {
          journalOk: true,
          status: 'blocked',
          verdictStatus: 'conflict',
          activeRulesMismatch: true,
          needsFirstDecision: false,
          endorsements: null,
          canApprove: false,
        },
        en
      )
    ).toMatch(/conflict/i);
    expect(
      getCommitteeSignDisabledReason(
        {
          journalOk: true,
          status: 'blocked',
          verdictStatus: 'unreachable',
          activeRulesMismatch: true,
          needsFirstDecision: false,
          endorsements: null,
          canApprove: false,
        },
        en
      )
    ).toMatch(/unreachable/i);

    // Stale-rules advice survives only in voting, where Edit a copy is enabled.
    expect(
      getCommitteeSignDisabledReason(
        {
          journalOk: true,
          status: 'voting',
          verdictStatus: 'pending',
          activeRulesMismatch: true,
          needsFirstDecision: false,
          endorsements: null,
          canApprove: false,
        },
        en
      )
    ).toContain('Edit a copy');

    expect(
      getPrimaryAction({
        journalOk: true,
        status: 'closed',
        needsFirstDecision: false,
        activeRulesMismatch: true,
        canOpenRequest: false,
        openedInThisSession: false,
        canShowOpenRequestVisual: false,
        hasTxidInput: false,
      })
    ).toBe('export-bundle');

    // Non-extension import during request-open recommends reconciliation, not Edit a copy.
    const reqOpenMsg = formatImportError('not-extension', 'local journal already has a request', en, {
      localStatus: 'request-open',
    }).message;
    expect(reqOpenMsg).toMatch(/reconcil/i);
    expect(reqOpenMsg).not.toMatch(/Edit a copy/i);
    expect(
      formatImportError('not-extension', 'local journal already has approvals', en).message
    ).toContain('Edit a copy');

    // UI: a CLOSED milestone with a stale version selected shows the terminal
    // mismatch note and the closed sign reason — never an Edit-a-copy instruction.
    const rhA = rulesHash(DEMO_RULES);
    const rulesB: Rules = {
      ...DEMO_RULES,
      recusals: [...DEMO_RULES.recusals, { milestoneId: 'm2', memberId: 'boris' }],
    };
    const rhB = rulesHash(rulesB);
    const decisionA: Decision = { ...DEMO_DECISION, rulesHash: rhA };
    const decisionB: Decision = { ...DEMO_DECISION, rulesHash: rhB };
    const dBHash = decisionHash(decisionB);
    let j = appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, '2026-12-20T17:25:00.000Z');
    for (const m of ['aliya', 'boris', 'dana']) {
      j = appendEntry(
        j,
        'rules-signature',
        signRules(rhA, m, hexToBytes(DEMO_KEYS[m]!.secretKey)),
        '2026-12-20T17:25:01.000Z'
      );
    }
    j = appendEntry(j, 'rules-fixed', { rules: rulesB }, '2026-12-20T17:25:02.000Z');
    for (const m of ['boris', 'dana']) {
      j = appendEntry(
        j,
        'rules-signature',
        signRules(rhB, m, hexToBytes(DEMO_KEYS[m]!.secretKey)),
        '2026-12-20T17:25:03.000Z'
      );
    }
    j = appendEntry(
      j,
      'approval',
      signDecision(dBHash, 'boris', hexToBytes(DEMO_KEYS.boris!.secretKey)),
      '2026-12-20T17:25:04.000Z'
    );
    j = appendEntry(
      j,
      'approval',
      signDecision(dBHash, 'dana', hexToBytes(DEMO_KEYS.dana!.secretKey)),
      '2026-12-20T17:25:05.000Z'
    );
    j = appendEntry(
      j,
      'request-opened',
      { decisionHash: dBHash, uri: buildRequest(decisionB) },
      '2026-12-20T17:25:06.000Z'
    );
    j = appendEntry(j, 'paid-claimed', { txid: 'ab'.repeat(32), demo: false }, '2026-12-20T17:25:07.000Z');
    j = appendEntry(j, 'closed', {}, '2026-12-20T17:25:08.000Z');
    const closedData: StoredData = {
      journal: j,
      decisions: [decisionA, decisionB],
      head: computeJournalHead(j),
    };
    const closedStore = createMemoryStorage();
    const closedSaved = saveStoredData(closedData, null, closedStore);
    if (!closedSaved.ok) throw new Error('seed failed');
    const closedHtml = renderAppWithStorage(closedStore);
    expect(closedHtml).toContain('editing a copy is locked in the current state');
    expect(closedHtml).not.toContain('bound to an older rules revision. Use');
    expect(closedHtml).toContain('Milestone is closed — no further approvals allowed.');
  });

  it('R7-7: demo txid hint explains that an identifier must also be entered', () => {
    const demoReason = getMarkSentDisabledReason(
      { allowedClaimPaid: true, hasTxidInput: false, isDemoTxid: true },
      en
    );
    expect(demoReason).toBe('Enter a demo identifier too — ticking "demo txid" alone is not enough.');
    expect(demoReason).toMatch(/identifier/);

    expect(
      getMarkSentDisabledReason({ allowedClaimPaid: true, hasTxidInput: false, isDemoTxid: false }, en)
    ).toMatch(/Enter a txid/);
    expect(
      getMarkSentDisabledReason({ allowedClaimPaid: false, hasTxidInput: false, isDemoTxid: true }, en)
    ).toMatch(/Open the payment request first/);
    expect(
      getMarkSentDisabledReason({ allowedClaimPaid: true, hasTxidInput: true, isDemoTxid: true }, en)
    ).toBeNull();

    // The txid-empty error also tells the user to enter an identifier when demo is ticked.
    expect(formatTxidError('Enter a txid first', en).message).toMatch(/identifier/);
  });

  it('R7-8: action disclosure focus ring is drawn inside the clipped parent so it stays visible', () => {
    const css = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8');
    // R7-8 marker comment guards the intent; the inset offset keeps the ring visible.
    expect(css).toContain('R7-8');
    const overrideStart = css.indexOf('/* R7-8');
    const override = css.slice(overrideStart, css.indexOf('}', overrideStart) + 1);
    expect(override).toContain('outline-offset: -3px');
    expect(override).toContain('.action-disclosure > summary:focus-visible');
    // The shared rule provides the ring color/thickness; the override only insets it.
    const shared = css.slice(0, overrideStart);
    expect(shared).toContain('outline: 2px solid var(--primary)');
    expect(shared).toContain('.action-disclosure > summary:focus-visible');
  });

  it('R7-9: counted-vote detection comes only from the core verdict at 0, 1 and threshold endorsements', () => {
    const k1 = makeKeypair(311);
    const k2 = makeKeypair(312);
    const k3 = makeKeypair(313);
    const grant = createNewGrantData(
      {
        grantId: 'r7-9-grant',
        milestoneId: 'm1',
        members: [
          { id: 'alice', name: 'Alice', pubkey: k1.pubkey },
          { id: 'bob', name: 'Bob', pubkey: k2.pubkey },
          { id: 'carol', name: 'Carol', pubkey: k3.pubkey },
        ],
        threshold: 2,
        recusals: [],
      },
      '2026-12-20T17:40:00.000Z'
    );
    if (!grant.ok) throw new Error('grant creation failed');
    const added = applyAddFirstDecision({
      journalOk: true,
      rules: grant.rules,
      currentRulesHash: grant.rulesHash,
      milestoneId: 'm1',
      recipient: DEMO_DECISION.recipient,
      amountTaz: '0.01',
      memo: 'R7-9 test',
      data: grant.data,
    });
    if (!added.ok) throw new Error('first decision failed');
    const aliceApproval = signDecision(added.decisionHash, 'alice', k1.secretKey);

    // 0 endorsements: premature approval recorded, core verdict has no counted votes.
    const j0 = appendEntry(
      added.nextData.journal,
      'approval',
      aliceApproval,
      '2026-12-20T17:40:01.000Z'
    );
    const v0 = verifyJournal(j0, added.nextData.decisions);
    expect(v0.ok).toBe(true);
    expect(v0.state?.verdict.perVote).toEqual([]);
    expect(
      hasCountedVoteInCurrentPeriod({
        journal: j0,
        decisions: added.nextData.decisions,
        currentRules: grant.rules,
        memberId: 'alice',
        decisionHash: added.decisionHash,
      })
    ).toBe(false);

    // 1 endorsement (below threshold 2): still no counted votes.
    const j1 = appendEntry(
      j0,
      'rules-signature',
      signRules(grant.rulesHash, 'alice', k1.secretKey),
      '2026-12-20T17:40:02.000Z'
    );
    const v1 = verifyJournal(j1, added.nextData.decisions);
    expect(v1.state?.status).toBe('rules-pending');
    expect(v1.state?.verdict.perVote).toEqual([]);
    expect(
      hasCountedVoteInCurrentPeriod({
        journal: j1,
        decisions: added.nextData.decisions,
        currentRules: grant.rules,
        memberId: 'alice',
        decisionHash: added.decisionHash,
      })
    ).toBe(false);

    // Threshold endorsements: the premature approval STILL does not count.
    const j2 = appendEntry(
      j1,
      'rules-signature',
      signRules(grant.rulesHash, 'bob', k2.secretKey),
      '2026-12-20T17:40:03.000Z'
    );
    const v2 = verifyJournal(j2, added.nextData.decisions);
    expect(v2.state?.status).toBe('voting');
    expect(v2.state?.verdict.tallies[0]?.counted).toBe(0);
    expect(
      hasCountedVoteInCurrentPeriod({
        journal: j2,
        decisions: added.nextData.decisions,
        currentRules: grant.rules,
        memberId: 'alice',
        decisionHash: added.decisionHash,
      })
    ).toBe(false);

    // A fresh valid vote counts; the duplicate is then refused.
    const dataEndorsed: StoredData = {
      journal: j2,
      decisions: added.nextData.decisions,
      head: computeJournalHead(j2),
    };
    const fresh = applyExternalSignature({
      rawText: JSON.stringify(aliceApproval),
      journalOk: true,
      allowed: v2.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: dataEndorsed,
      at: '2026-12-20T17:40:04.000Z',
    });
    expect(fresh.ok).toBe(true);
    if (!fresh.ok || fresh.kind !== 'approval') return;
    expect(
      hasCountedVoteInCurrentPeriod({
        journal: fresh.nextData.journal,
        decisions: fresh.nextData.decisions,
        currentRules: grant.rules,
        memberId: 'alice',
        decisionHash: added.decisionHash,
      })
    ).toBe(true);
    const dup = applyExternalSignature({
      rawText: JSON.stringify(aliceApproval),
      journalOk: true,
      allowed: fresh.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: fresh.nextData,
      at: '2026-12-20T17:40:05.000Z',
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.code).toBe('duplicate');
  });

  it('R6-11: milestone draft persists across reload and applyDeclareRecusal refuses with zero decisions', () => {
    const k1 = makeKeypair(321);
    const k2 = makeKeypair(322);
    const grant = createNewGrantData(
      {
        grantId: 'r6-11-grant',
        milestoneId: 'm1',
        members: [
          { id: 'alice', name: 'Alice', pubkey: k1.pubkey },
          { id: 'bob', name: 'Bob', pubkey: k2.pubkey },
        ],
        threshold: 2,
        recusals: [],
      },
      '2026-12-20T17:50:00.000Z'
    );
    if (!grant.ok) throw new Error('grant creation failed');

    // Direct applyDeclareRecusal refuses while there are zero decisions.
    const recusal = applyDeclareRecusal({
      journalOk: true,
      status: 'rules-pending',
      currentRules: grant.rules,
      memberId: 'bob',
      milestoneId: 'm1',
      data: grant.data,
      at: '2026-12-20T17:50:01.000Z',
    });
    expect(recusal.ok).toBe(false);
    if (!recusal.ok) expect(recusal.reason).toMatch(/first decision/i);

    // Draft helpers: bound to the rulesHash, ignored for other grants/decisions.
    const store = createMemoryStorage();
    saveMilestoneDraft(grant.rulesHash, 'special', store);
    expect(readMilestoneDraft(grant.rules, [], store)).toBe('special');
    expect(readMilestoneDraft(grant.rules, [DEMO_DECISION], store)).toBeNull();
    expect(readMilestoneDraft(DEMO_RULES, [], store)).toBeNull();
    clearMilestoneDraft(store);
    expect(readMilestoneDraft(grant.rules, [], store)).toBeNull();
    expect(store.getItem(MILESTONE_DRAFT_KEY)).toBeNull();

    // Reload with a draft: the first-decision form and header use the draft milestone.
    const draftStore = createMemoryStorage();
    const seeded = saveStoredData(grant.data, null, draftStore);
    if (!seeded.ok) throw new Error('seed failed');
    draftStore.setItem(
      MILESTONE_DRAFT_KEY,
      JSON.stringify({ rulesHash: grant.rulesHash, milestoneId: 'special' })
    );
    const htmlWithDraft = renderAppWithStorage(draftStore);
    expect(htmlWithDraft).toContain('value="special"');
    expect(htmlWithDraft).toContain('<code class="mono">special</code>');

    // Without a draft the form falls back to the default milestone.
    const plainStore = createMemoryStorage();
    const plainSaved = saveStoredData(grant.data, null, plainStore);
    if (!plainSaved.ok) throw new Error('seed failed');
    const htmlPlain = renderAppWithStorage(plainStore);
    expect(htmlPlain).toContain('value="m1"');
  });

  it('Pre-existing: Edit a copy seeds from the SELECTED entry and labels the source version', () => {
    const rh = rulesHash(DEMO_RULES);
    const original: Decision = { ...DEMO_DECISION, rulesHash: rh };
    const copy: Decision = {
      ...original,
      recipient: DEMO_TAMPERED_DECISION.recipient,
      amountZat: '3000000000',
    };
    const originalHash = decisionHash(original);
    const copyHash = decisionHash(copy);
    const entries = [
      { decision: original, hash: originalHash, index: 0 },
      { decision: copy, hash: copyHash, index: 1 },
    ];

    // With the modified copy selected, the editor seeds from the COPY.
    const fromCopy = getEditCopySource(entries, copyHash, en);
    expect(fromCopy).not.toBeNull();
    expect(fromCopy?.decision).toEqual(copy);
    expect(fromCopy?.decision.amountZat).toBe('3000000000');
    expect(fromCopy?.label).toBe('Modified copy #1');

    // With the original selected, the editor seeds from the ORIGINAL.
    const fromOriginal = getEditCopySource(entries, originalHash, en);
    expect(fromOriginal?.decision).toEqual(original);
    expect(fromOriginal?.label).toBe('Original');

    // No selection falls back to the first entry; empty input yields null.
    expect(getEditCopySource(entries, undefined, en)?.decision).toEqual(original);
    expect(getEditCopySource([], undefined, en)).toBeNull();
  });

  it('R7-2 UI: with the copy selected the stepper renders the active-hash count and the equivocation note', () => {
    const rh = rulesHash(DEMO_RULES);
    const initial = createInitialDemoData();
    const afterBoris = signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T17:10:01.000Z');
    const copy: Decision = {
      ...DEMO_DECISION,
      recipient: DEMO_TAMPERED_DECISION.recipient,
      rulesHash: rh,
    };
    // The copy is the FIRST decision, so it is the default selection after boot.
    const data: StoredData = {
      journal: afterBoris.journal,
      decisions: [copy, DEMO_DECISION],
      head: afterBoris.head,
    };
    const store = createMemoryStorage();
    const saved = saveStoredData(data, null, store);
    if (!saved.ok) throw new Error('seed failed');
    const html = renderAppWithStorage(store);
    // Active-hash count (0 on the copy), correct remaining approvals, and the
    // equivocation flag for Boris, who signed the other version.
    expect(html).toContain('Votes (0 of 2)');
    expect(html).toContain('2 more approvals');
    expect(html).not.toContain('1 more approval');
    expect(html).toContain('data-testid="equivocation-note"');
    expect(html).toMatch(/data-testid="equivocation-note"[^>]*>[^<]*Boris/);
  });
});
