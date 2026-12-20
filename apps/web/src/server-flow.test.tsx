import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import {
  appendEntry,
  buildRequest,
  decisionHash,
  exportBundle,
  rulesHash,
  verifyBundle,
  verifyJournal,
} from './core.ts';
import type { Bundle } from './core.ts';
import { DEMO_DECISION } from './demo-fixtures.ts';
import { STORAGE_KEY, computeJournalHead, createInitialDemoData, saveStoredData } from './storage.ts';
import type { StoredData } from './storage.ts';
import {
  applyOwnKeyApproval,
  applyOwnKeyRulesEndorsement,
} from './grant-flow.ts';
import {
  COMMITTEE_KEY_STORAGE_KEY,
  generateCommitteeKey,
  serializeCommitteeKeyFile,
} from './committee-keys.ts';
import { DICTIONARIES, saveStoredLang, translate } from './i18n/index.ts';
import type { Key } from './i18n/en.ts';
import type { I18nArgs, Lang } from './i18n/index.ts';
import { zggCssVariablesResolver, zggTheme } from './theme.ts';
import {
  COORD_TOKENS_STORAGE_KEY,
  buildCoordinatorUrl,
  buildGrantUrl,
  buildInviteUrl,
  clearCoordinatorToken,
  parseHashRoute,
  parseOpenGrantInput,
  readCoordinatorToken,
  saveCoordinatorToken,
} from './routes.ts';
import {
  GrantApiError,
  buildActivationBundle,
  createGrantApiClient,
  submitJournalWithStaleHandling,
  subscribeGrantEvents,
  validateCreateDraftForm,
} from './server-api.ts';
import { createFakeGrantServer } from './fake-grant-server.ts';
import { DraftKeySetupCard, InvitePage } from './ServerViews.tsx';
import { ServerGrantPage } from './ServerGrantPage.tsx';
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

function withMockBrowserWindow<T>(
  hash: string,
  fn: (store: Storage) => T,
  setup?: (store: Storage) => void
): T {
  const store = createMemoryStorage();
  if (setup) setup(store);
  const prevWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = {
    localStorage: store,
    location: {
      origin: 'https://guard.example',
      pathname: '/',
      search: '',
      hash,
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout,
  };
  try {
    return fn(store);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
}

function bundleToStoredData(bundle: Bundle): StoredData {
  return {
    journal: bundle.journal,
    decisions: bundle.decisions,
    head: bundle.head,
  };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

describe('Server-backed web client: end-to-end flow with fake API', () => {
  it('runs create -> invites -> keys -> activate -> two separate member clients endorse & approve -> treasurer sees quorum -> pay & close -> CLI-compatible verifyBundle', async () => {
    const server = createFakeGrantServer();

    // Separate client instances talking to the same server (coordinator, 3 members, treasurer)
    const coordApi = createGrantApiClient({ fetchImpl: server.fetch });
    const aliyaApi = createGrantApiClient({ fetchImpl: server.fetch });
    const borisApi = createGrantApiClient({ fetchImpl: server.fetch });
    const danaApi = createGrantApiClient({ fetchImpl: server.fetch });
    const treasurerApi = createGrantApiClient({ fetchImpl: server.fetch });

    // 1. Coordinator validates & creates grant draft (NO keys!)
    const formCheck = validateCreateDraftForm({
      grantId: 'zcg-srv-01',
      milestoneId: 'm1',
      threshold: 2,
      members: [
        { id: 'aliya', name: 'Aliya' },
        { id: 'boris', name: 'Boris' },
        { id: 'dana', name: 'Dana' },
      ],
      recusals: [{ milestoneId: 'm1', memberId: 'aliya' }],
      recipient: DEMO_DECISION.recipient,
      amountTaz: '0.25',
      memo: 'Server-backed milestone 1',
    });
    expect(formCheck.ok).toBe(true);
    if (!formCheck.ok) return;

    const created = await coordApi.createGrant(formCheck.payload);
    expect(created.grantId).toBe('zcg-srv-01');
    expect(created.coordinatorToken.length).toBeGreaterThan(10);
    expect(created.invites.map((i) => i.memberId)).toEqual(['aliya', 'boris', 'dana']);

    // Duplicate grantId is rejected with 409
    await expect(coordApi.createGrant(formCheck.payload)).rejects.toMatchObject({
      status: 409,
    });

    // Save coordinator token in localStorage under its dedicated key (never touches zgg:v1)
    const coordStore = createMemoryStorage();
    expect(COORD_TOKENS_STORAGE_KEY).not.toBe(STORAGE_KEY);
    expect(COORD_TOKENS_STORAGE_KEY).not.toBe(COMMITTEE_KEY_STORAGE_KEY);
    expect(saveCoordinatorToken(created.grantId, created.coordinatorToken, coordStore)).toBe(true);
    expect(readCoordinatorToken(created.grantId, coordStore)).toBe(created.coordinatorToken);
    expect(coordStore.getItem(STORAGE_KEY)).toBeNull();

    // Start live event subscription on coordinator while waiting for member keys
    const observedDraftRevs: number[] = [];
    let coordCurrentRev = 1;
    const unsubDraft = subscribeGrantEvents({
      api: coordApi,
      grantId: created.grantId,
      getRevision: () => coordCurrentRev,
      onRevisionChanged: (nextRev) => {
        coordCurrentRev = nextRev;
        observedDraftRevs.push(nextRev);
      },
    });

    // 2. Members open their invite links, create keys locally, and POST ONLY their pubkeys
    const aliyaKey = generateCommitteeKey('aliya');
    const borisKey = generateCommitteeKey('boris');
    const danaKey = generateCommitteeKey('dana');
    if (!aliyaKey.ok || !borisKey.ok || !danaKey.ok) {
      throw new Error('Failed to generate committee keys');
    }

    const aliyaInvite = created.invites.find((i) => i.memberId === 'aliya')!.inviteToken;
    const borisInvite = created.invites.find((i) => i.memberId === 'boris')!.inviteToken;
    const danaInvite = created.invites.find((i) => i.memberId === 'dana')!.inviteToken;

    // Bad invite token -> 403
    await expect(
      borisApi.submitMemberPubkey('zcg-srv-01', 'boris', 'wrong-token-123456', borisKey.key.pubkey)
    ).rejects.toMatchObject({ status: 403 });

    // Valid pubkey submissions
    await aliyaApi.submitMemberPubkey('zcg-srv-01', 'aliya', aliyaInvite, aliyaKey.key.pubkey);
    await borisApi.submitMemberPubkey('zcg-srv-01', 'boris', borisInvite, borisKey.key.pubkey);
    // Re-submitting same pubkey is idempotent (200)
    await borisApi.submitMemberPubkey('zcg-srv-01', 'boris', borisInvite, borisKey.key.pubkey);
    // Submitting a different pubkey for Boris -> 409
    const otherBoris = generateCommitteeKey('boris');
    if (!otherBoris.ok) throw new Error('keygen failed');
    await expect(
      borisApi.submitMemberPubkey('zcg-srv-01', 'boris', borisInvite, otherBoris.key.pubkey)
    ).rejects.toMatchObject({ status: 409 });

    await danaApi.submitMemberPubkey('zcg-srv-01', 'dana', danaInvite, danaKey.key.pubkey);

    // Wait a tick for event long-poll notifications
    await new Promise((r) => setTimeout(r, 20));
    unsubDraft();
    expect(observedDraftRevs.length).toBeGreaterThanOrEqual(1);

    // 3. Coordinator fetches draft, builds activation bundle via core, and POSTs activate
    const readyDraft = await coordApi.getGrant('zcg-srv-01');
    expect(readyDraft.status).toBe('draft');
    expect(readyDraft.draft.members.every((m) => m.pubkey !== null)).toBe(true);

    const activation = buildActivationBundle(
      readyDraft.grantId,
      readyDraft.draft,
      '2026-12-20T22:00:00.000Z'
    );
    expect(activation.ok).toBe(true);
    if (!activation.ok) return;

    // Bad coordinator token -> 403
    await expect(
      coordApi.activateGrant('zcg-srv-01', 'bad-coord-token-1234', activation.bundle)
    ).rejects.toMatchObject({ status: 403 });

    const activated = await coordApi.activateGrant(
      'zcg-srv-01',
      created.coordinatorToken,
      activation.bundle
    );
    expect(activated.revision).toBeGreaterThan(readyDraft.revision);

    // Pubkey update after activation is refused with 409
    await expect(
      danaApi.submitMemberPubkey('zcg-srv-01', 'dana', danaInvite, danaKey.key.pubkey)
    ).rejects.toMatchObject({ status: 409 });

    // 4. Subscribe treasurer to live events before members sign
    const treasurerInit = await treasurerApi.getGrant('zcg-srv-01');
    expect(treasurerInit.status).toBe('active');
    let treasurerRev = treasurerInit.revision;
    let treasurerWakeCount = 0;
    const unsubTreasurer = subscribeGrantEvents({
      api: treasurerApi,
      grantId: 'zcg-srv-01',
      getRevision: () => treasurerRev,
      onRevisionChanged: (nextRev) => {
        treasurerRev = nextRev;
        treasurerWakeCount += 1;
      },
    });

    // 5. Separate client instances: Boris and Dana endorse rules, then approve decision
    const borisState1 = await borisApi.getGrant('zcg-srv-01');
    const rules = activation.rules;
    const rh = activation.rulesHash;
    const borisEndorse = applyOwnKeyRulesEndorsement({
      rawInput: serializeCommitteeKeyFile(borisKey.key),
      mode: 'json',
      journalOk: true,
      allowed: ['endorse-rules'],
      currentRules: rules,
      currentRulesHash: rh,
      data: bundleToStoredData(borisState1.bundle!),
      at: '2026-12-20T22:00:01.000Z',
    });
    expect(borisEndorse.ok).toBe(true);
    if (!borisEndorse.ok) return;

    const r1 = await submitJournalWithStaleHandling({
      api: borisApi,
      grantId: 'zcg-srv-01',
      baseRevision: borisState1.revision,
      bundle: exportBundle(borisEndorse.nextData.journal, borisEndorse.nextData.decisions),
    });
    expect(r1.ok).toBe(true);

    // Dana fetches fresh state, endorses rules -> status transitions to 'voting'
    const danaState1 = await danaApi.getGrant('zcg-srv-01');
    const danaEndorse = applyOwnKeyRulesEndorsement({
      rawInput: serializeCommitteeKeyFile(danaKey.key),
      mode: 'json',
      journalOk: true,
      allowed: ['endorse-rules'],
      currentRules: rules,
      currentRulesHash: rh,
      data: bundleToStoredData(danaState1.bundle!),
      at: '2026-12-20T22:00:02.000Z',
    });
    expect(danaEndorse.ok).toBe(true);
    if (!danaEndorse.ok) return;
    expect(danaEndorse.verify.state?.status).toBe('voting');

    const r2 = await submitJournalWithStaleHandling({
      api: danaApi,
      grantId: 'zcg-srv-01',
      baseRevision: danaState1.revision,
      bundle: exportBundle(danaEndorse.nextData.journal, danaEndorse.nextData.decisions),
    });
    expect(r2.ok).toBe(true);

    // Boris approves decision from his separate client
    const borisState2 = await borisApi.getGrant('zcg-srv-01');
    const borisApprove = applyOwnKeyApproval({
      rawInput: serializeCommitteeKeyFile(borisKey.key),
      mode: 'json',
      journalOk: true,
      allowed: ['approve'],
      currentRules: rules,
      currentRulesHash: rh,
      decision: borisState2.bundle!.decisions[0],
      data: bundleToStoredData(borisState2.bundle!),
      at: '2026-12-20T22:00:03.000Z',
    });
    expect(borisApprove.ok).toBe(true);
    if (!borisApprove.ok) return;

    const r3 = await submitJournalWithStaleHandling({
      api: borisApi,
      grantId: 'zcg-srv-01',
      baseRevision: borisState2.revision,
      bundle: exportBundle(borisApprove.nextData.journal, borisApprove.nextData.decisions),
    });
    expect(r3.ok).toBe(true);

    // Dana approves decision from her separate client -> quorum reached!
    const danaState2 = await danaApi.getGrant('zcg-srv-01');
    const danaApprove = applyOwnKeyApproval({
      rawInput: serializeCommitteeKeyFile(danaKey.key),
      mode: 'json',
      journalOk: true,
      allowed: ['approve'],
      currentRules: rules,
      currentRulesHash: rh,
      decision: danaState2.bundle!.decisions[0],
      data: bundleToStoredData(danaState2.bundle!),
      at: '2026-12-20T22:00:04.000Z',
    });
    expect(danaApprove.ok).toBe(true);
    if (!danaApprove.ok) return;
    expect(danaApprove.verify.state?.status).toBe('approved');

    const r4 = await submitJournalWithStaleHandling({
      api: danaApi,
      grantId: 'zcg-srv-01',
      baseRevision: danaState2.revision,
      bundle: exportBundle(danaApprove.nextData.journal, danaApprove.nextData.decisions),
    });
    expect(r4.ok).toBe(true);

    // 6. Treasurer was woken by live events and sees quorum!
    await new Promise((r) => setTimeout(r, 20));
    unsubTreasurer();
    expect(treasurerWakeCount).toBeGreaterThanOrEqual(1);

    const treasurerQuorum = await treasurerApi.getGrant('zcg-srv-01');
    const treasurerVerify = verifyJournal(
      treasurerQuorum.bundle!.journal,
      treasurerQuorum.bundle!.decisions
    );
    expect(treasurerVerify.ok).toBe(true);
    expect(treasurerVerify.state?.status).toBe('approved');
    expect(treasurerVerify.state?.verdict.status).toBe('approved');

    // Render Treasurer UI on ServerGrantPage -> shows Quorum reached & Open payment request enabled
    const tEn = (key: Key, args?: I18nArgs) => translate(DICTIONARIES.en, key, args);
    const treasurerHtml = withMockBrowserWindow('#/g/zcg-srv-01', () =>
      renderToStaticMarkup(
        <MantineProvider theme={zggTheme} cssVariablesResolver={zggCssVariablesResolver}>
          <ServerGrantPage
            grantId="zcg-srv-01"
            api={treasurerApi}
            initialGrantState={treasurerQuorum}
            initialRole="treasurer"
            loadedKey={null}
            rememberKey={false}
            onSetLoadedKey={() => {}}
            onToggleRememberKey={() => {}}
            lang="en"
            setLang={() => {}}
            t={tEn}
            dict={DICTIONARIES.en}
            onNavigate={() => {}}
          />
        </MantineProvider>
      )
    );
    expect(treasurerHtml).toContain('Quorum reached');
    expect(treasurerHtml).toContain('Boris and Dana (2 of 2)');
    expect(treasurerHtml).toContain('Aliya');
    expect(treasurerHtml).toContain('data-testid="srv-open-payment-request-btn"');
    const openBtnTag =
      treasurerHtml.match(/<button[^>]*data-testid="srv-open-payment-request-btn"[^>]*>/)?.[0] ?? '';
    expect(openBtnTag).not.toContain('disabled=""');

    // 7. Treasurer opens payment request, records txid, closes milestone -> offline CLI verifyBundle passes (code 0)
    const approvedDecision = treasurerQuorum.bundle!.decisions[0]!;
    const dHash = decisionHash(approvedDecision);
    const jReq = appendEntry(
      treasurerQuorum.bundle!.journal,
      'request-opened',
      { decisionHash: dHash, uri: buildRequest(approvedDecision) },
      '2026-12-20T22:00:05.000Z'
    );
    const jPaid = appendEntry(
      jReq,
      'paid-claimed',
      { txid: 'ab'.repeat(32), demo: false },
      '2026-12-20T22:00:06.000Z'
    );
    const jClosed = appendEntry(jPaid, 'closed', {}, '2026-12-20T22:00:07.000Z');
    const finalBundle = exportBundle(jClosed, treasurerQuorum.bundle!.decisions);
    const rFinal = await submitJournalWithStaleHandling({
      api: treasurerApi,
      grantId: 'zcg-srv-01',
      baseRevision: treasurerQuorum.revision,
      bundle: finalBundle,
    });
    expect(rFinal.ok).toBe(true);

    const auditedState = await treasurerApi.getGrant('zcg-srv-01');
    const verifiedOffline = verifyBundle(JSON.stringify(auditedState.bundle), {
      expectRules: rh,
    });
    expect(verifiedOffline.code).toBe(0);
    expect(verifiedOffline.pinned).toBe(true);
    expect(JSON.stringify(auditedState.bundle)).not.toContain(borisKey.key.secretKey);
    expect(JSON.stringify(auditedState.bundle)).not.toContain(danaKey.key.secretKey);
  });

  it('handles stale 409 conflict by refetching latest state and allowing clean retry', async () => {
    const server = createFakeGrantServer();
    const coordApi = createGrantApiClient({ fetchImpl: server.fetch });
    const borisApi = createGrantApiClient({ fetchImpl: server.fetch });
    const danaApi = createGrantApiClient({ fetchImpl: server.fetch });

    const borisKey = generateCommitteeKey('boris');
    const danaKey = generateCommitteeKey('dana');
    if (!borisKey.ok || !danaKey.ok) throw new Error('keygen failed');

    const created = await coordApi.createGrant({
      grantId: 'zcg-stale-test',
      milestoneId: 'm1',
      threshold: 2,
      members: [
        { id: 'boris', name: 'Boris' },
        { id: 'dana', name: 'Dana' },
      ],
      recusals: [],
      decision: {
        recipient: DEMO_DECISION.recipient,
        amountZat: '1000000',
        memo: 'Stale conflict test',
      },
    });

    await borisApi.submitMemberPubkey(
      'zcg-stale-test',
      'boris',
      created.invites.find((i) => i.memberId === 'boris')!.inviteToken,
      borisKey.key.pubkey
    );
    await danaApi.submitMemberPubkey(
      'zcg-stale-test',
      'dana',
      created.invites.find((i) => i.memberId === 'dana')!.inviteToken,
      danaKey.key.pubkey
    );

    const draft = await coordApi.getGrant('zcg-stale-test');
    const act = buildActivationBundle('zcg-stale-test', draft.draft, '2026-12-20T22:05:00.000Z');
    if (!act.ok) throw new Error('activation failed');
    await coordApi.activateGrant('zcg-stale-test', created.coordinatorToken, act.bundle);

    // Both Boris and Dana fetch the SAME revision simultaneously
    const borisSnapshot = await borisApi.getGrant('zcg-stale-test');
    const danaSnapshot = await danaApi.getGrant('zcg-stale-test');
    expect(borisSnapshot.revision).toBe(danaSnapshot.revision);

    // Boris endorses first -> succeeds
    const borisEndorse = applyOwnKeyRulesEndorsement({
      rawInput: serializeCommitteeKeyFile(borisKey.key),
      mode: 'json',
      journalOk: true,
      allowed: ['endorse-rules'],
      currentRules: act.rules,
      currentRulesHash: act.rulesHash,
      data: bundleToStoredData(borisSnapshot.bundle!),
      at: '2026-12-20T22:05:01.000Z',
    });
    if (!borisEndorse.ok) throw new Error('boris endorse failed');
    const borisPost = await submitJournalWithStaleHandling({
      api: borisApi,
      grantId: 'zcg-stale-test',
      baseRevision: borisSnapshot.revision,
      bundle: exportBundle(borisEndorse.nextData.journal, borisEndorse.nextData.decisions),
    });
    expect(borisPost.ok).toBe(true);
    if (!borisPost.ok) return;

    // Dana submits based on the STALE revision -> 409 stale, automatic refetch returns latest with Boris's endorsement!
    const danaStaleEndorse = applyOwnKeyRulesEndorsement({
      rawInput: serializeCommitteeKeyFile(danaKey.key),
      mode: 'json',
      journalOk: true,
      allowed: ['endorse-rules'],
      currentRules: act.rules,
      currentRulesHash: act.rulesHash,
      data: bundleToStoredData(danaSnapshot.bundle!),
      at: '2026-12-20T22:05:02.000Z',
    });
    if (!danaStaleEndorse.ok) throw new Error('dana endorse failed');

    const danaPostStale = await submitJournalWithStaleHandling({
      api: danaApi,
      grantId: 'zcg-stale-test',
      baseRevision: danaSnapshot.revision,
      bundle: exportBundle(danaStaleEndorse.nextData.journal, danaStaleEndorse.nextData.decisions),
    });
    expect(danaPostStale.ok).toBe(false);
    if (danaPostStale.ok) return;
    expect(danaPostStale.stale).toBe(true);
    if (!danaPostStale.stale) return;
    expect(danaPostStale.latest.revision).toBe(borisPost.revision);
    expect(danaPostStale.latest.bundle!.journal).toHaveLength(2); // rules-fixed + Boris's rules-signature

    // Dana retries on top of the refetched latest bundle -> succeeds and transitions to voting!
    const danaRetryEndorse = applyOwnKeyRulesEndorsement({
      rawInput: serializeCommitteeKeyFile(danaKey.key),
      mode: 'json',
      journalOk: true,
      allowed: ['endorse-rules'],
      currentRules: act.rules,
      currentRulesHash: act.rulesHash,
      data: bundleToStoredData(danaPostStale.latest.bundle!),
      at: '2026-12-20T22:05:03.000Z',
    });
    expect(danaRetryEndorse.ok).toBe(true);
    if (!danaRetryEndorse.ok) return;
    expect(danaRetryEndorse.verify.state?.status).toBe('voting');

    const danaRetryPost = await submitJournalWithStaleHandling({
      api: danaApi,
      grantId: 'zcg-stale-test',
      baseRevision: danaPostStale.latest.revision,
      bundle: exportBundle(danaRetryEndorse.nextData.journal, danaRetryEndorse.nextData.decisions),
    });
    expect(danaRetryPost.ok).toBe(true);
    if (danaRetryPost.ok) {
      expect(danaRetryPost.revision).toBe(borisPost.revision + 1);
    }
  });
});

describe('Server-backed UI views: member isolation, role chooser, landing, draft, invite, i18n', () => {
  it('member view on ServerGrantPage shows ONLY that member’s own actions, recusal notice, and NO other member’s buttons; Coordinator role only appears when token is stored', async () => {
    const server = createFakeGrantServer();
    const api = createGrantApiClient({ fetchImpl: server.fetch });

    const aliyaKey = generateCommitteeKey('aliya');
    const borisKey = generateCommitteeKey('boris');
    const danaKey = generateCommitteeKey('dana');
    if (!aliyaKey.ok || !borisKey.ok || !danaKey.ok) throw new Error('keygen failed');

    const created = await api.createGrant({
      grantId: 'zcg-member-iso',
      milestoneId: 'm1',
      threshold: 2,
      members: [
        { id: 'aliya', name: 'Aliya' },
        { id: 'boris', name: 'Boris' },
        { id: 'dana', name: 'Dana' },
      ],
      recusals: [{ milestoneId: 'm1', memberId: 'aliya' }],
      decision: {
        recipient: DEMO_DECISION.recipient,
        amountZat: '25000000',
        memo: 'Milestone 1',
      },
    });
    for (const [id, key] of [
      ['aliya', aliyaKey.key],
      ['boris', borisKey.key],
      ['dana', danaKey.key],
    ] as const) {
      await api.submitMemberPubkey(
        'zcg-member-iso',
        id,
        created.invites.find((i) => i.memberId === id)!.inviteToken,
        key.pubkey
      );
    }

    const draft = await api.getGrant('zcg-member-iso');
    const act = buildActivationBundle('zcg-member-iso', draft.draft, '2026-12-20T22:10:00.000Z');
    if (!act.ok) throw new Error('activation failed');
    await api.activateGrant('zcg-member-iso', created.coordinatorToken, act.bundle);

    // Endorse rules x2 so grant is in 'voting'
    let current = await api.getGrant('zcg-member-iso');
    for (const key of [borisKey.key, danaKey.key]) {
      const end = applyOwnKeyRulesEndorsement({
        rawInput: serializeCommitteeKeyFile(key),
        mode: 'json',
        journalOk: true,
        allowed: ['endorse-rules'],
        currentRules: act.rules,
        currentRulesHash: act.rulesHash,
        data: bundleToStoredData(current.bundle!),
        at: '2026-12-20T22:10:01.000Z',
      });
      if (!end.ok) throw new Error('endorse failed');
      await api.postJournal(
        'zcg-member-iso',
        current.revision,
        exportBundle(end.nextData.journal, end.nextData.decisions)
      );
      current = await api.getGrant('zcg-member-iso');
    }

    const tEn = (key: Key, args?: I18nArgs) => translate(DICTIONARIES.en, key, args);

    // 1. Boris opens grant page (no coord token stored): auto-identifies as Boris
    const borisHtml = withMockBrowserWindow('#/g/zcg-member-iso', () =>
      renderToStaticMarkup(
        <MantineProvider theme={zggTheme} cssVariablesResolver={zggCssVariablesResolver}>
          <ServerGrantPage
            grantId="zcg-member-iso"
            api={api}
            initialGrantState={current}
            loadedKey={borisKey.key}
            rememberKey={false}
            onSetLoadedKey={() => {}}
            onToggleRememberKey={() => {}}
            lang="en"
            setLang={() => {}}
            t={tEn}
            dict={DICTIONARIES.en}
            onNavigate={() => {}}
          />
        </MantineProvider>
      )
    );

    expect(borisHtml).toContain('You are: Committee member — boris');
    expect(borisHtml).toContain('Approve this decision as boris');
    expect(borisHtml).toContain('You (boris) are eligible to vote on m1');
    expect(borisHtml).toContain('Export bundle.json');

    // Server-mode copy: the member view and next-step hints never ask to
    // send/export the grant file to the next person — changes sync live.
    expect(borisHtml).toContain('Download grant backup');
    expect(borisHtml).not.toContain('Export grant file to pass along');
    expect(borisHtml).toContain('saved to the shared grant and others see it live');
    expect(borisHtml).not.toContain('send the grant file to the next person');
    expect(borisHtml).toContain('data-testid="member-my-status"');
    expect(borisHtml).toContain('data-testid="member-committee-roster"');

    // NO other member's signing buttons and NO demo buttons
    expect(borisHtml).not.toContain('Approve this decision as dana');
    expect(borisHtml).not.toContain('Approve this decision as aliya');
    expect(borisHtml).not.toContain('Endorse rules as dana');
    expect(borisHtml).not.toContain('Sign as Aliya');
    expect(borisHtml).not.toContain('Sign as Boris');
    expect(borisHtml).not.toContain('Sign as Dana');
    expect(borisHtml).not.toContain('data-testid="demo-sign-');

    // Secret key NEVER rendered in HTML
    expect(borisHtml).not.toContain(borisKey.key.secretKey);
    expect(borisHtml).not.toContain(borisKey.key.secretKey.slice(0, 16));

    // Role chooser has member, treasurer, auditor — NO coordinator without coord token
    expect(borisHtml).toContain('data-testid="server-role-card-member"');
    expect(borisHtml).toContain('data-testid="server-role-card-treasurer"');
    expect(borisHtml).toContain('data-testid="server-role-card-auditor"');
    expect(borisHtml).not.toContain('data-testid="server-role-card-coordinator"');

    // 2. Recused member Aliya opens grant page -> sees recusal notice & NO other member's buttons
    const aliyaHtml = withMockBrowserWindow('#/g/zcg-member-iso', () =>
      renderToStaticMarkup(
        <MantineProvider theme={zggTheme} cssVariablesResolver={zggCssVariablesResolver}>
          <ServerGrantPage
            grantId="zcg-member-iso"
            api={api}
            initialGrantState={current}
            loadedKey={aliyaKey.key}
            rememberKey={false}
            onSetLoadedKey={() => {}}
            onToggleRememberKey={() => {}}
            lang="en"
            setLang={() => {}}
            t={tEn}
            dict={DICTIONARIES.en}
            onNavigate={() => {}}
          />
        </MantineProvider>
      )
    );
    expect(aliyaHtml).toContain('You are: Committee member — aliya');
    expect(aliyaHtml).toContain('You (aliya) are recused on m1');
    // Server-mode recusal hint does not ask to send the grant file onward.
    expect(aliyaHtml).toContain('no signature is needed from you');
    expect(aliyaHtml).not.toContain('send the grant file to eligible committee members');
    expect(aliyaHtml).not.toContain('Approve this decision as boris');
    expect(aliyaHtml).not.toContain('Approve this decision as dana');
    expect(aliyaHtml).not.toContain(aliyaKey.key.secretKey);

    // 3. Coordinator with stored token sees Coordinator role card and read-only coordinator view
    const coordHtml = withMockBrowserWindow(
      '#/g/zcg-member-iso',
      () =>
        renderToStaticMarkup(
          <MantineProvider theme={zggTheme} cssVariablesResolver={zggCssVariablesResolver}>
            <ServerGrantPage
              grantId="zcg-member-iso"
              api={api}
              initialGrantState={current}
              initialRole="coordinator"
              loadedKey={null}
              rememberKey={false}
              onSetLoadedKey={() => {}}
              onToggleRememberKey={() => {}}
              lang="en"
              setLang={() => {}}
              t={tEn}
              dict={DICTIONARIES.en}
              onNavigate={() => {}}
            />
          </MantineProvider>
        ),
      (store) => {
        saveCoordinatorToken('zcg-member-iso', created.coordinatorToken, store);
      }
    );
    expect(coordHtml).toContain('data-testid="server-role-card-coordinator"');
    expect(coordHtml).toContain('data-testid="role-view-coordinator"');
    expect(coordHtml).not.toContain('Approve this decision as');
  });

  it('renders Landing (#/), Create Grant (#/create), Invite link, Draft key setup, and Demo (#/demo) routes cleanly in en, ru, and kk', async () => {
    // 1. Hash routing & open-grant link parsing
    expect(parseHashRoute('#/', true)).toEqual({ kind: 'landing' });
    expect(parseHashRoute('', true)).toEqual({ kind: 'landing' });
    expect(parseHashRoute('', false)).toEqual({ kind: 'demo' });
    expect(parseHashRoute('#/demo', true)).toEqual({ kind: 'demo' });
    expect(parseHashRoute('#/create', true)).toEqual({ kind: 'create' });
    expect(parseHashRoute('#/g/zcg-2026-01', true)).toEqual({
      kind: 'grant',
      grantId: 'zcg-2026-01',
    });
    expect(parseHashRoute('#/g/zcg-2026-01/invite/boris/tok_12345678', true)).toEqual({
      kind: 'invite',
      grantId: 'zcg-2026-01',
      memberId: 'boris',
      inviteToken: 'tok_12345678',
    });
    expect(parseHashRoute('#/g/zcg-2026-01/coord/coord_12345678', true)).toEqual({
      kind: 'coord',
      grantId: 'zcg-2026-01',
      coordToken: 'coord_12345678',
    });

    expect(parseOpenGrantInput('zcg-2026-01')).toEqual({ kind: 'grant', grantId: 'zcg-2026-01' });
    expect(parseOpenGrantInput(buildGrantUrl('zcg-2026-01', 'https://guard.example/'))).toEqual({
      kind: 'grant',
      grantId: 'zcg-2026-01',
    });
    expect(
      parseOpenGrantInput(buildInviteUrl('zcg-2026-01', 'boris', 'tok_12345678', 'https://guard.example/'))
    ).toEqual({
      kind: 'invite',
      grantId: 'zcg-2026-01',
      memberId: 'boris',
      inviteToken: 'tok_12345678',
    });
    expect(
      parseOpenGrantInput(buildCoordinatorUrl('zcg-2026-01', 'coord_12345678', 'https://guard.example/'))
    ).toEqual({
      kind: 'coord',
      grantId: 'zcg-2026-01',
      coordToken: 'coord_12345678',
    });
    expect(parseOpenGrantInput('not valid!!!')).toBeNull();

    // 2. Landing page (#/) in en, ru, kk
    const expectedLanding: Record<Lang, [string, string, string]> = {
      en: ['Create a grant', 'Open a grant', 'Try the demo'],
      ru: ['Создать грант', 'Открыть грант', 'Попробовать демо'],
      kk: ['Грант жасау', 'Грантты ашу', 'Демоны көру'],
    };
    for (const lang of ['en', 'ru', 'kk'] as const) {
      const html = withMockBrowserWindow(
        '#/',
        () => renderToStaticMarkup(<App />),
        (store) => saveStoredLang(lang, store)
      );
      expect(html).toContain('data-testid="landing-page"');
      for (const label of expectedLanding[lang]) {
        expect(html).toContain(label);
      }
    }

    // 3. Create grant page (#/create) has NO pubkey inputs
    const createHtml = withMockBrowserWindow('#/create', () => renderToStaticMarkup(<App />));
    expect(createHtml).toContain('data-testid="server-create-grant-form"');
    expect(createHtml).toContain('data-testid="srv-member-id-0"');
    expect(createHtml).toContain('data-testid="srv-member-name-0"');
    expect(createHtml).not.toContain('Ed25519 pubkey');

    // 4. Draft key setup ("Invite your committee") shows per-member links, live status, and activates button when all keys ready
    const server = createFakeGrantServer();
    const api = createGrantApiClient({ fetchImpl: server.fetch });
    const created = await api.createGrant({
      grantId: 'zcg-draft-ui',
      milestoneId: 'm1',
      threshold: 2,
      members: [
        { id: 'boris', name: 'Boris' },
        { id: 'dana', name: 'Dana' },
      ],
      recusals: [],
      decision: {
        recipient: DEMO_DECISION.recipient,
        amountZat: '1000000',
        memo: 'Draft UI test',
      },
    });
    const borisKey = generateCommitteeKey('boris');
    const danaKey = generateCommitteeKey('dana');
    if (!borisKey.ok || !danaKey.ok) throw new Error('keygen failed');
    await api.submitMemberPubkey(
      'zcg-draft-ui',
      'boris',
      created.invites.find((i) => i.memberId === 'boris')!.inviteToken,
      borisKey.key.pubkey
    );
    const partialDraft = await api.getGrant('zcg-draft-ui');
    const tEn = (key: Key, args?: I18nArgs) => translate(DICTIONARIES.en, key, args);

    const partialHtml = withMockBrowserWindow('#/create', () =>
      renderToStaticMarkup(
        <MantineProvider theme={zggTheme} cssVariablesResolver={zggCssVariablesResolver}>
          <DraftKeySetupCard
            grantState={partialDraft}
            invites={created.invites}
            coordToken={created.coordinatorToken}
            isActivating={false}
            activateError={null}
            onActivate={() => {}}
            t={tEn}
          />
        </MantineProvider>
      )
    );
    expect(partialHtml).toContain('Invite your committee');
    expect(partialHtml).toContain('Key set');
    expect(partialHtml).toContain('Waiting');
    expect(partialHtml).toContain('data-testid="invite-link-copy-boris"');
    expect(partialHtml).toContain('data-testid="invite-link-copy-dana"');
    expect(partialHtml).toContain('data-testid="copy-coord-link-btn"');
    const disabledFixBtn =
      partialHtml.match(/<button[^>]*data-testid="fix-rules-activate-btn"[^>]*>/)?.[0] ?? '';
    expect(disabledFixBtn).toContain('disabled=""');

    // Once Dana registers too, "Fix rules & start voting" is enabled & filled
    await api.submitMemberPubkey(
      'zcg-draft-ui',
      'dana',
      created.invites.find((i) => i.memberId === 'dana')!.inviteToken,
      danaKey.key.pubkey
    );
    const fullDraft = await api.getGrant('zcg-draft-ui');
    const fullHtml = withMockBrowserWindow('#/create', () =>
      renderToStaticMarkup(
        <MantineProvider theme={zggTheme} cssVariablesResolver={zggCssVariablesResolver}>
          <DraftKeySetupCard
            grantState={fullDraft}
            invites={created.invites}
            coordToken={created.coordinatorToken}
            isActivating={false}
            activateError={null}
            onActivate={() => {}}
            t={tEn}
          />
        </MantineProvider>
      )
    );
    const enabledFixBtn =
      fullHtml.match(/<button[^>]*data-testid="fix-rules-activate-btn"[^>]*>/)?.[0] ?? '';
    expect(enabledFixBtn).not.toContain('disabled=""');
    expect(enabledFixBtn).toContain('data-variant="filled"');

    // 5. Invite link page renders "You are invited to the <grant> committee as <name>" and Create my key
    const inviteHtml = withMockBrowserWindow(
      `#/g/zcg-draft-ui/invite/dana/${created.invites.find((i) => i.memberId === 'dana')!.inviteToken}`,
      () =>
        renderToStaticMarkup(
          <MantineProvider theme={zggTheme} cssVariablesResolver={zggCssVariablesResolver}>
            <InvitePage
              grantId="zcg-draft-ui"
              memberId="dana"
              inviteToken={created.invites.find((i) => i.memberId === 'dana')!.inviteToken}
              api={api}
              initialGrantState={partialDraft}
              loadedKey={null}
              rememberKey={false}
              onSetLoadedKey={() => {}}
              onToggleRememberKey={() => {}}
              lang="en"
              setLang={() => {}}
              t={tEn}
              onNavigate={() => {}}
            />
          </MantineProvider>
        )
    );
    expect(inviteHtml).toContain('You are invited to the zcg-draft-ui committee as Dana');
    expect(inviteHtml).toContain('Create my key');

    // 6. Demo route (#/demo) keeps full offline demo mode working with existing accessible names
    const demoHtml = withMockBrowserWindow(
      '#/demo',
      () => renderToStaticMarkup(<App />),
      (store) => {
        saveStoredData(createInitialDemoData(), null, store);
      }
    );
    for (const label of [
      'Reset demo',
      'Sign as Aliya',
      'Sign as Boris',
      'Sign as Dana',
      'Open payment request',
      'Export bundle.json',
    ]) {
      expect(demoHtml).toContain(label);
    }

    // Coordinator token cleanup helper sanity
    const s = createMemoryStorage();
    saveCoordinatorToken('zcg-draft-ui', created.coordinatorToken, s);
    expect(readCoordinatorToken('zcg-draft-ui', s)).toBe(created.coordinatorToken);
    clearCoordinatorToken('zcg-draft-ui', s);
    expect(readCoordinatorToken('zcg-draft-ui', s)).toBeNull();

    // GrantApiError carries status & code
    const apiErr = new GrantApiError(409, 'stale', 'Stale revision');
    expect(apiErr.status).toBe(409);
    expect(apiErr.code).toBe('stale');
  });
});
