import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  appendEntry,
  buildRequest,
  decisionHash,
  hexToBytes,
  rulesHash,
  signDecision,
  signRules,
} from './core.ts';
import type { Decision } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS, DEMO_RULES } from './demo-fixtures.ts';
import { computeJournalHead, createInitialDemoData, saveStoredData } from './storage.ts';
import type { StoredData } from './storage.ts';
import { applyAddFirstDecision, createNewGrantData } from './grant-flow.ts';
import { generateCommitteeKey, saveRememberedCommitteeKey } from './committee-keys.ts';
import { saveStoredEntryRole } from './ui-prefs.ts';
import { DICTIONARIES, saveStoredLang, translate } from './i18n/index.ts';
import type { Key } from './i18n/en.ts';
import type { I18nArgs, Lang } from './i18n/index.ts';
import {
  buildAuditorOutcomeLine,
  buildRoleNextStepText,
  formatRoleBadgeLabel,
  roleOwnsStep,
} from './RoleViews.tsx';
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

function renderApp(data: StoredData, setup?: (store: Storage) => void): string {
  const store = createMemoryStorage();
  const saved = saveStoredData(data, null, store);
  if (!saved.ok) throw new Error('Failed to seed test storage');
  if (setup) setup(store);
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

function openingTagByTestId(html: string, testId: string): string {
  const idx = html.indexOf(`data-testid="${testId}"`);
  expect(idx, `expected data-testid="${testId}" to exist in HTML`).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<', idx);
  const end = html.indexOf('>', idx);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(idx);
  return html.slice(start, end + 1);
}

function extractDdByTestId(html: string, testId: string): string {
  const m = html.match(new RegExp(`data-testid="${testId}"[^>]*>([\\s\\S]*?)<\\/dd>`));
  expect(m, `expected <dd data-testid="${testId}"> to exist in HTML`).not.toBeNull();
  return m![1]!;
}

function expectHiddenContainer(html: string, testId: string): void {
  const tag = openingTagByTestId(html, testId);
  expect(tag, `${testId} should have hidden attribute`).toMatch(/\bhidden(?:="")?(?=[\s>])/);
  expect(tag, `${testId} should have aria-hidden="true"`).toContain('aria-hidden="true"');
  expect(tag, `${testId} should have display:none`).toMatch(/display\s*:\s*none/);
}

function expectVisibleContainer(html: string, testId: string): void {
  const tag = openingTagByTestId(html, testId);
  expect(tag, `${testId} should NOT have hidden attribute`).not.toMatch(/\bhidden(?:="")?(?=[\s>])/);
  expect(tag, `${testId} should NOT have aria-hidden="true"`).not.toContain('aria-hidden="true"');
  expect(tag, `${testId} should NOT have display:none`).not.toMatch(/display\s*:\s*none/);
}

function expectAdvancedCollapsed(html: string): void {
  const advStart = html.indexOf('data-testid="advanced-area"');
  expect(advStart).toBeGreaterThan(-1);
  const controlMatch = html
    .slice(advStart, advStart + 1500)
    .match(/<button[^>]*class="[^"]*mantine-Accordion-control[^"]*"[^>]*>/);
  expect(controlMatch).not.toBeNull();
  expect(controlMatch![0]).toContain('aria-expanded="false"');
}

function createRealGrantFixtures() {
  const aliyaGen = generateCommitteeKey('aliya');
  const borisGen = generateCommitteeKey('boris');
  const danaGen = generateCommitteeKey('dana');
  if (!aliyaGen.ok || !borisGen.ok || !danaGen.ok) {
    throw new Error('Failed to generate committee keys');
  }
  const grant = createNewGrantData(
    {
      grantId: 'zcg-role-test',
      milestoneId: 'm1',
      members: [
        { id: 'aliya', name: 'Aliya', pubkey: aliyaGen.key.pubkey },
        { id: 'boris', name: 'Boris', pubkey: borisGen.key.pubkey },
        { id: 'dana', name: 'Dana', pubkey: danaGen.key.pubkey },
      ],
      threshold: 2,
      recusals: [{ milestoneId: 'm1', memberId: 'aliya' }],
    },
    '2026-12-20T21:40:00.000Z'
  );
  if (!grant.ok) throw new Error('Failed to create real grant');

  const withDecision = applyAddFirstDecision({
    journalOk: true,
    rules: grant.rules,
    currentRulesHash: grant.rulesHash,
    milestoneId: 'm1',
    recipient: DEMO_DECISION.recipient,
    amountTaz: '0.25',
    memo: 'Milestone 1 delivery',
    data: grant.data,
  });
  if (!withDecision.ok) throw new Error('Failed to add first decision');

  // Endorse rules x2 (boris, dana) so voting is open
  let jEndorsed = appendEntry(
    withDecision.nextData.journal,
    'rules-signature',
    signRules(grant.rulesHash, 'boris', hexToBytes(borisGen.key.secretKey)),
    '2026-12-20T21:40:01.000Z'
  );
  jEndorsed = appendEntry(
    jEndorsed,
    'rules-signature',
    signRules(grant.rulesHash, 'dana', hexToBytes(danaGen.key.secretKey)),
    '2026-12-20T21:40:02.000Z'
  );
  const votingData: StoredData = {
    journal: jEndorsed,
    decisions: withDecision.nextData.decisions,
    head: computeJournalHead(jEndorsed),
  };

  return {
    aliyaKey: aliyaGen.key,
    borisKey: borisGen.key,
    danaKey: danaGen.key,
    grant,
    noDecisionData: grant.data,
    rulesPendingWithDecisionData: withDecision.nextData,
    votingData,
  };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

describe('Strict role views: isolation, visibility, badges, stepper, and collapsed Advanced', () => {
  it('Coordinator view shows grant summary, first-decision form, import/export, and hides signing, treasurer, auditor, and role tabs', () => {
    const { noDecisionData, votingData } = createRealGrantFixtures();

    // 1. Newly created grant (0 decisions) shows first-decision form + grant summary
    const noDecisionHtml = renderApp(noDecisionData, (store) =>
      saveStoredEntryRole('coordinator', store)
    );
    expectVisibleContainer(noDecisionHtml, 'role-view-coordinator');
    expectVisibleContainer(noDecisionHtml, 'role-panel-committee');
    expect(noDecisionHtml).toContain('data-testid="new-decision-form"');
    expect(noDecisionHtml).toContain('data-testid="coordinator-grant-summary"');
    expect(noDecisionHtml).toContain('data-testid="coordinator-import-bundle-btn"');
    expect(noDecisionHtml).toContain('data-testid="coordinator-export-bundle-btn"');
    expect(noDecisionHtml).toContain('You are: Coordinator');

    // Other roles' panels, 3 role tabs, intro hero, and member key panel are hidden
    expectHiddenContainer(noDecisionHtml, 'role-tabs');
    expectHiddenContainer(noDecisionHtml, 'intro-hero');
    expectHiddenContainer(noDecisionHtml, 'committee-member-hidden');
    expectHiddenContainer(noDecisionHtml, 'role-panel-treasurer');
    expectHiddenContainer(noDecisionHtml, 'role-panel-auditor');

    // No demo signing buttons anywhere
    expect(noDecisionHtml).not.toContain('data-testid="demo-sign-boris"');
    expect(noDecisionHtml).not.toContain('data-testid="demo-endorse-boris"');

    // Stepper: rules/votes belong to coordinator; request/sent/closed are role-locked
    expect(openingTagByTestId(noDecisionHtml, 'step-rules')).not.toContain('data-role-locked="true"');
    expect(openingTagByTestId(noDecisionHtml, 'step-votes')).not.toContain('data-role-locked="true"');
    for (const stepId of ['request', 'sent', 'closed']) {
      expect(openingTagByTestId(noDecisionHtml, `step-${stepId}`)).toContain(
        'data-role-locked="true"'
      );
    }

    // Advanced area stays collapsed even in real mode
    expectAdvancedCollapsed(noDecisionHtml);

    // 2. Grant with decision & endorsements shows k of n rules endorsed, votes, recusals, members
    const votingHtml = renderApp(votingData, (store) =>
      saveStoredEntryRole('coordinator', store)
    );
    expect(votingHtml).toContain('2 of 3 (2 required)');
    expect(votingHtml).toContain('0 of 2');
    expect(votingHtml).toContain('Aliya (aliya)');
    expect(votingHtml).toContain('0.25 TAZ');
    expect(votingHtml).toContain('Milestone 1 delivery');
  });

  it('Member view shows My committee key, read-only decision summary, recusal status, single primary sign action, export, and hides other roles', () => {
    const { aliyaKey, borisKey, rulesPendingWithDecisionData, votingData } =
      createRealGrantFixtures();

    // 1. Rules pending with Boris loaded -> primary action is "Endorse rules as boris", badge shows boris
    const endorseHtml = renderApp(rulesPendingWithDecisionData, (store) => {
      saveStoredEntryRole('member', store);
      saveRememberedCommitteeKey(borisKey, store);
    });
    expectVisibleContainer(endorseHtml, 'role-view-member');
    expectVisibleContainer(endorseHtml, 'role-panel-committee');
    expectVisibleContainer(endorseHtml, 'my-committee-key-panel');
    expect(endorseHtml).toContain('You are: Committee member — boris');
    expect(endorseHtml).toContain('Endorse rules as boris');
    expect(endorseHtml).toContain('data-testid="member-open-grant-btn"');
    expect(endorseHtml).toContain('data-testid="member-export-grant-btn"');
    expect(endorseHtml).toContain('data-testid="member-decision-summary"');
    expect(endorseHtml).toContain('0.25 TAZ');
    expect(endorseHtml).toContain('Milestone 1 delivery');
    expect(endorseHtml).toContain('You (boris) are eligible to vote on m1');

    // Other roles' panels and tabs are hidden; coordinator forms and demo buttons absent
    expectHiddenContainer(endorseHtml, 'role-tabs');
    expectHiddenContainer(endorseHtml, 'intro-hero');
    expectHiddenContainer(endorseHtml, 'role-panel-treasurer');
    expectHiddenContainer(endorseHtml, 'role-panel-auditor');
    expect(endorseHtml).not.toContain('data-testid="new-grant-card"');
    expect(endorseHtml).not.toContain('data-testid="new-decision-form"');
    expect(endorseHtml).not.toContain('data-testid="demo-sign-boris"');
    expect(endorseHtml).not.toContain('data-testid="declare-recusal-form"');

    // Stepper: rules/votes unlocked; request/sent/closed role-locked
    expect(openingTagByTestId(endorseHtml, 'step-rules')).not.toContain('data-role-locked="true"');
    expect(openingTagByTestId(endorseHtml, 'step-votes')).not.toContain('data-role-locked="true"');
    for (const stepId of ['request', 'sent', 'closed']) {
      expect(openingTagByTestId(endorseHtml, `step-${stepId}`)).toContain(
        'data-role-locked="true"'
      );
    }
    expectAdvancedCollapsed(endorseHtml);

    // 2. Voting state with Boris loaded -> primary action is "Approve this decision as boris"
    const approveHtml = renderApp(votingData, (store) => {
      saveStoredEntryRole('member', store);
      saveRememberedCommitteeKey(borisKey, store);
    });
    expect(approveHtml).toContain('Approve this decision as boris');
    const actionBtnTag =
      approveHtml.match(/<button[^>]*data-testid="my-key-action-btn"[^>]*>/)?.[0] ?? '';
    expect(actionBtnTag).toContain('data-variant="filled"');
    expect(actionBtnTag).not.toContain('disabled=""');

    // 3. Recused member Aliya sees explicit recusal warning
    const recusedHtml = renderApp(votingData, (store) => {
      saveStoredEntryRole('member', store);
      saveRememberedCommitteeKey(aliyaKey, store);
    });
    expect(recusedHtml).toContain('You are: Committee member — aliya');
    expect(recusedHtml).toContain('You (aliya) are recused on m1');
  });

  it('M1: a created key that is not in the demo grant shows ONE calm explanation and no duplicate mismatch/load-again warnings', () => {
    const freshBoris = generateCommitteeKey('boris');
    expect(freshBoris.ok).toBe(true);
    if (!freshBoris.ok) return;

    const html = renderApp(createInitialDemoData(), (store) => {
      saveStoredEntryRole('member', store);
      saveRememberedCommitteeKey(freshBoris.key, store);
    });

    const calm =
      'This key is not in the current grant (the demo uses public DEMO keys). Send your public key to the coordinator, or open your grant link.';
    expect(html).toContain('data-testid="my-key-mismatch-alert"');
    // Exactly one occurrence: in the key panel's status alert.
    expect(html.split(calm).length - 1).toBe(1);
    expect(html).not.toContain('verify you pasted the right key');
    expect(html).not.toContain('not registered in the active grant rules');
    expect(html).not.toContain('data-testid="my-key-action-reason"');
    // The member view no longer asks to create/load the key again.
    expect(html).not.toContain('Create or load your key above to check whether you are recused.');
    // The next-step line prompts sharing the public key, not opening another grant file.
    expect(html).toContain('Ask the coordinator to register your public key');
    expect(html).not.toContain('Open the grant file that registers');
    // The summary row reports the viewer's own status instead of Aliya's recusal.
    expect(extractDdByTestId(html, 'member-my-status').trim()).toBe('No key loaded');
    expect(html).not.toContain(freshBoris.key.secretKey);
  });

  it('M3/N6: decision summary shows the viewer’s own status plus a full committee roster and a separate recusals row', () => {
    const { aliyaKey, borisKey, rulesPendingWithDecisionData, votingData } =
      createRealGrantFixtures();

    // Before anyone endorses, the roster still lists every member with a status (N6).
    const pendingHtml = renderApp(rulesPendingWithDecisionData, (store) => {
      saveStoredEntryRole('member', store);
      saveRememberedCommitteeKey(borisKey, store);
    });
    expect(extractDdByTestId(pendingHtml, 'member-committee-roster').trim()).toBe(
      'Aliya — Recused on m1, Boris — Pending, Dana — Pending'
    );
    // "My status" is the viewer's own eligibility (M3).
    expect(extractDdByTestId(pendingHtml, 'member-my-status').trim()).toBe('Eligible to vote');
    // Recusals get their own row (M3).
    expect(extractDdByTestId(pendingHtml, 'member-recusals-list').trim()).toBe('Aliya');

    // After endorsements the roster marks endorsed members; Aliya stays recused.
    const votingHtml = renderApp(votingData, (store) => {
      saveStoredEntryRole('member', store);
      saveRememberedCommitteeKey(borisKey, store);
    });
    expect(extractDdByTestId(votingHtml, 'member-committee-roster').trim()).toBe(
      'Aliya — Recused on m1, Boris — Endorsed, Dana — Endorsed'
    );

    // The recused member sees "Recused" as her own status (M3).
    const aliyaHtml = renderApp(votingData, (store) => {
      saveStoredEntryRole('member', store);
      saveRememberedCommitteeKey(aliyaKey, store);
    });
    expect(extractDdByTestId(aliyaHtml, 'member-my-status').trim()).toBe('Recused');
  });

  it('server-mode next-step hints use live-sync wording; offline mode keeps the grant-file wording', () => {
    const tEn = (key: Key, args?: I18nArgs) => translate(DICTIONARIES.en, key, args);
    const base = {
      role: 'member' as const,
      status: 'voting' as const,
      isDemoMode: false,
      needsFirstDecision: false,
      isRulesPending: false,
      hasLoadedKey: true,
      loadedMemberId: 'boris',
      loadedKeyMatchesGrant: true,
      memberIsRecused: false,
      memberAlreadyEndorsed: false,
      memberAlreadyApproved: false,
      openedInThisSession: true,
      canShowOpenRequestVisual: false,
      requestFailedReconcile: false,
      memoMatches: false,
    };

    // Offline keeps the file-passing wording.
    expect(buildRoleNextStepText(base, tEn)).toBe(
      'Next step: Click Approve this decision as boris below, then send the grant file to the next person.'
    );
    expect(
      buildRoleNextStepText({ ...base, memberAlreadyApproved: true }, tEn)
    ).toBe('Next step: Export the grant file and send it to the next person.');

    // Server mode never asks to send/export the grant file to anyone.
    const srvApprove = buildRoleNextStepText({ ...base, isServerGrant: true }, tEn);
    expect(srvApprove).toBe(
      'Next step: Click Approve this decision as boris below — your approval is saved to the shared grant and others see it live.'
    );
    expect(srvApprove).not.toContain('grant file');

    const srvSendNext = buildRoleNextStepText(
      { ...base, isServerGrant: true, memberAlreadyApproved: true },
      tEn
    );
    expect(srvSendNext).toBe('Next step: Saved to the shared grant — others see it live.');
    expect(srvSendNext).not.toContain('grant file');

    const srvDone = buildRoleNextStepText(
      { ...base, isServerGrant: true, status: 'approved' },
      tEn
    );
    expect(srvDone).toBe('Next step: Quorum reached — the shared grant is updated and others see it live.');

    const srvRecused = buildRoleNextStepText(
      { ...base, isServerGrant: true, memberIsRecused: true },
      tEn
    );
    expect(srvRecused).toBe('Next step: You are recused on this milestone — no signature is needed from you.');

    expect(
      buildRoleNextStepText({ ...base, isServerGrant: true, hasLoadedKey: false, loadedMemberId: null }, tEn)
    ).toBe('Next step: Create or load your committee key below to sign.');

    expect(
      buildRoleNextStepText({ ...base, isServerGrant: true, loadedKeyMatchesGrant: false }, tEn)
    ).toBe('Next step: Load the key file that matches your member ID (boris).');

    // Offline demo mode with a created key that is not in the demo grant prompts
    // sharing the public key instead of asking to open/load another grant file.
    expect(
      buildRoleNextStepText({ ...base, isDemoMode: true, loadedKeyMatchesGrant: false }, tEn)
    ).toBe(
      'Next step: Ask the coordinator to register your public key, then open the grant link you received.'
    );
  });

  it('Treasurer view shows approval summary, payment request/export controls, and hides committee signing, auditor, and role tabs', () => {
    const initial = createInitialDemoData();
    const afterBoris = signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T21:41:01.000Z');
    const approved = signDemo(afterBoris, DEMO_DECISION, 'dana', '2026-12-20T21:41:02.000Z');

    const html = renderApp(approved, (store) => saveStoredEntryRole('treasurer', store));

    expectVisibleContainer(html, 'role-panel-treasurer');
    expect(html).toContain('You are: Treasurer');
    expect(html).toContain('data-testid="treasurer-approval-summary"');
    expect(html).toContain('Quorum reached');
    expect(html).toContain('Boris and Dana (2 of 2)');
    expect(html).toContain('Aliya');
    expect(html).toContain('Open payment request');
    expect(html).toContain('data-testid="treasurer-open-grant-btn"');
    expect(html).toContain('data-testid="treasurer-export-grant-btn"');

    // Signing tools (committee panel), auditor panel, intro hero, and 3 role tabs are hidden
    expectHiddenContainer(html, 'role-tabs');
    expectHiddenContainer(html, 'intro-hero');
    expectHiddenContainer(html, 'role-panel-committee');
    expectHiddenContainer(html, 'role-panel-auditor');

    // Stepper: rules & votes role-locked; request/sent/closed belong to treasurer
    expect(openingTagByTestId(html, 'step-rules')).toContain('data-role-locked="true"');
    expect(openingTagByTestId(html, 'step-votes')).toContain('data-role-locked="true"');
    expect(openingTagByTestId(html, 'step-request')).not.toContain('data-role-locked="true"');
    expect(openingTagByTestId(html, 'step-sent')).not.toContain('data-role-locked="true"');
    expect(openingTagByTestId(html, 'step-closed')).not.toContain('data-role-locked="true"');
    expectAdvancedCollapsed(html);
  });

  it('Recipient/auditor view shows outcome summary, memo check, export, exact CLI verify command, and hides committee & treasurer', () => {
    const initial = createInitialDemoData();
    const afterBoris = signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T21:42:01.000Z');
    const approved = signDemo(afterBoris, DEMO_DECISION, 'dana', '2026-12-20T21:42:02.000Z');
    const jOpen = appendEntry(
      approved.journal,
      'request-opened',
      { decisionHash: decisionHash(DEMO_DECISION), uri: buildRequest(DEMO_DECISION) },
      '2026-12-20T21:42:03.000Z'
    );
    const jPaid = appendEntry(
      jOpen,
      'paid-claimed',
      { txid: 'demo-tx-001', demo: true },
      '2026-12-20T21:42:04.000Z'
    );
    const jClosed = appendEntry(jPaid, 'closed', {}, '2026-12-20T21:42:05.000Z');
    const closedData: StoredData = {
      journal: jClosed,
      decisions: approved.decisions,
      head: computeJournalHead(jClosed),
    };

    const html = renderApp(closedData, (store) => saveStoredEntryRole('auditor', store));

    expectVisibleContainer(html, 'role-panel-auditor');
    expect(html).toContain('You are: Recipient &amp; auditor');
    expect(html).toContain('data-testid="auditor-outcome-summary"');
    expect(html).toContain(
      'Approved by Boris and Dana · Aliya recused · paid txid demo-tx-001 (demo) · closed'
    );
    expect(html).toContain('Check Wallet Memo Fingerprint');
    expect(html).toContain('Export bundle.json');
    expect(html).toContain(
      `node cli/zgg.ts verify bundle-${DEMO_RULES.grantId}-m1.json --expect-rules ${rulesHash(DEMO_RULES)}`
    );

    // Other panels & tabs hidden
    expectHiddenContainer(html, 'role-tabs');
    expectHiddenContainer(html, 'intro-hero');
    expectHiddenContainer(html, 'role-panel-committee');
    expectHiddenContainer(html, 'role-panel-treasurer');

    // Stepper: only closed belongs to auditor; rules/votes/request/sent are role-locked
    for (const stepId of ['rules', 'votes', 'request', 'sent']) {
      expect(openingTagByTestId(html, `step-${stepId}`)).toContain('data-role-locked="true"');
    }
    expect(openingTagByTestId(html, 'step-closed')).not.toContain('data-role-locked="true"');
    expectAdvancedCollapsed(html);
  });

  it('Demo role keeps the full view with all three role tabs and full stepper unlocked for demo', () => {
    const html = renderApp(createInitialDemoData(), (store) =>
      saveStoredEntryRole('demo', store)
    );

    expect(html).toContain('You are: Demo');
    expectVisibleContainer(html, 'role-tabs');
    expectVisibleContainer(html, 'intro-hero');
    expectVisibleContainer(html, 'role-panel-committee');
    expect(html).toContain('data-testid="role-tab-committee"');
    expect(html).toContain('data-testid="role-tab-treasurer"');
    expect(html).toContain('data-testid="role-tab-auditor"');
    expect(html).toContain('data-testid="demo-sign-boris"');
    expect(html).not.toContain('data-role-locked="true"');
    expectAdvancedCollapsed(html);
  });

  it('Pure helpers format role badges, step ownership, and outcome summary cleanly across languages', () => {
    const tEn = (key: Key, args?: I18nArgs) => translate(DICTIONARIES.en, key, args);
    expect(formatRoleBadgeLabel('member', 'boris', tEn)).toBe('You are: Committee member — boris');
    expect(formatRoleBadgeLabel('member', null, tEn)).toBe('You are: Committee member');
    expect(formatRoleBadgeLabel('coordinator', null, tEn)).toBe('You are: Coordinator');
    expect(formatRoleBadgeLabel('treasurer', null, tEn)).toBe('You are: Treasurer');
    expect(formatRoleBadgeLabel('auditor', null, tEn)).toBe('You are: Recipient & auditor');
    expect(formatRoleBadgeLabel('demo', null, tEn)).toBe('You are: Demo');

    expect(roleOwnsStep('coordinator', 'rules')).toBe(true);
    expect(roleOwnsStep('coordinator', 'request')).toBe(false);
    expect(roleOwnsStep('member', 'votes')).toBe(true);
    expect(roleOwnsStep('member', 'sent')).toBe(false);
    expect(roleOwnsStep('treasurer', 'request')).toBe(true);
    expect(roleOwnsStep('treasurer', 'votes')).toBe(false);
    expect(roleOwnsStep('auditor', 'closed')).toBe(true);
    expect(roleOwnsStep('auditor', 'sent')).toBe(false);
    expect(roleOwnsStep('demo', 'request')).toBe(true);

    const realTxid = 'ab'.repeat(32);
    expect(
      buildAuditorOutcomeLine(
        {
          rules: DEMO_RULES,
          milestoneId: 'm1',
          status: 'closed',
          countedApproverIds: ['boris', 'dana'],
          recusedMemberIds: ['aliya'],
          claim: { txid: realTxid, demo: false },
        },
        tEn
      )
    ).toBe(
      `Approved by Boris and Dana · Aliya recused · paid txid ${realTxid.slice(0, 10)}…${realTxid.slice(-8)} · closed`
    );

    const expectedBadgeByLang: Record<Lang, string> = {
      en: 'You are: Treasurer',
      ru: 'Ваша роль: Казначей',
      kk: 'Сіздің рөліңіз: Қазынашы',
    };
    for (const lang of ['en', 'ru', 'kk'] as const) {
      const html = renderApp(createInitialDemoData(), (store) => {
        saveStoredEntryRole('treasurer', store);
        saveStoredLang(lang, store);
      });
      expect(html).toContain(expectedBadgeByLang[lang]);
    }
  });

  it('renders role-aware stepper Next step lines that never mention tools hidden in that role', () => {
    const { aliyaKey, borisKey, noDecisionData, rulesPendingWithDecisionData, votingData } =
      createRealGrantFixtures();

    function extractNextStep(html: string): string {
      const m = html.match(/data-testid="next-step-guidance"[^>]*>([\s\S]*?)<\/p>/);
      expect(m, 'expected next-step-guidance element').not.toBeNull();
      return m![1]!;
    }

    // 1. Member view (voting, boris loaded)
    const memberVotingHtml = renderApp(votingData, (store) => {
      saveStoredEntryRole('member', store);
      saveRememberedCommitteeKey(borisKey, store);
    });
    const memberVotingStep = extractNextStep(memberVotingHtml);
    expect(memberVotingStep).toBe(
      'Next step: Click Approve this decision as boris below, then send the grant file to the next person.'
    );
    expect(memberVotingStep).not.toMatch(
      /Sign with my key|Add external signature|Open payment request|Reset demo/i
    );

    // 2. Member view (rules-pending, boris loaded)
    const memberEndorseHtml = renderApp(rulesPendingWithDecisionData, (store) => {
      saveStoredEntryRole('member', store);
      saveRememberedCommitteeKey(borisKey, store);
    });
    const memberEndorseStep = extractNextStep(memberEndorseHtml);
    expect(memberEndorseStep).toBe(
      'Next step: Click Endorse rules as boris below, then send the grant file to the next person.'
    );
    expect(memberEndorseStep).not.toMatch(/Sign with my key|Add external signature/i);

    // 3. Member view (recused aliya)
    const memberRecusedHtml = renderApp(votingData, (store) => {
      saveStoredEntryRole('member', store);
      saveRememberedCommitteeKey(aliyaKey, store);
    });
    expect(extractNextStep(memberRecusedHtml)).toContain('recused');

    // 4. Coordinator view (0 decisions -> add first decision; voting -> send & import signed files)
    const coordNoDecHtml = renderApp(noDecisionData, (store) =>
      saveStoredEntryRole('coordinator', store)
    );
    expect(extractNextStep(coordNoDecHtml)).toContain('Add first decision');

    const coordVotingHtml = renderApp(votingData, (store) =>
      saveStoredEntryRole('coordinator', store)
    );
    const coordVotingStep = extractNextStep(coordVotingHtml);
    expect(coordVotingStep).toBe(
      'Next step: Send the grant file to committee members and import their signed files.'
    );
    expect(coordVotingStep).not.toMatch(
      /Sign with my key|Add external signature|Open payment request|Reset demo/i
    );

    // 5. Treasurer view (approved -> Open payment request; voting -> waiting for quorum)
    const approvedDemo = signDemo(
      signDemo(createInitialDemoData(), DEMO_DECISION, 'boris', '2026-12-20T21:50:01.000Z'),
      DEMO_DECISION,
      'dana',
      '2026-12-20T21:50:02.000Z'
    );
    const treasApprovedHtml = renderApp(approvedDemo, (store) =>
      saveStoredEntryRole('treasurer', store)
    );
    const treasApprovedStep = extractNextStep(treasApprovedHtml);
    expect(treasApprovedStep).toContain('Open payment request');
    expect(treasApprovedStep).not.toMatch(/Sign with my key|Sign as|Endorse rules|Reset demo/i);

    const treasVotingHtml = renderApp(votingData, (store) =>
      saveStoredEntryRole('treasurer', store)
    );
    const treasVotingStep = extractNextStep(treasVotingHtml);
    expect(treasVotingStep).toContain('Waiting for committee quorum');
    expect(treasVotingStep).not.toMatch(/Sign with my key|Add external signature|Sign as/i);

    // 6. Auditor view -> never mentions signing or payment-request opening tools
    const auditorHtml = renderApp(approvedDemo, (store) =>
      saveStoredEntryRole('auditor', store)
    );
    const auditorStep = extractNextStep(auditorHtml);
    expect(auditorStep).toContain('zgg verify');
    expect(auditorStep).not.toMatch(/Sign with my key|Open payment request|Reset demo/i);

    // 7. Pure helper sanity for member without key
    const tEn = (key: Key, args?: I18nArgs) => translate(DICTIONARIES.en, key, args);
    expect(
      buildRoleNextStepText(
        {
          role: 'member',
          status: 'voting',
          isDemoMode: false,
          needsFirstDecision: false,
          isRulesPending: false,
          hasLoadedKey: false,
          loadedMemberId: null,
          loadedKeyMatchesGrant: false,
          memberIsRecused: false,
          memberAlreadyEndorsed: false,
          memberAlreadyApproved: false,
          openedInThisSession: false,
          canShowOpenRequestVisual: false,
          requestFailedReconcile: false,
          memoMatches: false,
        },
        tEn
      )
    ).toBe('Next step: Create or load your committee key below, then open the grant file.');
  });

  it('shows Reset demo in header only for demo/default, and moves it into collapsed Advanced for all real roles', () => {
    const initial = createInitialDemoData();

    function extractHeader(html: string): string {
      const m = html.match(/<header[\s\S]*?<\/header>/);
      expect(m, 'expected <header> element').not.toBeNull();
      return m![0];
    }

    // Demo role -> Reset demo is in header, not duplicated inside Advanced
    const demoHtml = renderApp(initial, (store) => saveStoredEntryRole('demo', store));
    expect(extractHeader(demoHtml)).toContain('data-testid="header-reset-demo-btn"');
    expect(extractHeader(demoHtml)).toContain('Reset demo');
    expect(demoHtml).not.toContain('data-testid="advanced-reset-demo-btn"');

    // Every real role -> Reset demo is hidden from header and reachable inside collapsed Advanced
    for (const role of ['coordinator', 'member', 'treasurer', 'auditor'] as const) {
      const html = renderApp(initial, (store) => saveStoredEntryRole(role, store));
      const header = extractHeader(html);
      expect(header, `${role} header must not contain header-reset-demo-btn`).not.toContain(
        'data-testid="header-reset-demo-btn"'
      );
      expect(header, `${role} header must not show Reset demo`).not.toContain('Reset demo');

      // Reachable inside Advanced (which starts collapsed)
      const advStart = html.indexOf('data-testid="advanced-area"');
      expect(advStart).toBeGreaterThan(-1);
      expect(html.slice(advStart)).toContain('data-testid="advanced-reset-demo-btn"');
      expect(html.slice(advStart)).toContain('Reset demo');
      expectAdvancedCollapsed(html);
    }
  });
});
