// Focused tests for the QA-fix-b batch: M2, M4, M5, M6, N3, N5.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  appendEntry,
  buildRequest,
  decisionHash,
  hexToBytes,
  reconcile,
  signDecision,
  verifyJournal,
} from './core.ts';
import type { Decision, PayoutState, Verdict } from './core.ts';
import {
  DEMO_DECISION,
  DEMO_KEYS,
  DEMO_RULES,
  DEMO_TAMPERED_DECISION,
} from './demo-fixtures.ts';
import { computeJournalHead, createInitialDemoData, saveStoredData } from './storage.ts';
import type { StoredData } from './storage.ts';
import {
  formatPendingImportNotice,
  formatVerdictDisplay,
  getCurrentPeriodEndorsements,
  hasRecordedApprovalInCurrentPeriod,
} from './real-mode.ts';
import { applyOwnKeyApproval } from './grant-flow.ts';
import { buildRoleChecklist } from './RoleEntry.tsx';
import type { RoleChecklistContext } from './RoleEntry.tsx';
import { buildFlowStepper, formatCommitteePlainSummary } from './ux-guidance.ts';
import { formatImportError, resolveErrorDescriptor } from './ux-errors.ts';
import { en } from './i18n/en.ts';
import { ru } from './i18n/ru.ts';
import { kk } from './i18n/kk.ts';
import { translate } from './i18n/index.ts';
import type { Key } from './i18n/en.ts';
import type { I18nArgs } from './i18n/index.ts';
import { App } from './App.tsx';

function tEn(key: Key, args?: I18nArgs): string {
  return translate(en, key, args);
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

function aliyaKeyJson(): string {
  return JSON.stringify({
    memberId: DEMO_KEYS.aliya!.memberId,
    secretKey: DEMO_KEYS.aliya!.secretKey,
    pubkey: DEMO_KEYS.aliya!.pubkey,
  });
}

/** Boris + Dana sign the original: quorum 2 of 2, Aliya recused. */
function quorumWithAliyaRecused(): {
  data: StoredData;
  verdict: Verdict;
  state: PayoutState;
} {
  const initial = createInitialDemoData();
  const withBoris = signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T21:55:01.000Z');
  const withDana = signDemo(withBoris, DEMO_DECISION, 'dana', '2026-12-20T21:55:02.000Z');
  const check = verifyJournal(withDana.journal, withDana.decisions);
  if (!check.ok || !check.state || !check.state.verdict) throw new Error('expected valid quorum state');
  return { data: withDana, verdict: check.state.verdict, state: check.state };
}

const COPY_DECISION: Decision = {
  ...DEMO_DECISION,
  recipient: DEMO_TAMPERED_DECISION.recipient,
};

describe('M4: role checklist Done only from own journal actions', () => {
  const aliyaBase: RoleChecklistContext = {
    status: 'approved',
    isDemoMode: false,
    needsFirstDecision: false,
    isRulesPending: false,
    endorsedCount: 2,
    hasLoadedKey: true,
    loadedMemberId: 'aliya',
    loadedKeyMatchesGrant: true,
    memberAlreadyEndorsed: false,
    memberAlreadyApproved: false,
    memberIsRecused: true,
    memoMatches: false,
  };

  it('recused member with no own actions sees Skipped, not Done', () => {
    const steps = buildRoleChecklist('member', aliyaBase, tEn);
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'skipped', 'skipped']);
  });

  it("recused member's own recorded approval marks only step 4 Done", () => {
    const steps = buildRoleChecklist(
      'member',
      { ...aliyaBase, memberAlreadyApproved: true },
      tEn
    );
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'skipped', 'done']);
  });

  it("own rules endorsement is required for step 3 Done", () => {
    const steps = buildRoleChecklist(
      'member',
      { ...aliyaBase, memberAlreadyEndorsed: true, memberIsRecused: false },
      tEn
    );
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'done', 'next']);
  });

  it('eligible voting member without own approval sees Next on step 4', () => {
    const steps = buildRoleChecklist(
      'member',
      {
        ...aliyaBase,
        status: 'voting',
        memberIsRecused: false,
        memberAlreadyEndorsed: true,
        loadedMemberId: 'boris',
      },
      tEn
    );
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'done', 'next']);
  });

  it('treasurer wallet-send step never auto-Done: Next while open, Skipped afterwards', () => {
    const open = buildRoleChecklist(
      'treasurer',
      { ...aliyaBase, status: 'request-open', memberIsRecused: false },
      tEn
    );
    expect(open.map((s) => s.state)).toEqual(['done', 'next', 'next']);
    const sent = buildRoleChecklist(
      'treasurer',
      { ...aliyaBase, status: 'sent-claimed', memberIsRecused: false },
      tEn
    );
    expect(sent.map((s) => s.state)).toEqual(['done', 'skipped', 'next']);
    const closed = buildRoleChecklist(
      'treasurer',
      { ...aliyaBase, status: 'closed', memberIsRecused: false },
      tEn
    );
    expect(closed.map((s) => s.state)).toEqual(['done', 'skipped', 'next']);
  });

  it('auditor offline-verify step stays an instruction, never Done', () => {
    const steps = buildRoleChecklist(
      'auditor',
      { ...aliyaBase, status: 'closed', memoMatches: true, memberIsRecused: false },
      tEn
    );
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'next']);
  });

  it('demo step 3 stays an instruction after close (export and memo check remain)', () => {
    const steps = buildRoleChecklist(
      'demo',
      { ...aliyaBase, status: 'closed', memberIsRecused: false },
      tEn
    );
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'next']);
  });
});

describe('M5: duplicate approvals are refused for counted AND recused records', () => {
  it('hasRecordedApprovalInCurrentPeriod reports the recorded kind', () => {
    const { data, verdict } = quorumWithAliyaRecused();
    expect(
      hasRecordedApprovalInCurrentPeriod({
        journal: data.journal,
        decisions: data.decisions,
        currentRules: DEMO_RULES,
        memberId: 'boris',
        decisionHash: decisionHash(DEMO_DECISION),
        verdict,
      })
    ).toBe('counted');
    // Aliya has no record yet (recusal alone is not an approval).
    expect(
      hasRecordedApprovalInCurrentPeriod({
        journal: data.journal,
        decisions: data.decisions,
        currentRules: DEMO_RULES,
        memberId: 'aliya',
        decisionHash: decisionHash(DEMO_DECISION),
        verdict,
      })
    ).toBeNull();
  });

  it('applyOwnKeyApproval appends one recused approval, then refuses a duplicate', () => {
    const { data, state } = quorumWithAliyaRecused();
    const first = applyOwnKeyApproval({
      rawInput: aliyaKeyJson(),
      mode: 'json',
      journalOk: true,
      allowed: state.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: state.verdict.rulesHash,
      decision: DEMO_DECISION,
      data,
      at: '2026-12-20T21:55:03.000Z',
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.isRecused).toBe(true);

    const recorded = hasRecordedApprovalInCurrentPeriod({
      journal: first.nextData.journal,
      decisions: first.nextData.decisions,
      currentRules: DEMO_RULES,
      memberId: 'aliya',
      decisionHash: decisionHash(DEMO_DECISION),
    });
    expect(recorded).toBe('recused');

    const second = applyOwnKeyApproval({
      rawInput: aliyaKeyJson(),
      mode: 'json',
      journalOk: true,
      allowed: first.verify.state?.allowed,
      currentRules: DEMO_RULES,
      currentRulesHash: state.verdict.rulesHash,
      decision: DEMO_DECISION,
      data: first.nextData,
      at: '2026-12-20T21:55:04.000Z',
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe('duplicate');
  });
});

describe('M6: header and stepper reflect the selected decision version', () => {
  const origHash = decisionHash(DEMO_DECISION);
  const copyHash = decisionHash(COPY_DECISION);

  function quorumFlow() {
    const { data, state } = quorumWithAliyaRecused();
    const twoVersions: StoredData = { journal: data.journal, decisions: [DEMO_DECISION, COPY_DECISION], head: data.head };
    const check = verifyJournal(twoVersions.journal, twoVersions.decisions);
    if (!check.ok || !check.state) throw new Error('expected valid two-version state');
    const verifyState = check.state;
    return { twoVersions, verify: check, state: verifyState };
  }

  it('verdict badge reports the unapproved copy tally after quorum', () => {
    const { verify, state } = quorumFlow();
    const verdict = state.verdict;
    expect(verdict.approvedHash).toBe(origHash);
    expect(
      formatVerdictDisplay(verdict, { status: 'approved', activeDecisionHash: copyHash }, en)
    ).toEqual({ text: '0 of 2 — this version is not approved', tone: 'warn' });
    expect(
      formatVerdictDisplay(verdict, { status: 'approved', activeDecisionHash: origHash }, en)
    ).toEqual({ text: 'Quorum reached', tone: 'success' });
  });

  it('plain summary uses the selected version tally', () => {
    const { state } = quorumFlow();
    expect(
      formatCommitteePlainSummary(
        { rules: DEMO_RULES, verdict: state.verdict, milestoneId: 'm1', activeDecisionHash: copyHash },
        en
      )
    ).toBe('0 of 3 approved · Aliya recused · threshold 2');
    expect(
      formatCommitteePlainSummary(
        { rules: DEMO_RULES, verdict: state.verdict, milestoneId: 'm1', activeDecisionHash: origHash },
        en
      )
    ).toBe('2 of 3 approved · Aliya recused · threshold 2');
  });

  it('stepper votes label and detail follow the selected version', () => {
    const { twoVersions, verify } = quorumFlow();
    const endorsements = getCurrentPeriodEndorsements(twoVersions.journal, DEMO_RULES);
    const stepper = buildFlowStepper(
      {
        journalVerify: verify,
        rules: DEMO_RULES,
        milestoneId: 'm1',
        endorsements,
        openedInThisSession: false,
        openReconcile: null,
        isDemoMode: true,
        needsFirstDecision: false,
        activeRulesMismatch: false,
        activeDecisionHash: copyHash,
      },
      en
    );
    const votes = stepper.steps.find((s) => s.id === 'votes');
    expect(votes?.label).toBe('Votes (0 of 2)');
    expect(votes?.detail).toBe('Selected version not approved: 0 of 2');

    const originalStepper = buildFlowStepper(
      {
        journalVerify: verify,
        rules: DEMO_RULES,
        milestoneId: 'm1',
        endorsements,
        openedInThisSession: false,
        openReconcile: null,
        isDemoMode: true,
        needsFirstDecision: false,
        activeRulesMismatch: false,
        activeDecisionHash: origHash,
      },
      en
    );
    const originalVotes = originalStepper.steps.find((s) => s.id === 'votes');
    expect(originalVotes?.label).toBe('Votes (2 of 2)');
    expect(originalVotes?.detail).toBe('Quorum reached');
  });

  it('SSR renders explicit per-version labels "Original — 2 of 2" and "Copy #1 — 0 of 2"', () => {
    const { twoVersions } = quorumFlow();
    const store = new Map<string, string>();
    const storage: Storage = {
      get length() {
        return store.size;
      },
      clear() {
        store.clear();
      },
      getItem(key: string) {
        return store.has(key) ? store.get(key)! : null;
      },
      key(index: number) {
        return [...store.keys()][index] ?? null;
      },
      removeItem(key: string) {
        store.delete(key);
      },
      setItem(key: string, value: string) {
        store.set(key, String(value));
      },
    };
    const saved = saveStoredData(twoVersions, null, storage);
    expect(saved.ok).toBe(true);
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      localStorage: storage,
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout,
    };
    try {
      const html = renderToStaticMarkup(<App />);
      expect(html).toContain('Original — 2 of 2');
      expect(html).toContain('Copy #1 — 0 of 2');
      expect(html).toContain('Quorum reached');
      expect(html).toContain('2 of 3 approved · Aliya recused · threshold 2');
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });
});

describe('M2: pending import notice describes what is pending and the next action', () => {
  it('rules-pending notice carries counts and next step', () => {
    expect(
      formatPendingImportNotice({ status: 'rules-pending', endorsedCount: 1, threshold: 2, dict: en })
    ).toBe('Rules are not endorsed yet: 1 of 2 committee signatures. Next step: endorse the rules with your key.');
    expect(
      formatPendingImportNotice({ status: 'rules-pending', endorsedCount: 1, threshold: 2, dict: ru })
    ).toBe('Правила ещё не утверждены: 1 из 2 подписей комитета. Следующий шаг: подпишите правила своим ключом.');
  });

  it('voting notice carries the recorded vote count', () => {
    const initial = createInitialDemoData();
    const check = verifyJournal(initial.journal, initial.decisions);
    expect(
      formatPendingImportNotice({
        status: 'voting',
        verdict: check.state?.verdict,
        threshold: 2,
        dict: en,
      })
    ).toBe('This decision has 0 of 2 votes. Next step: sign the decision with your key.');
  });

  it('non-pending states produce no notice (falls back to the generic warning)', () => {
    expect(formatPendingImportNotice({ status: 'approved', dict: en })).toBeNull();
    expect(formatPendingImportNotice({ dict: en })).toBeNull();
  });
});

describe('N3: local-closed import error points at Switch role → Create a grant', () => {
  it('en, ru, kk wording references the switch-role path', () => {
    const enMsg = formatImportError('local-closed', 'x', en).message;
    expect(enMsg).toContain('Switch role → Create a grant');
    expect(enMsg).not.toContain('Start a new grant above');
    expect(formatImportError('local-closed', 'x', ru).message).toContain('Сменить роль');
    expect(formatImportError('local-closed', 'x', kk).message).toContain('Рөлді ауыстыру');
  });
});

describe('N5: exported notice re-translates through a descriptor', () => {
  it('notice.exported descriptor resolves in every dictionary', () => {
    const args = { filename: 'bundle-demo-grant-m1.json', seq: 9, hash: 'abcd1234' };
    expect(resolveErrorDescriptor({ kind: 'i18n', key: 'notice.exported', args }, en).message).toBe(
      'Exported bundle-demo-grant-m1.json (head seq 9, abcd1234).'
    );
    expect(resolveErrorDescriptor({ kind: 'i18n', key: 'notice.exported', args }, ru).message).toBe(
      'Экспортирован bundle-demo-grant-m1.json (заголовок seq 9, abcd1234).'
    );
    expect(resolveErrorDescriptor({ kind: 'i18n', key: 'notice.exported', args }, kk).message).toBe(
      'bundle-demo-grant-m1.json экспортталды (тақырып seq 9, abcd1234).'
    );
  });
});

describe('payment request sanity for M6 fixtures', () => {
  it('the approved original still reconciles for payment after fixes', () => {
    const { data } = quorumWithAliyaRecused();
    const uri = buildRequest(DEMO_DECISION);
    const rec = reconcile(uri, DEMO_DECISION);
    expect(rec.ok).toBe(true);
    expect(data.journal.length).toBeGreaterThan(0);
  });
});
