import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  appendEntry,
  buildRequest,
  decisionHash,
  hexToBytes,
  signDecision,
  verifyJournal,
} from './core.ts';
import type { Decision } from './core.ts';
import { DEMO_DECISION, DEMO_KEYS, DEMO_RULES } from './demo-fixtures.ts';
import {
  STORAGE_KEY,
  buildVerifiedExportBundle,
  computeJournalHead,
  createInitialDemoData,
  saveStoredData,
} from './storage.ts';
import type { StoredData } from './storage.ts';
import { getCurrentPeriodEndorsements } from './real-mode.ts';
import { buildFlowStepper } from './ux-guidance.ts';
import { formatImportError, formatTxidError } from './ux-errors.ts';
import { App } from './App.tsx';
import { en } from './i18n/en.ts';
import { ru } from './i18n/ru.ts';
import { kk } from './i18n/kk.ts';
import {
  DICTIONARIES,
  LANG_AUTONYMS,
  UI_LANG_STORAGE_KEY,
  applyHtmlLang,
  isLang,
  readStoredLang,
  saveStoredLang,
  translate,
} from './i18n/index.ts';
import type { Lang } from './i18n/index.ts';
import { interpolate, pluralKk, pluralRu } from './i18n/helpers.ts';

function createMemoryStorage(seed: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(seed));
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

function seedStoredData(data: StoredData, lang?: Lang): Storage {
  const store = createMemoryStorage();
  const saved = saveStoredData(data, null, store);
  if (!saved.ok) throw new Error('Failed to seed test storage');
  if (lang) saveStoredLang(lang, store);
  return store;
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

/** Advance the README demo flow from the pre-endorsed initial state to closed. */
function runDemoFlow(): StoredData {
  const initial = createInitialDemoData();
  const afterBoris = signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T16:00:01.000Z');
  const atQuorum = signDemo(afterBoris, DEMO_DECISION, 'dana', '2026-12-20T16:00:02.000Z');
  const uri = buildRequest(DEMO_DECISION);
  const openedJournal = appendEntry(
    atQuorum.journal,
    'request-opened',
    { decisionHash: decisionHash(DEMO_DECISION), uri },
    '2026-12-20T16:00:03.000Z'
  );
  const opened: StoredData = {
    journal: openedJournal,
    decisions: atQuorum.decisions,
    head: computeJournalHead(openedJournal),
  };
  const claimedJournal = appendEntry(
    opened.journal,
    'paid-claimed',
    { txid: 'ab'.repeat(32), demo: false },
    '2026-12-20T16:00:04.000Z'
  );
  const claimed: StoredData = {
    journal: claimedJournal,
    decisions: opened.decisions,
    head: computeJournalHead(claimedJournal),
  };
  const closedJournal = appendEntry(claimed.journal, 'closed', {}, '2026-12-20T16:00:05.000Z');
  return {
    journal: closedJournal,
    decisions: claimed.decisions,
    head: computeJournalHead(closedJournal),
  };
}

describe('i18n dictionaries: typed keys, completeness, interpolation, plurals', () => {
  it('ru and kk cover every en key with non-empty content', () => {
    const enKeys = Object.keys(en) as (keyof typeof en)[];
    expect(enKeys.length).toBeGreaterThan(300);
    for (const dict of [ru, kk]) {
      const dictKeys = new Set(Object.keys(dict));
      for (const key of enKeys) {
        expect(dictKeys.has(key), `${key} missing`).toBe(true);
        const value = dict[key];
        if (typeof value === 'string') {
          expect(value.trim().length, `${key} empty`).toBeGreaterThan(0);
        } else {
          const rendered = value({
            count: 5,
            total: 7,
            threshold: 2,
            name: 'Alice',
            names: 'Alice, Boris',
            amount: '1000000',
            hash: 'abc…123',
            milestone: 'm1',
            id: 'alice',
            button: 'Button',
            action: 'Action',
            word: 'approvals',
            status: 'voting',
            problems: 'p1',
            current: 1,
            eligible: 2,
            bytes: 10,
            max: 512,
            seq: 3,
            kind: 'approval',
            error: 'err',
            filename: 'bundle.json',
            members: 7,
            min: 1,
            index: 2,
          });
          expect(rendered.trim().length, `${key} empty (function)`).toBeGreaterThan(0);
        }
      }
      expect(dictKeys.size).toBe(enKeys.length);
    }
  });

  it('translate() interpolates placeholders and invokes function phrases', () => {
    expect(translate(en, 'status.rulesPendingFull', { count: 1, threshold: 3 })).toBe(
      'Rules awaiting committee signatures: 1 of 3'
    );
    expect(translate(ru, 'status.rulesPendingFull', { count: 1, threshold: 3 })).toBe(
      'Правила ждут подписей комитета: 1 из 3'
    );
    expect(translate(ru, 'summary.endorsedLabel', { count: 3, total: 3, threshold: 2 })).toBe(
      '3 из 3 участника утвердили · требуется 2'
    );
    expect(translate(ru, 'summary.endorsedLabel', { count: 5, total: 5, threshold: 2 })).toBe(
      '5 из 5 участников утвердили · требуется 2'
    );
    expect(translate(kk, 'status.rulesPendingFull', { count: 2, threshold: 3 })).toBe(
      'Ережелер комиссия қолтаңбасын күтіп тұр: 2 / 3'
    );
  });

  it('Russian and Kazakh plural helpers follow their grammar rules', () => {
    expect(pluralRu(1, 'голос', 'голоса', 'голосов')).toBe('голос');
    expect(pluralRu(2, 'голос', 'голоса', 'голосов')).toBe('голоса');
    expect(pluralRu(5, 'голос', 'голоса', 'голосов')).toBe('голосов');
    expect(pluralRu(21, 'голос', 'голоса', 'голосов')).toBe('голос');
    expect(pluralRu(22, 'голос', 'голоса', 'голосов')).toBe('голоса');
    expect(pluralRu(25, 'голос', 'голоса', 'голосов')).toBe('голосов');
    // Kazakh uses the singular counting form after any numeral.
    expect(pluralKk(1, 'дауыс')).toBe('дауыс');
    expect(pluralKk(5, 'дауыс')).toBe('дауыс');
    expect(interpolate('{count} / {threshold}', { count: 2, threshold: 3 })).toBe('2 / 3');
  });

  it('switching language changes a sample of labels (button, status, error)', () => {
    const initial = createInitialDemoData();

    const enHtml = renderAppWithStorage(seedStoredData(initial, 'en'));
    expect(enHtml).toMatch(/<button[^>]*>(?:<span[^>]*>)*Reset demo(?:<\/span>)*<\/button>/);
    expect(enHtml).toContain('>Voting</span>');
    expect(enHtml).toContain('Next step:');

    const ruHtml = renderAppWithStorage(seedStoredData(initial, 'ru'));
    expect(ruHtml).toMatch(/<button[^>]*>(?:<span[^>]*>)*Сбросить демо(?:<\/span>)*<\/button>/);
    expect(ruHtml).toContain('>Голосование</span>');
    expect(ruHtml).toContain('Следующий шаг:');
    expect(ruHtml).not.toMatch(/<button[^>]*>(?:<span[^>]*>)*Reset demo(?:<\/span>)*<\/button>/);

    const kkHtml = renderAppWithStorage(seedStoredData(initial, 'kk'));
    expect(kkHtml).toMatch(/<button[^>]*>(?:<span[^>]*>)*Демоны қалпына келтіру(?:<\/span>)*<\/button>/);
    expect(kkHtml).toContain('>Дауыс беру</span>');
    expect(kkHtml).toContain('Келесі қадам:');

    // Errors: human message changes, technical code stays as-is.
    const enErr = formatImportError('corrupt-bundle', 'details', en);
    const ruErr = formatImportError('corrupt-bundle', 'details', ru);
    expect(enErr.technical).toContain('code: import.corrupt-bundle (exit 2)');
    expect(ruErr.technical).toContain('code: import.corrupt-bundle (exit 2)');
    expect(enErr.message).not.toBe(ruErr.message);
    expect(ruErr.message).toContain('бандл');
    expect(formatTxidError('Enter a txid first', kk).message).toContain('txid');
  });

  it('the language dropdown renders English / Русский / Қазақша and shows the active language', () => {
    const initial = createInitialDemoData();
    expect(LANG_AUTONYMS).toEqual({ en: 'English', ru: 'Русский', kk: 'Қазақша' });

    const enHtml = renderAppWithStorage(seedStoredData(initial, 'en'));
    expect(enHtml).toContain('data-testid="lang-select"');
    expect(enHtml).toContain('aria-label="Language"');
    expect(enHtml).toContain('value="English"');

    const ruHtml = renderAppWithStorage(seedStoredData(initial, 'ru'));
    expect(ruHtml).toContain('value="Русский"');

    const kkHtml = renderAppWithStorage(seedStoredData(initial, 'kk'));
    expect(kkHtml).toContain('data-testid="lang-select"');
    expect(kkHtml).toContain('value="Қазақша"');
  });
});

describe('i18n persistence and html lang', () => {
  it('persists the language under its own key, survives a reload, and never touches the journal key', () => {
    const store = createMemoryStorage();
    expect(readStoredLang(store)).toBe('en');
    saveStoredLang('ru', store);
    expect(readStoredLang(store)).toBe('ru');
    // Simulated reload: a fresh read from the same storage still yields ru.
    expect(readStoredLang(store)).toBe('ru');
    expect(store.getItem(UI_LANG_STORAGE_KEY)).toBe('ru');
    expect(store.getItem(STORAGE_KEY)).toBeNull();
    expect(UI_LANG_STORAGE_KEY).not.toBe(STORAGE_KEY);

    // Invalid stored values fall back to English.
    saveStoredLang('xx' as Lang, store);
    expect(readStoredLang(store)).toBe('en');
    expect(isLang('kk')).toBe(true);
    expect(isLang('de')).toBe(false);
  });

  it('applyHtmlLang sets <html lang> accordingly', () => {
    const doc = { documentElement: { lang: 'en' } };
    applyHtmlLang('ru', doc as unknown as Document);
    expect(doc.documentElement.lang).toBe('ru');
    applyHtmlLang('kk', doc as unknown as Document);
    expect(doc.documentElement.lang).toBe('kk');
  });
});

describe('i18n does not leak into protocol data', () => {
  it('the exported bundle is byte-identical in en, ru and kk after the same demo flow', () => {
    const final = runDemoFlow();
    const built = buildVerifiedExportBundle(final);
    if (!built.ok) throw new Error('bundle export failed');
    const exportJson = JSON.stringify(built.bundle, null, 2);
    const unescapeHtml = (s: string) =>
      s
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');

    for (const lang of ['en', 'ru', 'kk'] as const) {
      const html = renderAppWithStorage(seedStoredData(final, lang));
      const marker = '<pre class="json-preview mono">';
      const start = html.lastIndexOf(marker);
      expect(start).toBeGreaterThan(-1);
      const end = html.indexOf('</pre>', start);
      const renderedBundle = unescapeHtml(html.slice(start + marker.length, end));
      expect(renderedBundle).toBe(exportJson);
    }
  });

  it('README demo flow works in every language at helper level (voting → approved → open → claimed → closed)', () => {
    const prefixes: Record<Lang, string> = {
      en: 'Next step: ',
      ru: 'Следующий шаг: ',
      kk: 'Келесі қадам: ',
    };
    for (const lang of ['en', 'ru', 'kk'] as const) {
      const dict = DICTIONARIES[lang];
      const initial = createInitialDemoData();
      const initialVerify = verifyJournal(initial.journal, initial.decisions);
      expect(initialVerify.state?.status).toBe('voting');

      const afterBoris = signDemo(initial, DEMO_DECISION, 'boris', '2026-12-20T16:00:01.000Z');
      const votingStepper = buildFlowStepper(
        {
          journalVerify: verifyJournal(afterBoris.journal, afterBoris.decisions),
          rules: DEMO_RULES,
          milestoneId: 'm1',
          endorsements: getCurrentPeriodEndorsements(afterBoris.journal, DEMO_RULES),
          openedInThisSession: false,
          openReconcile: null,
          isDemoMode: true,
          needsFirstDecision: false,
          activeRulesMismatch: false,
          activeDecisionHash: decisionHash(DEMO_DECISION),
        },
        dict
      );
      expect(votingStepper.currentStepId).toBe('votes');
      expect(votingStepper.nextStepText.startsWith(prefixes[lang])).toBe(true);
      expect(votingStepper.nextStepText).toContain(translate(dict, 'action.signAs', { name: 'Dana' }));

      const atQuorum = signDemo(afterBoris, DEMO_DECISION, 'dana', '2026-12-20T16:00:02.000Z');
      const quorumVerify = verifyJournal(atQuorum.journal, atQuorum.decisions);
      expect(quorumVerify.state?.status).toBe('approved');
      const approvedStepper = buildFlowStepper(
        {
          journalVerify: quorumVerify,
          rules: DEMO_RULES,
          milestoneId: 'm1',
          endorsements: getCurrentPeriodEndorsements(atQuorum.journal, DEMO_RULES),
          openedInThisSession: false,
          openReconcile: null,
          isDemoMode: true,
          needsFirstDecision: false,
          activeRulesMismatch: false,
          activeDecisionHash: decisionHash(DEMO_DECISION),
        },
        dict
      );
      expect(approvedStepper.currentStepId).toBe('request');
      expect(approvedStepper.nextStepText).toContain(translate(dict, 'action.openPaymentRequest'));

      const final = runDemoFlow();
      const finalVerify = verifyJournal(final.journal, final.decisions);
      expect(finalVerify.state?.status).toBe('closed');
      const closedStepper = buildFlowStepper(
        {
          journalVerify: finalVerify,
          rules: DEMO_RULES,
          milestoneId: 'm1',
          endorsements: getCurrentPeriodEndorsements(final.journal, DEMO_RULES),
          openedInThisSession: false,
          openReconcile: null,
          isDemoMode: true,
          needsFirstDecision: false,
          activeRulesMismatch: false,
          activeDecisionHash: decisionHash(DEMO_DECISION),
        },
        dict
      );
      expect(closedStepper.nextStepText.startsWith(prefixes[lang])).toBe(true);
      expect(closedStepper.steps[4]?.state).toBe('done');

      // The UI renders the translated flow headings in each language.
      const html = renderAppWithStorage(seedStoredData(final, lang));
      expect(html).toContain(translate(dict, 'treasurer.kicker'));
      expect(html).toContain(translate(dict, 'stepper.closedLabel'));
      expect(html).toContain('data-testid="progress-stepper"');
    }
  });
});

describe('i18n helpers sanity', () => {
  it('exposes the typed dictionaries for all supported languages', () => {
    expect(Object.keys(DICTIONARIES).sort()).toEqual(['en', 'kk', 'ru']);
    const sampleKey = 'status.voting';
    expect(translate(DICTIONARIES.en, sampleKey)).toBe('Voting');
    expect(translate(DICTIONARIES.ru, sampleKey)).toBe('Голосование');
    expect(translate(DICTIONARIES.kk, sampleKey)).toBe('Дауыс беру');
  });

  it('keeps member keys used by the demo fixtures untranslated (protocol data stays raw)', () => {
    const html = renderAppWithStorage(seedStoredData(createInitialDemoData(), 'ru'));
    expect(html).toContain(DEMO_KEYS.boris!.pubkey.slice(0, 16));
    expect(html).toContain('ZGG2;g=');
  });
});
