import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { reconcileMock } = vi.hoisted(() => ({ reconcileMock: vi.fn() }));

vi.mock('../src/payment.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/payment.ts')>();
  return { ...actual, reconcile: reconcileMock };
});

import {
  appendEntry,
  buildRequest,
  decisionHash,
  exportBundle,
  hexToBytes,
  rulesHash,
  signDecision,
  signRules,
  verifyBundle,
  verifyJournal,
} from '../src/index.ts';
import type { Approval, Decision, JournalEntry, Rules } from '../src/index.ts';

const fx = (name: string) => JSON.parse(readFileSync(new URL(`../../../fixtures/demo/${name}`, import.meta.url), 'utf8'));
const rules: Rules = fx('rules.json');
const decision: Decision = fx('decision.json');
const keys = {
  boris: fx('boris.DEMO.key.json'),
  dana: fx('dana.DEMO.key.json'),
} as Record<'boris' | 'dana', { secretKey: string }>;
const AT = '2026-12-20T00:00:00Z';
const approve = (memberId: 'boris' | 'dana'): Approval =>
  signDecision(decisionHash(decision), memberId, hexToBytes(keys[memberId].secretKey));

function requestedJournal(): JournalEntry[] {
  let journal = appendEntry([], 'rules-fixed', { rules }, AT);
  journal = appendEntry(journal, 'rules-signature', signRules(rulesHash(rules), 'boris', hexToBytes(keys.boris.secretKey)), AT);
  journal = appendEntry(journal, 'rules-signature', signRules(rulesHash(rules), 'dana', hexToBytes(keys.dana.secretKey)), AT);
  journal = appendEntry(journal, 'approval', approve('boris'), AT);
  journal = appendEntry(journal, 'approval', approve('dana'), AT);
  journal = appendEntry(
    journal,
    'request-opened',
    { decisionHash: decisionHash(decision), uri: buildRequest(decision) },
    AT
  );
  return journal;
}

describe('verifyJournal — request-opened reconciliation (R3-6)', () => {
  it('requires reconcile(uri, decision).ok and maps a failure to semantic failure (code 1)', () => {
    const journal = requestedJournal();
    const uri = buildRequest(decision);

    reconcileMock.mockReturnValue({ ok: true, problems: [] });
    reconcileMock.mockClear();
    const okRes = verifyJournal(journal, [decision]);
    expect(okRes.ok).toBe(true);
    expect(okRes.errors).toEqual([]);
    expect(okRes.state?.status).toBe('request-open');
    expect(reconcileMock).toHaveBeenCalledWith(uri, decision);

    reconcileMock.mockClear();
    reconcileMock.mockReturnValue({ ok: false, problems: ['memo'] });
    const badRes = verifyJournal(journal, [decision]);
    expect(badRes.ok).toBe(true);
    expect(badRes.state?.status).toBe('blocked');
    expect(badRes.state?.allowed).toEqual([]);
    expect(badRes.errors.join('\n')).toContain('uri fails reconciliation');
    expect(badRes.errors.join('\n')).toContain('memo');
    expect(reconcileMock).toHaveBeenCalledWith(uri, decision);

    const bundleRes = verifyBundle(JSON.stringify(exportBundle(journal, [decision])));
    expect(bundleRes.code).toBe(1);
    expect(bundleRes.kind).toBe('failed');
    expect(bundleRes.reasons.join('\n')).toContain('uri fails reconciliation');
  });
});
