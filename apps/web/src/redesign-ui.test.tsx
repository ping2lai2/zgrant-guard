import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { appendEntry, buildRequest, decisionHash, hexToBytes, signDecision } from './core.ts';
import type { Decision } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS } from './demo-fixtures.ts';
import { STORAGE_KEY, computeJournalHead, createInitialDemoData, saveStoredData } from './storage.ts';
import type { StoredData } from './storage.ts';
import {
  UI_COLOR_SCHEME_KEY,
  UI_INTRO_COLLAPSED_KEY,
  getRecommendedRole,
  getRoleForStep,
  readIntroCollapsed,
  readStoredColorScheme,
  saveIntroCollapsed,
  saveStoredColorScheme,
} from './ui-prefs.ts';
import { formatTaz, tazToZat, zatToTaz } from './grant-flow.ts';
import { zggTheme } from './theme.ts';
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

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

describe('Redesign UI: hero, role tabs, Advanced area, and copy', () => {
  it('stores intro collapse and color scheme in dedicated UI localStorage keys separate from zgg:v1', () => {
    const store = createMemoryStorage();
    expect(UI_INTRO_COLLAPSED_KEY).not.toBe(STORAGE_KEY);
    expect(UI_COLOR_SCHEME_KEY).not.toBe(STORAGE_KEY);
    expect(UI_COLOR_SCHEME_KEY).not.toBe(UI_INTRO_COLLAPSED_KEY);
    expect(readIntroCollapsed(store)).toBe(false);
    saveIntroCollapsed(true, store);
    expect(readIntroCollapsed(store)).toBe(true);
    expect(store.getItem(STORAGE_KEY)).toBeNull();
    saveIntroCollapsed(false, store);
    expect(readIntroCollapsed(store)).toBe(false);

    expect(readStoredColorScheme(store)).toBe('auto');
    saveStoredColorScheme('light', store);
    expect(readStoredColorScheme(store)).toBe('light');
    saveStoredColorScheme('dark', store);
    expect(readStoredColorScheme(store)).toBe('dark');
    expect(store.getItem(STORAGE_KEY)).toBeNull();

    const html = renderApp(createInitialDemoData());
    expect(html).toContain('data-testid="theme-toggle"');
  });

  it('renders expanded intro hero by default and collapsed summary when persisted', () => {
    const initial = createInitialDemoData();

    const expandedHtml = renderApp(initial);
    expect(expandedHtml).toContain('data-testid="intro-hero"');
    expect(expandedHtml).toContain('data-testid="start-guided-demo-btn"');
    expect(expandedHtml).toContain('Start guided demo');
    expect(expandedHtml).toContain('1. Committee');
    expect(expandedHtml).toContain('2. Treasurer');
    expect(expandedHtml).toContain('3. Recipient &amp; auditor');

    const collapsedHtml = renderApp(initial, (store) => saveIntroCollapsed(true, store));
    expect(collapsedHtml).toContain('hero-collapsed');
    expect(collapsedHtml).toContain('Show overview');
    expect(collapsedHtml).toContain('Start guided demo');
  });

  it('maps PayoutStatus and StepId to the expected role panel', () => {
    expect(getRecommendedRole({ status: 'rules-pending' })).toBe('committee');
    expect(getRecommendedRole({ status: 'voting' })).toBe('committee');
    expect(getRecommendedRole({ status: 'approved' })).toBe('treasurer');
    expect(getRecommendedRole({ status: 'request-open' })).toBe('treasurer');
    expect(getRecommendedRole({ status: 'sent-claimed' })).toBe('treasurer');
    expect(getRecommendedRole({ status: 'closed' })).toBe('auditor');
    expect(getRecommendedRole({ status: 'blocked', hasBlockedOpenRequest: false })).toBe('committee');
    expect(getRecommendedRole({ status: 'blocked', hasBlockedOpenRequest: true })).toBe('treasurer');

    expect(getRoleForStep('rules', 'voting')).toBe('committee');
    expect(getRoleForStep('votes', 'voting')).toBe('committee');
    expect(getRoleForStep('request', 'approved')).toBe('treasurer');
    expect(getRoleForStep('sent', 'request-open')).toBe('treasurer');
    expect(getRoleForStep('closed', 'sent-claimed')).toBe('treasurer');
    expect(getRoleForStep('closed', 'closed')).toBe('auditor');
  });

  it('mounts all three role panels, highlights the active role, and places real-mode tools in Advanced', () => {
    const initial = createInitialDemoData();
    const votingHtml = renderApp(initial);

    // All three role tabs and panels stay mounted in the DOM
    expect(votingHtml).toContain('data-testid="role-tab-committee"');
    expect(votingHtml).toContain('data-testid="role-tab-treasurer"');
    expect(votingHtml).toContain('data-testid="role-tab-auditor"');
    expect(votingHtml).toContain('data-testid="role-panel-committee"');
    expect(votingHtml).toContain('data-testid="role-panel-treasurer"');
    expect(votingHtml).toContain('data-testid="role-panel-auditor"');
    expect(votingHtml).toContain('data-testid="role-next-committee"');
    expect(votingHtml).toContain('data-testid="auditor-cli-card"');
    expect(votingHtml).toContain('node cli/zgg.ts verify');

    // Plain-language helper copy present
    expect(votingHtml).toContain(
      'Committee members sign the decision. Members with a conflict are not counted.'
    );

    // Advanced area holds real-mode tools & technical details (collapsed in demo mode)
    const advStart = votingHtml.indexOf('data-testid="advanced-area"');
    expect(advStart).toBeGreaterThan(-1);
    const advSection = votingHtml.slice(advStart);
    expect(advSection).toContain('data-testid="start-new-grant-btn"');
    expect(advSection).toContain('Import bundle.json');
    expect(advSection).toContain('data-testid="own-key-form"');
    expect(advSection).toContain('data-testid="external-approval-form"');
    expect(advSection).toContain('data-testid="journal-technical-details"');

    // Required accessible names remain present in the rendered DOM
    for (const label of [
      'Reset demo',
      'Sign as Aliya',
      'Sign as Boris',
      'Sign as Dana',
      'Edit a copy',
      'Open payment request',
      'Export bundle.json',
      'Start a new grant',
      'Sign with my key',
      'Declare recusal',
      'Check Wallet Memo Fingerprint',
    ]) {
      expect(votingHtml).toContain(label);
    }

    // Once approved -> Treasurer is highlighted as next
    const b = signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T18:00:01.000Z');
    const approved = signDemo(b, DEMO_DECISION, 'dana', '2026-12-20T18:00:02.000Z');
    const approvedHtml = renderApp(approved);
    expect(approvedHtml).toContain('data-testid="role-next-treasurer"');

    // Once closed -> Recipient & auditor is highlighted as next
    const jOpen = appendEntry(
      approved.journal,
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
      decisions: approved.decisions,
      head: computeJournalHead(jClosed),
    });
    expect(closedHtml).toContain('data-testid="role-next-auditor"');
  });

  it('Item 5: converts TAZ <-> amountZat with exact string arithmetic and keeps zatoshi inside Technical details', () => {
    expect(tazToZat('0.01')).toEqual({ ok: true, amountZat: '1000000' });
    expect(tazToZat('0.00000001')).toEqual({ ok: true, amountZat: '1' });
    expect(tazToZat('1')).toEqual({ ok: true, amountZat: '100000000' });
    expect(tazToZat('12.34567890')).toEqual({ ok: true, amountZat: '1234567890' });
    expect(tazToZat('0.000000001').ok).toBe(false);
    expect(tazToZat('0').ok).toBe(false);
    expect(tazToZat('0.00000000').ok).toBe(false);
    expect(tazToZat('-0.01').ok).toBe(false);
    expect(tazToZat('21000000.00000001').ok).toBe(false);

    expect(zatToTaz('1000000')).toBe('0.01');
    expect(zatToTaz('1')).toBe('0.00000001');
    expect(zatToTaz('100000000')).toBe('1');
    expect(formatTaz('1000000')).toBe('0.01 TAZ');
    expect(formatTaz('1')).toBe('0.00000001 TAZ');

    // Primary decision display shows '0.01 TAZ' and puts 'amountZat' inside collapsed Technical details
    const initial = createInitialDemoData();
    const html = renderApp(initial);
    const techStart = html.indexOf('data-testid="decision-technical-details"');
    expect(techStart).toBeGreaterThan(-1);
    const techEnd = html.indexOf('</pre>', techStart);
    expect(techEnd).toBeGreaterThan(techStart);
    const beforeTech = html.slice(0, techStart);
    const insideTech = html.slice(techStart, techEnd);
    expect(beforeTech).toContain('0.01 TAZ');
    expect(beforeTech).not.toContain('1000000 zat');
    expect(insideTech).toContain('<dt>amountZat</dt>');
    expect(insideTech).toContain('1000000 zat');
  });

  it('sets pointer cursor on enabled interactive controls and not-allowed on disabled controls', () => {
    expect(zggTheme.cursorType).toBe('pointer');
    const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
    expect(css).toMatch(/button:not\(:disabled\)[\s\S]*?cursor:\s*pointer;/);
    expect(css).toContain("[role='button']");
    expect(css).toContain("[role='tab']");
    expect(css).toContain('label[for]');
    expect(css).toContain('.mantine-Accordion-control:not(:disabled)');
    expect(css).toMatch(/button:disabled[\s\S]*?cursor:\s*not-allowed;/);
  });
});
