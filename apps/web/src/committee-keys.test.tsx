import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import {
  exportBundle,
  parseStrictJson,
  rulesHash,
  verifyApproval,
  verifyBundle,
  verifyRulesSignature,
} from './core.ts';
import type { Approval, RulesSignature } from './core.ts';
import { DEMO_DECISION, DEMO_RULES } from './demo-fixtures.ts';
import {
  MILESTONE_DRAFT_KEY,
  STORAGE_KEY,
  buildVerifiedExportBundle,
  createInitialDemoData,
  saveStoredData,
} from './storage.ts';
import {
  applyAddFirstDecision,
  applyOwnKeyApproval,
  applyOwnKeyRulesEndorsement,
  buildNewGrantRules,
  createNewGrantData,
} from './grant-flow.ts';
import {
  COMMITTEE_KEY_STORAGE_KEY,
  clearRememberedCommitteeKey,
  committeeKeyFilename,
  containsSecretKeyPayload,
  formatKeyShortId,
  generateCommitteeKey,
  parseCommitteeKeyFileText,
  parseCoordinatorPubkeyInput,
  readRememberedCommitteeKey,
  saveRememberedCommitteeKey,
  serializeCommitteeKeyFile,
} from './committee-keys.ts';
import { CommitteeKeyPanel } from './CommitteeKeyPanel.tsx';
import { App } from './App.tsx';
import { zggCssVariablesResolver, zggTheme } from './theme.ts';
import { DICTIONARIES, saveStoredLang, translate } from './i18n/index.ts';
import type { Key } from './i18n/en.ts';
import type { I18nArgs, Lang } from './i18n/index.ts';
import {
  UI_ENTRY_ROLE_KEY,
  entryRoleToTab,
  readStoredEntryRole,
  saveStoredEntryRole,
} from './ui-prefs.ts';
import { buildRoleChecklist } from './RoleEntry.tsx';

const CLI_PATH = fileURLToPath(new URL('../../../cli/zgg.ts', import.meta.url));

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

describe('In-browser committee keys', () => {
  it('generates a key file that round-trips through the CLI-compatible parser, signs verifiable CLI & web approvals, and reaches quorum', () => {
    const borisGen = generateCommitteeKey('boris');
    const danaGen = generateCommitteeKey('dana');
    expect(borisGen.ok).toBe(true);
    expect(danaGen.ok).toBe(true);
    if (!borisGen.ok || !danaGen.ok) return;

    expect(borisGen.filename).toBe('boris.zgg-key.json');
    expect(committeeKeyFilename('boris')).toBe('boris.zgg-key.json');
    expect(borisGen.key.pubkey).toMatch(/^[0-9a-f]{64}$/);
    expect(borisGen.key.secretKey).toMatch(/^[0-9a-f]{64}$/);
    expect(borisGen.key.pubkey).not.toBe(borisGen.key.secretKey);
    expect(borisGen.key.pubkey).not.toBe(danaGen.key.pubkey);

    // Round-trip through the CLI-compatible JSON serializer & parser
    const borisFileText = serializeCommitteeKeyFile(borisGen.key);
    const danaFileText = serializeCommitteeKeyFile(danaGen.key);
    const borisParsed = parseCommitteeKeyFileText(borisFileText);
    const danaParsed = parseCommitteeKeyFileText(danaFileText);
    expect(borisParsed).toEqual({ ok: true, key: borisGen.key });
    expect(danaParsed).toEqual({ ok: true, key: danaGen.key });

    // Create a real grant using Boris and Dana's generated public keys
    const grant = createNewGrantData(
      {
        grantId: 'browser-keys-test',
        milestoneId: 'm1',
        members: [
          { id: 'boris', name: 'Boris', pubkey: borisGen.key.pubkey },
          { id: 'dana', name: 'Dana', pubkey: danaGen.key.pubkey },
        ],
        threshold: 2,
        recusals: [],
      },
      '2026-12-20T21:10:00.000Z'
    );
    expect(grant.ok).toBe(true);
    if (!grant.ok) return;

    const added = applyAddFirstDecision({
      journalOk: true,
      rules: grant.rules,
      currentRulesHash: grant.rulesHash,
      milestoneId: 'm1',
      recipient: DEMO_DECISION.recipient,
      amountTaz: '0.05',
      memo: 'Browser keygen round-trip',
      data: grant.data,
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    // CLI round-trip: `node cli/zgg.ts sign` and `sign-rules` accept the downloaded .zgg-key.json directly!
    const tmpDir = mkdtempSync(join(tmpdir(), 'zgg-web-key-'));
    try {
      const keyPath = join(tmpDir, borisGen.filename);
      const rulesPath = join(tmpDir, 'rules.json');
      const decisionPath = join(tmpDir, 'decision.json');
      writeFileSync(keyPath, borisFileText, 'utf8');
      writeFileSync(rulesPath, JSON.stringify(grant.rules, null, 2), 'utf8');
      writeFileSync(decisionPath, JSON.stringify(added.decision, null, 2), 'utf8');

      const cliRulesSigRaw = execFileSync(
        process.execPath,
        [CLI_PATH, 'sign-rules', rulesPath, '--key', keyPath],
        { encoding: 'utf8' }
      );
      const cliRulesSig = parseStrictJson(cliRulesSigRaw) as RulesSignature;
      expect(verifyRulesSignature(cliRulesSig, grant.rules)).toBe(true);

      const cliApprovalRaw = execFileSync(
        process.execPath,
        [CLI_PATH, 'sign', decisionPath, '--key', keyPath],
        { encoding: 'utf8' }
      );
      const cliApproval = parseStrictJson(cliApprovalRaw) as Approval;
      expect(verifyApproval(cliApproval, grant.rules)).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }

    // Full in-browser signing flow: endorse x2 + approve x2 -> quorum reached & verifyBundle passes
    const e1 = applyOwnKeyRulesEndorsement({
      rawInput: borisFileText,
      mode: 'json',
      journalOk: true,
      allowed: added.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: added.nextData,
      at: '2026-12-20T21:10:01.000Z',
    });
    expect(e1.ok).toBe(true);
    if (!e1.ok) return;

    const e2 = applyOwnKeyRulesEndorsement({
      rawInput: danaFileText,
      mode: 'json',
      journalOk: true,
      allowed: e1.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      data: e1.nextData,
      at: '2026-12-20T21:10:02.000Z',
    });
    expect(e2.ok).toBe(true);
    if (!e2.ok) return;
    expect(e2.verify.state?.status).toBe('voting');

    const a1 = applyOwnKeyApproval({
      rawInput: borisFileText,
      mode: 'json',
      journalOk: true,
      allowed: e2.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      decision: added.decision,
      data: e2.nextData,
      at: '2026-12-20T21:10:03.000Z',
    });
    expect(a1.ok).toBe(true);
    if (!a1.ok) return;
    expect(verifyApproval(a1.approval, grant.rules)).toBe(true);

    const a2 = applyOwnKeyApproval({
      rawInput: danaFileText,
      mode: 'json',
      journalOk: true,
      allowed: a1.verify.state?.allowed,
      currentRules: grant.rules,
      currentRulesHash: grant.rulesHash,
      decision: added.decision,
      data: a1.nextData,
      at: '2026-12-20T21:10:04.000Z',
    });
    expect(a2.ok).toBe(true);
    if (!a2.ok) return;
    expect(a2.verify.state?.status).toBe('approved');

    const bundle = exportBundle(a2.nextData.journal, a2.nextData.decisions);
    const verified = verifyBundle(JSON.stringify(bundle), { expectRules: grant.rulesHash });
    expect(verified.code).toBe(0);
    expect(JSON.stringify(bundle)).not.toContain(borisGen.key.secretKey);
    expect(JSON.stringify(bundle)).not.toContain(danaGen.key.secretKey);
  });

  it('never renders the secret key in HTML after creation or load, and places My committee key prominently in the Committee tab', () => {
    const borisGen = generateCommitteeKey('boris');
    expect(borisGen.ok).toBe(true);
    if (!borisGen.ok) return;

    const realRules = {
      version: 1 as const,
      grantId: 'render-test',
      members: [{ id: 'boris', name: 'Boris', pubkey: borisGen.key.pubkey }],
      threshold: 1,
      recusals: [],
    };
    const t = (key: Key, args?: I18nArgs) => translate(DICTIONARIES.en, key, args);

    // 1. Direct CommitteeKeyPanel render right after creation (justCreated = true)
    const createdHtml = renderToStaticMarkup(
      <MantineProvider theme={zggTheme} cssVariablesResolver={zggCssVariablesResolver}>
        <CommitteeKeyPanel
          loadedKey={borisGen.key}
          justCreated={true}
          rememberOnDevice={false}
          currentRules={realRules}
          isRulesPending={false}
          canEndorseRules={false}
          canApprove={true}
          alreadyEndorsed={true}
          alreadyApproved={false}
          signDisabledReason={null}
          endorseDisabledReason={null}
          isDemoMode={false}
          panelError={null}
          panelSuccess={null}
          onCreateKey={() => {}}
          onLoadKeyFile={() => {}}
          onLoadPastedKey={() => true}
          onDownloadKey={() => {}}
          onToggleRemember={() => {}}
          onForgetKey={() => {}}
          onOneClickSign={() => {}}
          t={t}
          dict={DICTIONARIES.en}
        />
      </MantineProvider>
    );

    expect(createdHtml).toContain(
      `Signed in as boris (key ${formatKeyShortId(borisGen.key.pubkey)})`
    );
    expect(createdHtml).toContain('Download key file (boris.zgg-key.json)');
    expect(createdHtml).toContain('Keep this file private; anyone with it can sign as you');
    expect(createdHtml).toContain('Send only this public key to the coordinator');
    expect(createdHtml).toContain('Approve this decision as boris');
    expect(createdHtml).toContain(borisGen.key.pubkey);
    expect(createdHtml).not.toContain(borisGen.key.secretKey);
    expect(createdHtml).not.toContain(borisGen.key.secretKey.slice(0, 16));
    expect(createdHtml).not.toContain(borisGen.key.secretKey.slice(-16));

    // 2. rules-pending state offers one-click "Endorse rules as boris"
    const rulesPendingHtml = renderToStaticMarkup(
      <MantineProvider theme={zggTheme} cssVariablesResolver={zggCssVariablesResolver}>
        <CommitteeKeyPanel
          loadedKey={borisGen.key}
          justCreated={false}
          rememberOnDevice={true}
          currentRules={realRules}
          isRulesPending={true}
          canEndorseRules={true}
          canApprove={false}
          alreadyEndorsed={false}
          alreadyApproved={false}
          signDisabledReason={null}
          endorseDisabledReason={null}
          isDemoMode={false}
          panelError={null}
          panelSuccess={null}
          onCreateKey={() => {}}
          onLoadKeyFile={() => {}}
          onLoadPastedKey={() => true}
          onDownloadKey={() => {}}
          onToggleRemember={() => {}}
          onForgetKey={() => {}}
          onOneClickSign={() => {}}
          t={t}
          dict={DICTIONARIES.en}
        />
      </MantineProvider>
    );
    expect(rulesPendingHtml).toContain('Endorse rules as boris');
    expect(rulesPendingHtml).not.toContain(borisGen.key.secretKey);

    // 3. Full App render with remembered key: prominent inside Committee panel (before Advanced), secret absent
    const store = createMemoryStorage();
    const initial = createInitialDemoData();
    const saved = saveStoredData(initial, null, store);
    expect(saved.ok).toBe(true);
    saveRememberedCommitteeKey(borisGen.key, store);

    const appHtml = renderAppWithStorage(store);
    const committeeStart = appHtml.indexOf('data-testid="role-panel-committee"');
    const panelStart = appHtml.indexOf('data-testid="my-committee-key-panel"');
    const advancedStart = appHtml.indexOf('data-testid="advanced-area"');
    expect(committeeStart).toBeGreaterThan(-1);
    expect(panelStart).toBeGreaterThan(committeeStart);
    expect(panelStart).toBeLessThan(advancedStart);
    expect(appHtml).not.toContain(borisGen.key.secretKey);
    expect(appHtml).not.toContain(borisGen.key.secretKey.slice(0, 16));
  });

  it('persists remember/forget under a dedicated storage key and never touches journal keys or exports', () => {
    expect(COMMITTEE_KEY_STORAGE_KEY).not.toBe(STORAGE_KEY);
    expect(COMMITTEE_KEY_STORAGE_KEY).not.toBe(MILESTONE_DRAFT_KEY);

    const store = createMemoryStorage();
    const initial = createInitialDemoData();
    const saved = saveStoredData(initial, null, store);
    expect(saved.ok).toBe(true);
    const originalJournalRaw = store.getItem(STORAGE_KEY);
    expect(originalJournalRaw).not.toBeNull();

    // Default: nothing remembered
    expect(readRememberedCommitteeKey(store)).toBeNull();
    expect(store.getItem(COMMITTEE_KEY_STORAGE_KEY)).toBeNull();

    const gen = generateCommitteeKey('boris');
    expect(gen.ok).toBe(true);
    if (!gen.ok) return;

    // Generating a key does NOT touch storage on its own (default is in-memory only)
    expect(store.getItem(COMMITTEE_KEY_STORAGE_KEY)).toBeNull();
    expect(store.getItem(STORAGE_KEY)).toBe(originalJournalRaw);

    // Explicit Remember on this device -> writes ONLY to COMMITTEE_KEY_STORAGE_KEY
    expect(saveRememberedCommitteeKey(gen.key, store)).toBe(true);
    expect(store.getItem(COMMITTEE_KEY_STORAGE_KEY)).not.toBeNull();
    expect(readRememberedCommitteeKey(store)).toEqual(gen.key);
    expect(store.getItem(STORAGE_KEY)).toBe(originalJournalRaw);
    expect(originalJournalRaw).not.toContain(gen.key.secretKey);

    // Exported bundle never includes the remembered key
    const exported = buildVerifiedExportBundle(initial);
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      expect(JSON.stringify(exported.bundle)).not.toContain(gen.key.secretKey);
    }

    // Forget key -> clears COMMITTEE_KEY_STORAGE_KEY while leaving journal intact
    clearRememberedCommitteeKey(store);
    expect(store.getItem(COMMITTEE_KEY_STORAGE_KEY)).toBeNull();
    expect(readRememberedCommitteeKey(store)).toBeNull();
    expect(store.getItem(STORAGE_KEY)).toBe(originalJournalRaw);
  });

  it('refuses coordinator pubkey paste/drop containing secretKey and accepts public key lines cleanly', () => {
    const borisGen = generateCommitteeKey('boris');
    expect(borisGen.ok).toBe(true);
    if (!borisGen.ok) return;

    const fullKeyFileJson = serializeCommitteeKeyFile(borisGen.key);
    expect(containsSecretKeyPayload(fullKeyFileJson)).toBe(true);

    // 1. Full keygen JSON with secretKey is REFUSED (never echoes secret)
    const refusedJson = parseCoordinatorPubkeyInput(fullKeyFileJson);
    expect(refusedJson.ok).toBe(false);
    if (!refusedJson.ok) {
      expect(refusedJson.code).toBe('secret-key-refused');
      if (refusedJson.code === 'secret-key-refused') {
        expect(refusedJson.reason).toMatch(/secretKey/i);
        expect(refusedJson.reason).not.toContain(borisGen.key.secretKey);
      }
    }

    // 2. Truncated or snake_case secret_key JSON is also REFUSED
    const refusedTruncated = parseCoordinatorPubkeyInput(
      `{"memberId":"boris","secretKey":"${borisGen.key.secretKey.slice(0, 20)}`
    );
    expect(refusedTruncated.ok).toBe(false);
    if (!refusedTruncated.ok) expect(refusedTruncated.code).toBe('secret-key-refused');

    const refusedSnake = parseCoordinatorPubkeyInput(
      JSON.stringify({ memberId: 'boris', secret_key: borisGen.key.secretKey })
    );
    expect(refusedSnake.ok).toBe(false);
    if (!refusedSnake.ok) expect(refusedSnake.code).toBe('secret-key-refused');

    // 3. Plain pubkey, whole public key line, and public-only JSON (no secretKey) are accepted
    expect(parseCoordinatorPubkeyInput(`  ${borisGen.key.pubkey}  `)).toEqual({
      ok: true,
      pubkey: borisGen.key.pubkey,
    });
    expect(parseCoordinatorPubkeyInput(`boris ${borisGen.key.pubkey}`)).toEqual({
      ok: true,
      pubkey: borisGen.key.pubkey,
      memberIdHint: 'boris',
    });
    expect(parseCoordinatorPubkeyInput(`boris: ${borisGen.key.pubkey}`)).toEqual({
      ok: true,
      pubkey: borisGen.key.pubkey,
      memberIdHint: 'boris',
    });
    expect(
      parseCoordinatorPubkeyInput(
        JSON.stringify({ memberId: 'boris', pubkey: borisGen.key.pubkey })
      )
    ).toEqual({
      ok: true,
      pubkey: borisGen.key.pubkey,
      memberIdHint: 'boris',
    });

    // 4. buildNewGrantRules also refuses a member pubkey containing secretKey JSON
    const badRules = buildNewGrantRules({
      grantId: 'sec-refuse-grant',
      milestoneId: 'm1',
      members: [{ id: 'boris', name: 'Boris', pubkey: fullKeyFileJson }],
      threshold: 1,
      recusals: [],
    });
    expect(badRules.ok).toBe(false);
    if (!badRules.ok) {
      expect(badRules.errors.some((e) => /secretKey/i.test(e))).toBe(true);
      expect(badRules.errors.join(' ')).not.toContain(borisGen.key.secretKey);
    }
  });

  it('refuses wrong-member keys (pubkey mismatch & unknown member) in both signing checks and UI', () => {
    // borisGen has a fresh random pubkey that does NOT match DEMO_RULES.members boris.pubkey
    const wrongBoris = generateCommitteeKey('boris');
    const outsider = generateCommitteeKey('outsider');
    expect(wrongBoris.ok).toBe(true);
    expect(outsider.ok).toBe(true);
    if (!wrongBoris.ok || !outsider.ok) return;

    const initial = createInitialDemoData();
    const rh = rulesHash(DEMO_RULES);

    // 1. Pubkey mismatch for registered member id "boris" is refused
    const mismatchRes = applyOwnKeyApproval({
      rawInput: serializeCommitteeKeyFile(wrongBoris.key),
      mode: 'json',
      journalOk: true,
      allowed: ['approve'],
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      decision: DEMO_DECISION,
      data: initial,
      at: '2026-12-20T21:15:00.000Z',
    });
    expect(mismatchRes.ok).toBe(false);
    if (!mismatchRes.ok) {
      expect(mismatchRes.code).toBe('pubkey-mismatch');
      expect(mismatchRes.reason).not.toContain(wrongBoris.key.secretKey);
    }

    // 2. Unknown member id "outsider" is refused
    const unknownRes = applyOwnKeyApproval({
      rawInput: serializeCommitteeKeyFile(outsider.key),
      mode: 'json',
      journalOk: true,
      allowed: ['approve'],
      currentRules: DEMO_RULES,
      currentRulesHash: rh,
      decision: DEMO_DECISION,
      data: initial,
      at: '2026-12-20T21:15:01.000Z',
    });
    expect(unknownRes.ok).toBe(false);
    if (!unknownRes.ok) {
      expect(unknownRes.code).toBe('unknown-member');
      expect(unknownRes.reason).not.toContain(outsider.key.secretKey);
    }

    // 3. UI shows mismatch alert and disables the one-click action button
    const t = (key: Key, args?: I18nArgs) => translate(DICTIONARIES.en, key, args);
    const mismatchHtml = renderToStaticMarkup(
      <MantineProvider theme={zggTheme} cssVariablesResolver={zggCssVariablesResolver}>
        <CommitteeKeyPanel
          loadedKey={wrongBoris.key}
          justCreated={false}
          rememberOnDevice={false}
          currentRules={DEMO_RULES}
          isRulesPending={false}
          canEndorseRules={false}
          canApprove={true}
          alreadyEndorsed={true}
          alreadyApproved={false}
          signDisabledReason={null}
          endorseDisabledReason={null}
          isDemoMode={true}
          panelError={null}
          panelSuccess={null}
          onCreateKey={() => {}}
          onLoadKeyFile={() => {}}
          onLoadPastedKey={() => true}
          onDownloadKey={() => {}}
          onToggleRemember={() => {}}
          onForgetKey={() => {}}
          onOneClickSign={() => {}}
          t={t}
          dict={DICTIONARIES.en}
        />
      </MantineProvider>
    );
    expect(mismatchHtml).toContain('data-testid="my-key-mismatch-alert"');
    const actionBtnTag =
      mismatchHtml.match(/<button[^>]*data-testid="my-key-action-btn"[^>]*>/)?.[0] ?? '';
    expect(actionBtnTag).toContain('disabled=""');
    expect(mismatchHtml).not.toContain(wrongBoris.key.secretKey);
  });

  it('M1: in demo mode a non-matching key shows ONE calm explanation instead of duplicate mismatch warnings', () => {
    // A freshly created key never matches the demo grant's public DEMO keys.
    const freshBoris = generateCommitteeKey('boris');
    expect(freshBoris.ok).toBe(true);
    if (!freshBoris.ok) return;

    const t = (key: Key, args?: I18nArgs) => translate(DICTIONARIES.en, key, args);
    const html = renderToStaticMarkup(
      <MantineProvider theme={zggTheme} cssVariablesResolver={zggCssVariablesResolver}>
        <CommitteeKeyPanel
          loadedKey={freshBoris.key}
          justCreated={true}
          rememberOnDevice={false}
          currentRules={DEMO_RULES}
          isRulesPending={false}
          canEndorseRules={false}
          canApprove={true}
          alreadyEndorsed={false}
          alreadyApproved={false}
          signDisabledReason={null}
          endorseDisabledReason={null}
          isDemoMode={true}
          panelError={null}
          panelSuccess={null}
          onCreateKey={() => {}}
          onLoadKeyFile={() => {}}
          onLoadPastedKey={() => true}
          onDownloadKey={() => {}}
          onToggleRemember={() => {}}
          onForgetKey={() => {}}
          onOneClickSign={() => {}}
          t={t}
          dict={DICTIONARIES.en}
        />
      </MantineProvider>
    );

    const calm =
      'This key is not in the current grant (the demo uses public DEMO keys). Send your public key to the coordinator, or open your grant link.';
    expect(html).toContain('data-testid="my-key-mismatch-alert"');
    expect(html.split(calm).length - 1).toBe(1);
    // No inspection error, no "not registered" warning, no repeated reason line.
    expect(html).not.toContain('verify you pasted the right key');
    expect(html).not.toContain('not registered in the active grant rules');
    expect(html).not.toContain('data-testid="my-key-action-reason"');
    // The one-click action stays disabled for a key that cannot sign this grant.
    const actionBtnTag =
      html.match(/<button[^>]*data-testid="my-key-action-btn"[^>]*>/)?.[0] ?? '';
    expect(actionBtnTag).toContain('disabled=""');
    expect(html).not.toContain(freshBoris.key.secretKey);
  });

  it('renders My committee key panel in en, ru, and kk', () => {
    const initial = createInitialDemoData();
    const expectedByLang: Record<Lang, string[]> = {
      en: ['My committee key', 'Create my key', 'Load my key file'],
      ru: ['Мой ключ комитета', 'Создать мой ключ', 'Загрузить файл ключа'],
      kk: ['Менің комиссия кілтім', 'Менің кілтімді жасау', 'Кілт файлын жүктеу'],
    };

    for (const lang of ['en', 'ru', 'kk'] as const) {
      const store = createMemoryStorage();
      saveStoredData(initial, null, store);
      saveStoredLang(lang, store);
      const html = renderAppWithStorage(store);
      for (const phrase of expectedByLang[lang]) {
        expect(html).toContain(phrase);
      }
    }
  });
});

describe('Top-level role entry chooser and per-role checklists', () => {
  it('stores chosen entry role in a UI-only key separate from journal and committee key storage', () => {
    expect(UI_ENTRY_ROLE_KEY).not.toBe(STORAGE_KEY);
    expect(UI_ENTRY_ROLE_KEY).not.toBe(COMMITTEE_KEY_STORAGE_KEY);
    expect(UI_ENTRY_ROLE_KEY).not.toBe(MILESTONE_DRAFT_KEY);

    const store = createMemoryStorage();
    expect(readStoredEntryRole(store)).toBeNull();

    saveStoredEntryRole('member', store);
    expect(readStoredEntryRole(store)).toBe('member');
    expect(store.getItem(STORAGE_KEY)).toBeNull();
    expect(store.getItem(COMMITTEE_KEY_STORAGE_KEY)).toBeNull();

    expect(entryRoleToTab('demo')).toBe('committee');
    expect(entryRoleToTab('coordinator')).toBe('committee');
    expect(entryRoleToTab('member')).toBe('committee');
    expect(entryRoleToTab('treasurer')).toBe('treasurer');
    expect(entryRoleToTab('auditor')).toBe('auditor');

    saveStoredEntryRole(null, store);
    expect(readStoredEntryRole(store)).toBeNull();
  });

  it('renders the 5-card "What do you want to do?" chooser right under the header (above the stepper) and a Switch role button in the header', () => {
    const store = createMemoryStorage();
    saveStoredData(createInitialDemoData(), null, store);
    const html = renderAppWithStorage(store);

    const switchBtnIdx = html.indexOf('data-testid="switch-role-btn"');
    const chooserIdx = html.indexOf('data-testid="role-entry-chooser"');
    const stepperIdx = html.indexOf('data-testid="progress-stepper"');
    expect(switchBtnIdx).toBeGreaterThan(-1);
    expect(chooserIdx).toBeGreaterThan(switchBtnIdx);
    expect(chooserIdx).toBeLessThan(stepperIdx);

    expect(html).toContain('What do you want to do?');
    expect(html).toContain('Switch role');
    for (const id of [
      'entry-card-demo',
      'entry-card-coordinator',
      'entry-card-member',
      'entry-card-treasurer',
      'entry-card-auditor',
    ]) {
      expect(html).toContain(`data-testid="${id}"`);
    }
  });

  it('renders the "What you do here" checklist with done/next/locked states and primary role actions when a role is chosen', () => {
    const t = (key: Key, args?: I18nArgs) => translate(DICTIONARIES.en, key, args);

    // Pure checklist state transitions for committee member
    const memberInitial = buildRoleChecklist(
      'member',
      {
        status: 'voting',
        isDemoMode: true,
        needsFirstDecision: false,
        isRulesPending: false,
        endorsedCount: 3,
        hasLoadedKey: false,
        loadedMemberId: null,
        loadedKeyMatchesGrant: false,
        memberAlreadyEndorsed: false,
        memberAlreadyApproved: false,
        memberIsRecused: false,
        memoMatches: false,
      },
      t
    );
    expect(memberInitial.map((s) => s.state)).toEqual(['next', 'locked', 'locked', 'locked']);

    const memberReadyToEndorse = buildRoleChecklist(
      'member',
      {
        status: 'rules-pending',
        isDemoMode: false,
        needsFirstDecision: false,
        isRulesPending: true,
        endorsedCount: 0,
        hasLoadedKey: true,
        loadedMemberId: 'boris',
        loadedKeyMatchesGrant: true,
        memberAlreadyEndorsed: false,
        memberAlreadyApproved: false,
        memberIsRecused: false,
        memoMatches: false,
      },
      t
    );
    expect(memberReadyToEndorse.map((s) => s.state)).toEqual(['done', 'done', 'next', 'locked']);

    // SSR with remembered "member" role renders checklist + Open the grant file button
    const storeMember = createMemoryStorage();
    saveStoredData(createInitialDemoData(), null, storeMember);
    saveStoredEntryRole('member', storeMember);
    const memberHtml = renderAppWithStorage(storeMember);
    expect(memberHtml).toContain('data-testid="role-checklist-card"');
    expect(memberHtml).toContain('What you do here');
    expect(memberHtml).toContain('Open the grant file you received');
    expect(memberHtml).not.toContain('data-testid="role-entry-chooser"');

    // SSR with remembered "coordinator" role renders Start a new grant right at top level
    const storeCoord = createMemoryStorage();
    saveStoredData(createInitialDemoData(), null, storeCoord);
    saveStoredEntryRole('coordinator', storeCoord);
    const coordHtml = renderAppWithStorage(storeCoord);
    expect(coordHtml).toContain('data-testid="role-start-new-grant-btn"');

    // SSR with remembered "treasurer" role opens Treasurer tab first
    const storeTreas = createMemoryStorage();
    saveStoredData(createInitialDemoData(), null, storeTreas);
    saveStoredEntryRole('treasurer', storeTreas);
    const treasHtml = renderAppWithStorage(storeTreas);
    expect(treasHtml).toContain('data-testid="role-import-bundle-btn"');
    const treasTabTag =
      treasHtml.match(/<button[^>]*data-testid="role-tab-treasurer"[^>]*>/)?.[0] ?? '';
    expect(treasTabTag).toContain('aria-selected="true"');
  });

  it('translates the role entry chooser in en, ru, and kk', () => {
    const expected: Record<Lang, string> = {
      en: 'What do you want to do?',
      ru: 'Что вы хотите сделать?',
      kk: 'Не істегіңіз келеді?',
    };
    for (const lang of ['en', 'ru', 'kk'] as const) {
      const store = createMemoryStorage();
      saveStoredData(createInitialDemoData(), null, store);
      saveStoredLang(lang, store);
      const html = renderAppWithStorage(store);
      expect(html).toContain(expected[lang]);
    }
  });
});
