import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  appendEntry,
  buildRequest,
  decisionHash,
  hexToBytes,
  reconcile,
  rulesHash,
  signDecision,
  verifyJournal,
} from './core.ts';
import type { Decision } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS, DEMO_RULES, DEMO_TAMPERED_DECISION } from './demo-fixtures.ts';
import { computeJournalHead, createInitialDemoData, saveStoredData } from './storage.ts';
import type { StoredData } from './storage.ts';
import { formatVerdictDisplay, getCurrentPeriodEndorsements } from './real-mode.ts';
import { buildNewGrantRules } from './grant-flow.ts';
import { generateCommitteeKey } from './committee-keys.ts';
import { buildFlowStepper, getMarkSentDisabledReason } from './ux-guidance.ts';
import {
  formatImportError,
  formatRulesValidationError,
  resolveErrorDescriptor,
} from './ux-errors.ts';
import type { ErrorDescriptor } from './ux-errors.ts';
import { en } from './i18n/en.ts';
import { ru } from './i18n/ru.ts';
import { kk } from './i18n/kk.ts';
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

function renderApp(data: StoredData): string {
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

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

describe('Codex R8 review fixes (R7-2, R7-7 residual, R8-2, R8-3, R8-4)', () => {
  it('R7-2: pending verdict badge uses the active decision hash rather than max across versions, while approvedHash still governs payment', () => {
    const rh = rulesHash(DEMO_RULES);
    const origHash = decisionHash(DEMO_DECISION);
    const copy: Decision = {
      ...DEMO_DECISION,
      recipient: DEMO_TAMPERED_DECISION.recipient,
      rulesHash: rh,
    };
    const copyHash = decisionHash(copy);

    const initial = createInitialDemoData();
    const afterBoris = signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T21:55:01.000Z');
    const twoVersions: StoredData = {
      journal: afterBoris.journal,
      decisions: [DEMO_DECISION, copy],
      head: afterBoris.head,
    };
    const verifyPending = verifyJournal(twoVersions.journal, twoVersions.decisions);
    expect(verifyPending.ok).toBe(true);
    expect(verifyPending.state?.status).toBe('voting');

    // Active = copy (0 votes) -> verdict shows 0 of 2, NOT 1 of 2!
    const copyVerdict = formatVerdictDisplay(
      verifyPending.state?.verdict,
      { status: 'voting', activeDecisionHash: copyHash },
      en
    );
    expect(copyVerdict.text).toBe('0 of 2 — payout stopped');

    // Active = original (1 vote) -> verdict shows 1 of 2
    const origVerdict = formatVerdictDisplay(
      verifyPending.state?.verdict,
      { status: 'voting', activeDecisionHash: origHash },
      en
    );
    expect(origVerdict.text).toBe('1 of 2 — payout stopped');

    // SSR: when the 0-vote copy is selected first, verdict-text renders "0 of 2 — payout stopped"
    const copySelectedData: StoredData = {
      journal: afterBoris.journal,
      decisions: [copy, DEMO_DECISION],
      head: afterBoris.head,
    };
    const html = renderApp(copySelectedData);
    const verdictMatch = html.match(/data-testid="verdict-text"[\s\S]*?<\/div>/);
    expect(verdictMatch).not.toBeNull();
    expect(verdictMatch![0]).toContain('0 of 2 — payout stopped');
    expect(verdictMatch![0]).not.toContain('1 of 2 — payout stopped');

    // Once Original reaches quorum, approvedHash still governs payment regardless of active selection
    const approvedData = signDemo(twoVersions, DEMO_DECISION, 'dana', '2026-12-20T21:55:02.000Z');
    const verifyApproved = verifyJournal(approvedData.journal, approvedData.decisions);
    expect(verifyApproved.state?.verdict.status).toBe('approved');
    expect(verifyApproved.state?.verdict.approvedHash).toBe(origHash);
    // M6 (intentional wording change): viewing the unapproved copy after quorum
    // reports the SELECTED version's tally instead of "Quorum reached".
    const copyAfterQuorum = formatVerdictDisplay(
      verifyApproved.state?.verdict,
      { status: 'approved', activeDecisionHash: copyHash },
      en
    );
    expect(copyAfterQuorum.text).toBe('0 of 2 — this version is not approved');
    expect(copyAfterQuorum.tone).toBe('warn');
    // Viewing the approved original still claims quorum.
    expect(
      formatVerdictDisplay(
        verifyApproved.state?.verdict,
        { status: 'approved', activeDecisionHash: origHash },
        en
      ).text
    ).toBe('Quorum reached');
  });

  it('R7-7 residual: both Next step (pay) and unchecked Mark-as-sent hint require a demo identifier plus the demo checkbox in en, ru, and kk', () => {
    const initial = createInitialDemoData();
    const approved = signDemo(
      signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T21:56:01.000Z'),
      DEMO_DECISION,
      'dana',
      '2026-12-20T21:56:02.000Z'
    );
    const uri = buildRequest(DEMO_DECISION);
    const jOpen = appendEntry(
      approved.journal,
      'request-opened',
      { decisionHash: decisionHash(DEMO_DECISION), uri },
      '2026-12-20T21:56:03.000Z'
    );
    const vOpen = verifyJournal(jOpen, approved.decisions);
    const endorsements = getCurrentPeriodEndorsements(jOpen, DEMO_RULES);
    const openRec = reconcile(uri, DEMO_DECISION);

    for (const [lang, dict, identifierRe] of [
      ['en', en, /demo identifier/i],
      ['ru', ru, /демо-идентификатор/i],
      ['kk', kk, /демо-идентификатор/i],
    ] as const) {
      const stepper = buildFlowStepper(
        {
          journalVerify: vOpen,
          rules: DEMO_RULES,
          milestoneId: 'm1',
          endorsements,
          openedInThisSession: true,
          openReconcile: openRec,
          isDemoMode: true,
          needsFirstDecision: false,
          activeRulesMismatch: false,
          activeDecisionHash: decisionHash(DEMO_DECISION),
        },
        dict
      );
      expect(stepper.nextStepText, `${lang} next.pay must mention demo identifier`).toMatch(
        identifierRe
      );
      expect(stepper.nextStepText, `${lang} next.pay must not say ticking alone suffices`).not.toMatch(
        /\(or tick demo txid\)|\(или отметьте «демо-txid»\)|\(немесе «демо-txid» белгілеп\)/i
      );

      const uncheckedHint = getMarkSentDisabledReason(
        { allowedClaimPaid: true, hasTxidInput: false, isDemoTxid: false },
        dict
      );
      expect(uncheckedHint, `${lang} unchecked hint must mention demo identifier`).toMatch(
        identifierRe
      );
    }
  });

  it('R8-2: sent-claimed import rejection recommends importing a strict extension or closing the milestone (never cancel/record txid)', () => {
    for (const [lang, dict, expectedRe, forbiddenRe] of [
      ['en', en, /strict extension[\s\S]*close the milestone/i, /cancel|Edit a copy|record the txid/i],
      ['ru', ru, /строгое расширение[\s\S]*завершите этап/i, /отмените|Изменить копию|запишите txid/i],
      ['kk', kk, /қатаң жалғасын[\s\S]*кезеңді аяқтаңыз/i, /болдырмаңыз|Көшірмені өзгерту|txid жазыңыз/i],
    ] as const) {
      const err = formatImportError('not-extension', 'local journal already has paid-claimed', dict, {
        localStatus: 'sent-claimed',
      });
      expect(err.message, `${lang} sent-claimed import message`).toMatch(expectedRe);
      expect(err.message, `${lang} sent-claimed must not recommend unavailable actions`).not.toMatch(
        forbiddenRe
      );
    }

    // request-open continues to recommend reconciliation
    const reqOpenErr = formatImportError('not-extension', 'open request', en, {
      localStatus: 'request-open',
    });
    expect(reqOpenErr.message).toMatch(/reconcil/i);
  });

  it('R8-3: duplicate member ID maps to localized explanation with 1-based row number in en, ru, and kk', () => {
    const k1 = generateCommitteeKey('alice');
    const k2 = generateCommitteeKey('bob');
    if (!k1.ok || !k2.ok) throw new Error('keygen failed');

    const built = buildNewGrantRules(
      {
        grantId: 'dup-member-test',
        milestoneId: 'm1',
        members: [
          { id: 'alice', name: 'Alice', pubkey: k1.key.pubkey },
          { id: 'alice', name: 'Alice 2', pubkey: k2.key.pubkey },
        ],
        threshold: 2,
        recusals: [],
      },
      en
    );
    expect(built.ok).toBe(false);
    if (built.ok) return;
    const rawDup = built.errors.find((e) => /duplicate id/i.test(e));
    expect(rawDup).toBe('rules.members[1]: duplicate id');

    const enMapped = formatRulesValidationError(rawDup!, en);
    expect(enMapped.message).toContain('Member #2:');
    expect(enMapped.message).toContain('[a-z0-9-]{1,32}');
    expect(enMapped.message).not.toContain('rules.members[1]');

    const ruMapped = formatRulesValidationError(rawDup!, ru);
    expect(ruMapped.message).toContain('Участник №2:');
    expect(ruMapped.message).toContain('уникальным');
    expect(ruMapped.message).not.toContain('rules.members[1]');

    const kkMapped = formatRulesValidationError(rawDup!, kk);
    expect(kkMapped.message).toContain('№2 мүше:');
    expect(kkMapped.message).toContain('бірегей');
    expect(kkMapped.message).not.toContain('rules.members[1]');
  });

  it('R8-4: stored ErrorDescriptors re-translate cleanly across en, ru, and kk at render time', () => {
    const descriptors: ErrorDescriptor[] = [
      { kind: 'external-sig', sigKind: 'unknown', code: 'invalid-json', reason: 'Unexpected token' },
      { kind: 'import', importKind: 'not-extension', detail: 'already claimed', localStatus: 'sent-claimed' },
      { kind: 'rules', rawError: 'rules.members[1]: duplicate id' },
      { kind: 'txid', rawError: 'Real txid must be exactly 64 hexadecimal characters' },
      { kind: 'own-key', code: 'pubkey-mismatch', reason: 'key does not match' },
      { kind: 'i18n', key: 'myKey.invalidMemberId', technical: 'code: my-key.invalid-member-id' },
    ];

    for (const desc of descriptors) {
      const mEn = resolveErrorDescriptor(desc, en);
      const mRu = resolveErrorDescriptor(desc, ru);
      const mKk = resolveErrorDescriptor(desc, kk);
      expect(mEn.message.length).toBeGreaterThan(0);
      expect(mRu.message.length).toBeGreaterThan(0);
      expect(mKk.message.length).toBeGreaterThan(0);
      expect(mRu.message).not.toBe(mEn.message);
      expect(mKk.message).not.toBe(mRu.message);
      expect(mKk.message).not.toBe(mEn.message);
    }
  });
});
