import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { appendEntry, buildRequest, decisionHash, hexToBytes, signDecision } from './core.ts';
import type { Decision } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS } from './demo-fixtures.ts';
import { computeJournalHead, createInitialDemoData, saveStoredData } from './storage.ts';
import type { StoredData } from './storage.ts';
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

function countFilledButtons(html: string): number {
  return (html.match(/<button[^>]*data-variant="filled"[^>]*>/g) ?? []).length;
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

describe('Visual redesign: locked steps/tabs and single primary action per state', () => {
  it('marks not-yet-available stepper steps locked: aria-disabled, inert, with an availability hint', () => {
    const html = renderApp(createInitialDemoData());

    // Voting state: rules done, votes current, the rest locked
    expect(html).toContain('data-testid="step-rules"');
    expect(html).toContain('data-testid="step-votes"');
    expect(html).toContain('data-testid="step-request"');

    for (const stepId of ['request', 'sent', 'closed']) {
      const stepTag = html.indexOf(`data-testid="step-${stepId}"`);
      expect(stepTag).toBeGreaterThan(-1);
      const stepBlock = html.slice(Math.max(0, stepTag - 250), stepTag + 1600);
      expect(stepBlock).toContain('data-step-state="upcoming"');
      expect(stepBlock).toContain('aria-disabled="true"');
      expect(stepBlock).toContain('tabindex="-1"');
      expect(stepBlock).toContain('title="');
      expect(stepBlock).toContain('zgg-step-item step-locked');
      expect(stepBlock).toContain('zgg-step-btn');
    }

    // Reached steps stay available and clickable
    const rulesTag = html.indexOf('data-testid="step-rules"');
    expect(html.slice(Math.max(0, rulesTag - 250), rulesTag + 900)).toContain('data-step-state="done"');
    expect(html.slice(Math.max(0, rulesTag - 250), rulesTag + 900)).not.toContain('aria-disabled="true"');
    const votesTag = html.indexOf('data-testid="step-votes"');
    expect(html.slice(Math.max(0, votesTag - 250), votesTag + 900)).toContain('data-step-state="current"');
    expect(html.slice(Math.max(0, votesTag - 250), votesTag + 900)).not.toContain('aria-disabled="true"');
  });

  it('locks not-yet-available role tabs and unlocks them as the flow advances', () => {
    const votingHtml = renderApp(createInitialDemoData());

    const treasurerTab = votingHtml.indexOf('data-testid="role-tab-treasurer"');
    expect(treasurerTab).toBeGreaterThan(-1);
    const treasurerBlock = votingHtml.slice(Math.max(0, treasurerTab - 300), treasurerTab + 1200);
    expect(treasurerBlock).toContain('zgg-role-tab role-locked');
    expect(treasurerBlock).toContain('disabled');
    expect(treasurerBlock).toContain('aria-disabled="true"');

    const auditorTab = votingHtml.indexOf('data-testid="role-tab-auditor"');
    const auditorBlock = votingHtml.slice(Math.max(0, auditorTab - 300), auditorTab + 1200);
    expect(auditorBlock).toContain('role-locked');
    expect(auditorBlock).toContain('aria-disabled="true"');

    const committeeTab = votingHtml.indexOf('data-testid="role-tab-committee"');
    const committeeBlock = votingHtml.slice(Math.max(0, committeeTab - 300), committeeTab + 1200);
    expect(committeeBlock).not.toContain('role-locked');

    // Quorum reached: treasurer unlocks, auditor stays locked
    const atQuorum = signDemo(
      signDemo(createInitialDemoData(), DEMO_DECISION, 'boris', '2026-12-20T18:00:01.000Z'),
      DEMO_DECISION,
      'dana',
      '2026-12-20T18:00:02.000Z'
    );
    const quorumHtml = renderApp(atQuorum);
    const quorumTreasurer = quorumHtml.indexOf('data-testid="role-tab-treasurer"');
    expect(quorumHtml.slice(Math.max(0, quorumTreasurer - 300), quorumTreasurer + 1200)).not.toContain('role-locked');
    const quorumAuditor = quorumHtml.indexOf('data-testid="role-tab-auditor"');
    expect(quorumHtml.slice(Math.max(0, quorumAuditor - 300), quorumAuditor + 1200)).toContain('role-locked');

    // Closed: every role is reachable
    const jOpen = appendEntry(
      atQuorum.journal,
      'request-opened',
      { decisionHash: decisionHash(DEMO_DECISION), uri: buildRequest(DEMO_DECISION) },
      '2026-12-20T18:00:03.000Z'
    );
    const jPaid = appendEntry(
      jOpen,
      'paid-claimed',
      { txid: 'demo-tx-001', demo: true },
      '2026-12-20T18:00:04.000Z'
    );
    const jClosed = appendEntry(jPaid, 'closed', {}, '2026-12-20T18:00:05.000Z');
    const closedHtml = renderApp({
      journal: jClosed,
      decisions: atQuorum.decisions,
      head: computeJournalHead(jClosed),
    });
    expect(closedHtml).not.toContain('role-locked');
  });

  it('renders exactly one filled (primary) action per main state', () => {
    // Voting: the single primary is the first eligible demo sign button
    const votingHtml = renderApp(createInitialDemoData());
    expect(countFilledButtons(votingHtml)).toBe(1);
    expect(votingHtml).toContain('data-testid="demo-sign-boris"');
    const borisBtn = votingHtml.indexOf('data-testid="demo-sign-boris"');
    expect(votingHtml.slice(Math.max(0, borisBtn - 300), borisBtn + 400)).toContain('data-variant="filled"');
    const danaBtn = votingHtml.indexOf('data-testid="demo-sign-dana"');
    expect(votingHtml.slice(Math.max(0, danaBtn - 300), danaBtn + 400)).toContain('data-variant="default"');

    // Quorum reached: the single primary is "Open payment request"
    const atQuorum = signDemo(
      signDemo(createInitialDemoData(), DEMO_DECISION, 'boris', '2026-12-20T18:00:01.000Z'),
      DEMO_DECISION,
      'dana',
      '2026-12-20T18:00:02.000Z'
    );
    const quorumHtml = renderApp(atQuorum);
    expect(countFilledButtons(quorumHtml)).toBe(1);

    // Request open: the single primary is "Mark as sent" (reconciliation after reload)
    const jOpen = appendEntry(
      atQuorum.journal,
      'request-opened',
      { decisionHash: decisionHash(DEMO_DECISION), uri: buildRequest(DEMO_DECISION) },
      '2026-12-20T18:00:03.000Z'
    );
    const requestOpenHtml = renderApp({
      journal: jOpen,
      decisions: atQuorum.decisions,
      head: computeJournalHead(jOpen),
    });
    expect(countFilledButtons(requestOpenHtml)).toBe(1);
    // The single filled action is "Mark as sent" (reconciliation after reload)
    const filledBtn = requestOpenHtml.match(/<button[^>]*data-variant="filled"[^>]*>/);
    expect(filledBtn).not.toBeNull();
    expect(requestOpenHtml.slice(filledBtn!.index!, filledBtn!.index! + 1200)).toContain('Mark as sent');
  });
});
