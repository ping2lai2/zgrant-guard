import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  appendEntry,
  buildRequest,
  decisionHash,
  entryHash,
  hexToBytes,
  rulesHash,
  signDecision,
  signRules,
  verifyBundle,
  verifyJournal,
  ZERO_HASH,
} from '../src/index.ts';
import type { Approval, Decision, JournalEntry, JournalPayloads, JournalEntryType, Rules, RulesSignature } from '../src/index.ts';

const fx = (name: string) => JSON.parse(readFileSync(new URL(`../../../fixtures/demo/${name}`, import.meta.url), 'utf8'));
const rules: Rules = fx('rules.json');
const decision: Decision = fx('decision.json');
const tampered: Decision = fx('decision.tampered.json');
type KeyId = 'aliya' | 'boris' | 'dana';
type KeyFile = { memberId: string; secretKey: string; pubkey: string };
const keys: Record<KeyId, KeyFile> = {
  aliya: fx('aliya.DEMO.key.json'),
  boris: fx('boris.DEMO.key.json'),
  dana: fx('dana.DEMO.key.json'),
};
const sk = (id: KeyId): Uint8Array => hexToBytes(keys[id].secretKey);
const approve = (memberId: KeyId, target: Decision = decision): Approval =>
  signDecision(decisionHash(target), memberId, sk(memberId));
const endorse = (memberId: KeyId, target: Rules = rules): RulesSignature =>
  signRules(rulesHash(target), memberId, sk(memberId));

const AT = '2026-12-20T00:00:00Z';
const decisionUri = (target: Decision = decision): string => buildRequest(target);

function startJournal(): JournalEntry[] {
  return appendEntry([], 'rules-fixed', { rules }, AT);
}

/** Endorses the current rules with the given members (contract v2 K1). */
function endorsedJournal(target: Decision = decision, endorsers: KeyId[] = ['boris', 'dana']): JournalEntry[] {
  let journal = startJournal();
  for (const id of endorsers) {
    journal = appendEntry(journal, 'rules-signature', endorse(id), AT);
  }
  return journal;
}

function approvedJournal(target: Decision = decision): JournalEntry[] {
  let journal = endorsedJournal(target);
  journal = appendEntry(journal, 'approval', approve('boris', target), AT);
  journal = appendEntry(journal, 'approval', approve('dana', target), AT);
  return journal;
}

function requestedJournal(target: Decision = decision): JournalEntry[] {
  let journal = approvedJournal(target);
  journal = appendEntry(
    journal,
    'request-opened',
    { decisionHash: decisionHash(target), uri: decisionUri(target) },
    AT
  );
  return journal;
}

describe('appendEntry and entryHash — structural rules', () => {
  it('builds a hash chain without mutating the previous array', () => {
    const j0 = startJournal();
    const j1 = appendEntry(j0, 'approval', approve('boris'), AT);
    expect(j0).toHaveLength(1);
    expect(j1).toHaveLength(2);
    expect(j1[0]).toBe(j0[0]);
    expect(j1[1]?.seq).toBe(1);
    expect(j1[1]?.prevHash).toBe(entryHash(j0[0]!));
    expect(j0[0]?.prevHash).toBe(ZERO_HASH);
    expect(j1[1]?.prevHash).not.toBe(ZERO_HASH);
    expect(entryHash(j1[1]!)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('requires rules-fixed first and validates its rules', () => {
    expect(() => appendEntry([], 'approval', approve('boris'), AT)).toThrow();
    expect(() => appendEntry([], 'closed', {}, AT)).toThrow();
    expect(() =>
      appendEntry([], 'rules-fixed', { rules: { ...rules, threshold: 9 } }, AT)
    ).toThrow();
    expect(() =>
      appendEntry([], 'rules-fixed', { rules, extra: true } as unknown as JournalPayloads['rules-fixed'], AT)
    ).toThrow();
  });

  it('validates approval payload shape', () => {
    const j = startJournal();
    const badPayloads: unknown[] = [
      null,
      {},
      { memberId: 1, decisionHash: decisionHash(decision), sig: approve('boris').sig },
      { memberId: 'boris', decisionHash: 'zz'.repeat(32), sig: approve('boris').sig },
      { memberId: 'boris', decisionHash: decisionHash(decision).slice(0, 62), sig: approve('boris').sig },
      { memberId: 'boris', decisionHash: decisionHash(decision), sig: '00'.repeat(63) },
      { memberId: 'boris', decisionHash: decisionHash(decision), sig: approve('boris').sig, extra: 1 },
    ];
    for (const payload of badPayloads) {
      expect(() => appendEntry(j, 'approval', payload as Approval, AT)).toThrow();
    }
  });

  it('validates rules-signature payload shape (K1)', () => {
    const j = startJournal();
    const good = endorse('boris');
    const badPayloads: unknown[] = [
      null,
      {},
      { memberId: 1, rulesHash: good.rulesHash, sig: good.sig },
      { memberId: 'boris', rulesHash: 'zz'.repeat(32), sig: good.sig },
      { memberId: 'boris', rulesHash: good.rulesHash.slice(0, 62), sig: good.sig },
      { memberId: 'boris', rulesHash: good.rulesHash, sig: '00'.repeat(63) },
      { memberId: 'boris', rulesHash: good.rulesHash, sig: good.sig, extra: 1 },
    ];
    for (const payload of badPayloads) {
      expect(() => appendEntry(j, 'rules-signature', payload as RulesSignature, AT)).toThrow();
    }
    expect(() => appendEntry(j, 'rules-signature', good, AT)).not.toThrow();
  });

  it('validates paid-claimed, cancelled, request-opened, closed payloads and at', () => {
    const open = requestedJournal();
    expect(() => appendEntry(open, 'paid-claimed', { txid: '', demo: true }, AT)).toThrow();
    expect(() => appendEntry(open, 'paid-claimed', { txid: 'x'.repeat(129), demo: true }, AT)).toThrow();
    expect(() => appendEntry(open, 'paid-claimed', { txid: 'tx', demo: 'yes' as unknown as boolean }, AT)).toThrow();
    expect(() => appendEntry(open, 'paid-claimed', { txid: 'tx' } as unknown as JournalPayloads['paid-claimed'], AT)).toThrow();
    // demo:false requires a lowercase 64-hex Zcash txid.
    expect(() => appendEntry(open, 'paid-claimed', { txid: 'not-a-txid', demo: false }, AT)).toThrow();
    expect(() => appendEntry(open, 'paid-claimed', { txid: 'A'.repeat(64), demo: false }, AT)).toThrow();
    expect(() => appendEntry(open, 'paid-claimed', { txid: 'a'.repeat(63), demo: false }, AT)).toThrow();
    expect(() =>
      appendEntry(open, 'paid-claimed', { txid: 'ab'.repeat(32), demo: false }, AT)
    ).not.toThrow();
    expect(() => appendEntry(open, 'cancelled', { reason: '' }, AT)).toThrow();
    expect(() => appendEntry(open, 'cancelled', { reason: 'r'.repeat(201) }, AT)).toThrow();
    expect(() => appendEntry(open, 'cancelled', { reason: 'ok', extra: 1 } as unknown as JournalPayloads['cancelled'], AT)).toThrow();
    const approved = approvedJournal();
    expect(() =>
      appendEntry(approved, 'request-opened', { decisionHash: 'bad', uri: 'zcash:x' }, AT)
    ).toThrow(/decisionHash must be 64 lowercase hex/);
    expect(() =>
      appendEntry(approved, 'request-opened', { decisionHash: decisionHash(decision), uri: '' }, AT)
    ).toThrow(/uri must be a non-empty string/);
    expect(() =>
      appendEntry(
        approved,
        'request-opened',
        { decisionHash: decisionHash(decision) } as unknown as JournalPayloads['request-opened'],
        AT
      )
    ).toThrow(/must have only decisionHash and uri/);
    expect(() =>
      appendEntry(approved, 'request-opened', { decisionHash: 'bad', uri: '' }, AT)
    ).toThrow(/decisionHash must be 64 lowercase hex/);
    const claimed = appendEntry(open, 'paid-claimed', { txid: 'tx-1', demo: true }, AT);
    expect(() => appendEntry(claimed, 'closed', { extra: true } as unknown as JournalPayloads['closed'], AT)).toThrow();
    expect(() => appendEntry(startJournal(), 'approval', approve('boris'), '')).toThrow();
    expect(() => appendEntry(startJournal(), 'approval', approve('boris'), 123 as unknown as string)).toThrow();
  });

  it('requires at to be an ISO-8601 UTC timestamp with a valid date', () => {
    const journal = startJournal();
    const badAts: unknown[] = [
      '',
      '2026-12-20',
      '2026-12-20T00:00:00',
      '2026-12-20T00:00:00z',
      '2026-12-20T00:00:00+00:00',
      '2026-12-20 00:00:00Z',
      '2026-13-01T00:00:00Z',
      '2026-02-30T00:00:00Z',
      '2026-12-20T24:00:00Z',
      '2026-12-20T00:00:00.1234Z',
      123,
      null,
    ];
    for (const at of badAts) {
      expect(() => appendEntry(journal, 'approval', approve('boris'), at as string)).toThrow(/ISO-8601/);
    }
    const goodAts = [
      '2026-12-20T00:00:00Z',
      '2026-12-20T00:00:00.1Z',
      '2026-12-20T00:00:00.12Z',
      '2026-12-20T00:00:00.123Z',
      '2026-02-28T23:59:59.999Z',
      '2028-02-29T12:00:00Z',
    ];
    for (const at of goodAts) {
      expect(() => appendEntry(journal, 'approval', approve('boris'), at)).not.toThrow();
    }
  });

  it('enforces transition order and blocks bad transitions', () => {
    expect(() => appendEntry(startJournal(), 'paid-claimed', { txid: 'tx', demo: true }, AT)).toThrow();
    expect(() => appendEntry(startJournal(), 'cancelled', { reason: 'no request' }, AT)).toThrow();
    expect(() => appendEntry(startJournal(), 'closed', {}, AT)).toThrow();
    // request-opened without quorum is structurally legal and only fails semantic verification.
    expect(() =>
      appendEntry(
        startJournal(),
        'request-opened',
        { decisionHash: decisionHash(decision), uri: decisionUri() },
        AT
      )
    ).not.toThrow();

    const approved = approvedJournal();
    expect(() => appendEntry(approved, 'closed', {}, AT)).toThrow();
    expect(() => appendEntry(approved, 'cancelled', { reason: 'x' }, AT)).toThrow();

    const open = requestedJournal();
    expect(() => appendEntry(open, 'approval', approve('aliya'), AT)).toThrow();
    expect(() => appendEntry(open, 'rules-signature', endorse('aliya'), AT)).toThrow();
    expect(() => appendEntry(open, 'rules-fixed', { rules }, AT)).toThrow();
    expect(() => appendEntry(open, 'closed', {}, AT)).toThrow();
    expect(() => appendEntry(open, 'paid-claimed', { txid: 'tx', demo: true }, AT)).not.toThrow();

    const claimed = appendEntry(open, 'paid-claimed', { txid: 'tx', demo: true }, AT);
    expect(() => appendEntry(claimed, 'paid-claimed', { txid: 'tx2', demo: true }, AT)).toThrow();
    expect(() => appendEntry(claimed, 'cancelled', { reason: 'too late' }, AT)).toThrow();
    expect(() => appendEntry(claimed, 'approval', approve('aliya'), AT)).toThrow();
    expect(() => appendEntry(claimed, 'rules-signature', endorse('aliya'), AT)).toThrow();
    const closed = appendEntry(claimed, 'closed', {}, AT);
    expect(() => appendEntry(closed, 'closed', {}, AT)).toThrow();
    expect(() => appendEntry(closed, 'paid-claimed', { txid: 'tx3', demo: true }, AT)).toThrow();
    expect(() => appendEntry(closed, 'rules-signature', endorse('aliya'), AT)).toThrow();

    const cancelled = appendEntry(open, 'cancelled', { reason: 'retry' }, AT);
    expect(() => appendEntry(cancelled, 'rules-fixed', { rules }, AT)).toThrow();
    expect(() => appendEntry(cancelled, 'approval', approve('aliya'), AT)).not.toThrow();
    expect(() => appendEntry(cancelled, 'rules-signature', endorse('aliya'), AT)).not.toThrow();
    expect(() => appendEntry(cancelled, 'cancelled', { reason: 'again' }, AT)).toThrow();
    expect(() => appendEntry(cancelled, 'closed', {}, AT)).toThrow();
    expect(() => appendEntry(cancelled, 'paid-claimed', { txid: 'tx', demo: true }, AT)).toThrow();
  });
});

describe('verifyJournal — status, invariants and semantics', () => {
  it('Test 11: after request-opened the state is request-open, open-request is disallowed, and a second request throws', () => {
    const journal = requestedJournal();
    const res = verifyJournal(journal, [decision]);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.state?.status).toBe('request-open');
    expect(res.state?.allowed).toEqual(['claim-paid', 'cancel']);
    expect(res.state?.allowed).not.toContain('open-request');
    expect(res.state?.verdict.status).toBe('approved');
    expect(res.state?.verdict.approvedHash).toBe(decisionHash(decision));
    expect(res.state?.openRequest).toEqual({ decisionHash: decisionHash(decision), uri: decisionUri() });
    expect(res.state?.claim).toBeUndefined();
    expect(res.head).toEqual({ seq: journal.length - 1, hash: entryHash(journal[journal.length - 1]!) });

    expect(() =>
      appendEntry(
        journal,
        'request-opened',
        { decisionHash: decisionHash(decision), uri: decisionUri() },
        AT
      )
    ).toThrow();
  });

  it('Test 12: after closed every append throws and allowed is empty', () => {
    let journal = requestedJournal();
    journal = appendEntry(journal, 'paid-claimed', { txid: 'demo-txid-0001', demo: true }, AT);
    const claimed = verifyJournal(journal, [decision]);
    expect(claimed.ok).toBe(true);
    expect(claimed.state?.status).toBe('sent-claimed');
    expect(claimed.state?.allowed).toEqual(['close']);
    expect(claimed.state?.claim).toEqual({ txid: 'demo-txid-0001', demo: true });

    journal = appendEntry(journal, 'closed', {}, AT);
    const res = verifyJournal(journal, [decision]);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.state?.status).toBe('closed');
    expect(res.state?.allowed).toEqual([]);

    expect(() => appendEntry(journal, 'rules-fixed', { rules }, AT)).toThrow();
    expect(() => appendEntry(journal, 'approval', approve('aliya'), AT)).toThrow();
    expect(() =>
      appendEntry(journal, 'request-opened', { decisionHash: decisionHash(decision), uri: decisionUri() }, AT)
    ).toThrow();
    expect(() => appendEntry(journal, 'paid-claimed', { txid: 'tx', demo: true }, AT)).toThrow();
    expect(() => appendEntry(journal, 'cancelled', { reason: 'late' }, AT)).toThrow();
    expect(() => appendEntry(journal, 'closed', {}, AT)).toThrow();
  });

  it('reports rules-pending, voting and approved states with the expected allowed actions (K1)', () => {
    const pending = verifyJournal(startJournal(), [decision]);
    expect(pending.ok).toBe(true);
    expect(pending.errors).toEqual([]);
    expect(pending.state?.status).toBe('rules-pending');
    expect(pending.state?.allowed).toEqual(['endorse-rules']);
    expect(pending.state?.verdict.status).toBe('pending');

    const oneEndorsement = verifyJournal(endorsedJournal(decision, ['boris']), [decision]);
    expect(oneEndorsement.ok).toBe(true);
    expect(oneEndorsement.state?.status).toBe('rules-pending');
    expect(oneEndorsement.state?.allowed).toEqual(['endorse-rules']);

    const voting = verifyJournal(endorsedJournal(decision, ['boris', 'dana']), [decision]);
    expect(voting.ok).toBe(true);
    expect(voting.errors).toEqual([]);
    expect(voting.state?.status).toBe('voting');
    expect(voting.state?.allowed).toEqual(['approve']);
    expect(voting.state?.verdict.status).toBe('pending');

    const approved = verifyJournal(approvedJournal(), [decision]);
    expect(approved.ok).toBe(true);
    expect(approved.state?.status).toBe('approved');
    expect(approved.state?.allowed).toEqual(['approve', 'open-request']);
  });

  it('K1: endorsement threshold with 0, 1, 2 and 3 endorsers', () => {
    for (const [count, endorsers] of [
      [0, []],
      [1, ['aliya']],
      [2, ['boris', 'dana']],
      [3, ['aliya', 'boris', 'dana']],
    ] as Array<[number, KeyId[]]>) {
      let journal = endorsedJournal(decision, endorsers);
      journal = appendEntry(journal, 'approval', approve('boris'), AT);
      journal = appendEntry(journal, 'approval', approve('dana'), AT);
      const res = verifyJournal(journal, [decision]);
      expect(res.ok).toBe(true);
      if (count < rules.threshold) {
        expect(res.state?.status, `endorsers=${count}`).toBe('rules-pending');
        expect(res.state?.allowed, `endorsers=${count}`).toEqual(['endorse-rules']);
        expect(res.state?.verdict.status, `endorsers=${count}`).toBe('pending');
        expect(res.state?.verdict.tallies[0]?.counted, `endorsers=${count}`).toBe(0);
      } else {
        expect(res.state?.status, `endorsers=${count}`).toBe('approved');
        expect(res.state?.verdict.status, `endorsers=${count}`).toBe('approved');
        expect(res.state?.verdict.tallies[0]?.counted, `endorsers=${count}`).toBe(2);
      }
    }
  });

  it('K1: a recused member may endorse and counts toward the endorsement threshold', () => {
    // aliya is recused on milestone m1, so her approval would not count — her
    // rules-signature still counts (recusal is per milestone).
    let journal = endorsedJournal(decision, ['aliya', 'boris']);
    journal = appendEntry(journal, 'approval', approve('boris'), AT);
    journal = appendEntry(journal, 'approval', approve('dana'), AT);
    const res = verifyJournal(journal, [decision]);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.state?.status).toBe('approved');
    expect(res.state?.verdict.status).toBe('approved');
  });

  it('K1: approvals recorded before endorsement do not count even when endorsements come later', () => {
    let journal = startJournal();
    journal = appendEntry(journal, 'approval', approve('boris'), AT);
    journal = appendEntry(journal, 'approval', approve('dana'), AT);
    journal = appendEntry(journal, 'rules-signature', endorse('boris'), AT);
    journal = appendEntry(journal, 'rules-signature', endorse('dana'), AT);
    const res = verifyJournal(journal, [decision]);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    // Endorsed, but the two approvals were cast in the unendorsed period.
    expect(res.state?.status).toBe('voting');
    expect(res.state?.allowed).toEqual(['approve']);
    expect(res.state?.verdict.status).toBe('pending');
    expect(res.state?.verdict.perVote).toEqual([]);
    expect(res.state?.verdict.tallies[0]?.counted).toBe(0);

    // A request opened after endorsement still fails: the old approvals never count.
    const opened = appendEntry(
      journal,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: decisionUri() },
      AT
    );
    const openedRes = verifyJournal(opened, [decision]);
    expect(openedRes.ok).toBe(true);
    expect(openedRes.state?.status).toBe('blocked');
    expect(openedRes.state?.allowed).toEqual([]);
    expect(openedRes.errors.join('\n')).toContain('quorum is not approved');
    expect(openedRes.errors.join('\n')).not.toContain('rules are not endorsed');
  });

  it('K1: a new rules-fixed resets endorsements', () => {
    const newRules: Rules = {
      ...rules,
      recusals: [...rules.recusals, { milestoneId: 'm2', memberId: 'dana' }],
    };
    expect(rulesHash(newRules)).not.toBe(rulesHash(rules));
    let journal = approvedJournal();
    journal = appendEntry(journal, 'rules-fixed', { rules: newRules }, AT);
    const res = verifyJournal(journal, [decision]);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.state?.status).toBe('rules-pending');
    expect(res.state?.allowed).toEqual(['endorse-rules']);
    expect(res.state?.verdict.status).toBe('pending');
    expect(res.state?.verdict.perVote).toEqual([]);

    // Back to the original rules: the restored period still needs its own endorsements.
    journal = appendEntry(journal, 'rules-fixed', { rules }, AT);
    const back = verifyJournal(journal, [decision]);
    expect(back.ok).toBe(true);
    expect(back.state?.status).toBe('rules-pending');
    expect(back.state?.allowed).toEqual(['endorse-rules']);

    // Endorse the restored rules and re-approve: quorum is restored.
    journal = appendEntry(journal, 'rules-signature', endorse('boris'), AT);
    journal = appendEntry(journal, 'rules-signature', endorse('dana'), AT);
    journal = appendEntry(journal, 'approval', approve('boris'), AT);
    journal = appendEntry(journal, 'approval', approve('dana'), AT);
    const endorsed = verifyJournal(journal, [decision]);
    expect(endorsed.ok).toBe(true);
    expect(endorsed.errors).toEqual([]);
    expect(endorsed.state?.status).toBe('approved');
    expect(endorsed.state?.verdict.status).toBe('approved');
  });

  it('K1: foreign rulesHash, bad sig and unknown member rules-signatures are semantic failures', () => {
    const foreign: RulesSignature = signRules(rulesHash({ ...rules, grantId: 'other-grant' }), 'boris', sk('boris'));
    let foreignJournal = startJournal();
    foreignJournal = appendEntry(foreignJournal, 'rules-signature', foreign, AT);
    const foreignRes = verifyJournal(foreignJournal, [decision]);
    expect(foreignRes.ok).toBe(true);
    expect(foreignRes.state?.status).toBe('blocked');
    expect(foreignRes.state?.allowed).toEqual([]);
    expect(foreignRes.errors.join('\n')).toContain('rulesHash does not match the current rules');

    const badSig: RulesSignature = { ...endorse('boris'), sig: '00'.repeat(64) };
    let badSigJournal = startJournal();
    badSigJournal = appendEntry(badSigJournal, 'rules-signature', badSig, AT);
    const badSigRes = verifyJournal(badSigJournal, [decision]);
    expect(badSigRes.ok).toBe(true);
    expect(badSigRes.state?.status).toBe('blocked');
    expect(badSigRes.errors.join('\n')).toContain('signature does not verify for member boris');

    const unknownMember: RulesSignature = { ...endorse('boris'), memberId: 'eve' };
    let unknownJournal = startJournal();
    unknownJournal = appendEntry(unknownJournal, 'rules-signature', unknownMember, AT);
    const unknownRes = verifyJournal(unknownJournal, [decision]);
    expect(unknownRes.ok).toBe(true);
    expect(unknownRes.state?.status).toBe('blocked');
    expect(unknownRes.errors.join('\n')).toContain('member eve is not a member of the current rules');

    // The same bad entries make the bundle verify fail with exit code 1.
    for (const journal of [foreignJournal, badSigJournal, unknownJournal]) {
      const text = JSON.stringify({
        v: 1,
        decisions: [decision],
        journal,
        head: { seq: journal.length - 1, hash: entryHash(journal.at(-1)!) },
      });
      const bundleRes = verifyBundle(text);
      expect(bundleRes.code).toBe(1);
      expect(bundleRes.kind).toBe('failed');
    }
  });

  it('K1: duplicate endorsements count once and are not errors', () => {
    let journal = startJournal();
    journal = appendEntry(journal, 'rules-signature', endorse('boris'), AT);
    journal = appendEntry(journal, 'rules-signature', endorse('boris'), AT);
    journal = appendEntry(journal, 'rules-signature', endorse('dana'), AT);
    const res = verifyJournal(journal, [decision]);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.state?.status).toBe('voting'); // endorsed (boris+dana), no approvals yet
  });

  it('rules-fixed again before any request discards earlier approvals and endorsements', () => {
    const newRules: Rules = {
      ...rules,
      recusals: [...rules.recusals, { milestoneId: 'm2', memberId: 'dana' }],
    };
    expect(rulesHash(newRules)).not.toBe(rulesHash(rules));
    let journal = approvedJournal();
    journal = appendEntry(journal, 'rules-fixed', { rules: newRules }, AT);
    const res = verifyJournal(journal, [decision]);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.state?.verdict.status).toBe('pending');
    expect(res.state?.verdict.rulesHash).toBe(rulesHash(newRules));
    // Approvals cast before the latest rules-fixed belong to an earlier rules period,
    // and the new rules start unendorsed.
    expect(res.state?.verdict.perVote).toEqual([]);
    expect(res.state?.verdict.tallies[0]?.counted).toBe(0);
    expect(res.state?.status).toBe('rules-pending');
    expect(res.state?.allowed).toEqual(['endorse-rules']);
  });

  it('only approvals after the latest rules-fixed count: A-B-A stays rules-pending, fresh votes restore quorum', () => {
    const newRules: Rules = {
      ...rules,
      recusals: [...rules.recusals, { milestoneId: 'm2', memberId: 'dana' }],
    };
    expect(rulesHash(newRules)).not.toBe(rulesHash(rules));
    let aba = approvedJournal();
    aba = appendEntry(aba, 'rules-fixed', { rules: newRules }, AT);
    aba = appendEntry(aba, 'rules-fixed', { rules }, AT);
    const pending = verifyJournal(aba, [decision]);
    expect(pending.ok).toBe(true);
    expect(pending.errors).toEqual([]);
    expect(pending.state?.verdict.status).toBe('pending');
    expect(pending.state?.verdict.perVote).toEqual([]);
    expect(pending.state?.verdict.tallies[0]?.counted).toBe(0);
    expect(pending.state?.status).toBe('rules-pending');
    expect(pending.state?.allowed).toEqual(['endorse-rules']);

    // The request-opened semantic check also ignores approvals from earlier rules periods.
    const opened = appendEntry(
      aba,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: decisionUri() },
      AT
    );
    const openedRes = verifyJournal(opened, [decision]);
    expect(openedRes.ok).toBe(true);
    expect(openedRes.state?.status).toBe('blocked');
    expect(openedRes.state?.allowed).toEqual([]);
    expect(openedRes.errors.join('\n')).toContain('rules are not endorsed');
    expect(openedRes.errors.join('\n')).toContain('quorum is not approved');

    let fresh = appendEntry(aba, 'rules-signature', endorse('boris'), AT);
    fresh = appendEntry(fresh, 'rules-signature', endorse('dana'), AT);
    fresh = appendEntry(fresh, 'approval', approve('boris'), AT);
    fresh = appendEntry(fresh, 'approval', approve('dana'), AT);
    const restored = verifyJournal(fresh, [decision]);
    expect(restored.ok).toBe(true);
    expect(restored.errors).toEqual([]);
    expect(restored.state?.verdict.status).toBe('approved');
    expect(restored.state?.status).toBe('approved');
    expect(restored.state?.verdict.approvedHash).toBe(decisionHash(decision));
  });

  it('rejects approvals before any rules-fixed entry as structurally invalid', () => {
    const firstApproval = {
      seq: 0,
      prevHash: ZERO_HASH,
      type: 'approval',
      payload: approve('boris'),
      at: AT,
    } as unknown as JournalEntry;
    const res = verifyJournal([firstApproval], [decision]);
    expect(res.ok).toBe(false);
    expect(res.state).toBeUndefined();
    expect(res.errors.join('\n')).toContain('first entry must be rules-fixed');
  });

  it('R4-1: earlier-period approvals for a decision missing from the bundle still block', () => {
    const second: Decision = { ...decision, amountZat: '1000001' };
    let journal = endorsedJournal();
    journal = appendEntry(journal, 'approval', approve('boris', decision), AT);
    journal = appendEntry(journal, 'approval', approve('dana', decision), AT);
    journal = appendEntry(journal, 'approval', approve('boris', second), AT);
    journal = appendEntry(journal, 'approval', approve('dana', second), AT);
    // New rules period: earlier votes (including the ones for second) do not count for quorum.
    journal = appendEntry(journal, 'rules-fixed', { rules }, AT);
    journal = appendEntry(journal, 'rules-signature', endorse('boris'), AT);
    journal = appendEntry(journal, 'rules-signature', endorse('dana'), AT);
    journal = appendEntry(journal, 'approval', approve('boris', decision), AT);
    journal = appendEntry(journal, 'approval', approve('dana', decision), AT);

    const noRequest = verifyJournal(journal, [decision]);
    expect(noRequest.ok).toBe(true);
    expect(noRequest.errors.join('\n')).toContain('unknown decisionHash');
    expect(noRequest.state?.verdict.status).toBe('approved');
    expect(noRequest.state?.status).toBe('blocked');
    expect(noRequest.state?.allowed).toEqual([]);

    const withRequest = appendEntry(
      journal,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: decisionUri() },
      AT
    );
    const requestRes = verifyJournal(withRequest, [decision]);
    expect(requestRes.ok).toBe(true);
    expect(requestRes.errors.join('\n')).toContain('unknown decisionHash');
    expect(requestRes.state?.verdict.status).toBe('approved');
    expect(requestRes.state?.status).toBe('blocked');
    expect(requestRes.state?.allowed).toEqual([]);

    // Supplying both decision versions resolves the earlier-period approval references.
    const complete = verifyJournal(journal, [decision, second]);
    expect(complete.ok).toBe(true);
    expect(complete.errors).toEqual([]);
    expect(complete.state?.status).toBe('approved');
  });

  it('cancelled then re-open re-checks quorum and uri', () => {
    let journal = requestedJournal();
    journal = appendEntry(journal, 'cancelled', { reason: 're-issue' }, AT);
    const validReopen = appendEntry(
      journal,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: decisionUri() },
      AT
    );
    const okRes = verifyJournal(validReopen, [decision]);
    expect(okRes.ok).toBe(true);
    expect(okRes.errors).toEqual([]);
    expect(okRes.state?.status).toBe('request-open');
    expect(okRes.state?.openRequest).toEqual({ decisionHash: decisionHash(decision), uri: decisionUri() });

    const badUriReopen = appendEntry(
      journal,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: decisionUri(tampered) },
      AT
    );
    const badRes = verifyJournal(badUriReopen, [decision]);
    expect(badRes.ok).toBe(true);
    expect(badRes.errors.join('\n')).toContain('uri does not match');
    expect(badRes.state?.status).toBe('blocked');
    expect(badRes.state?.allowed).toEqual([]);

    // No approvals at either request-opened: both entries fail quorum on replay.
    let noQuorum = startJournal();
    noQuorum = appendEntry(
      noQuorum,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: decisionUri() },
      AT
    );
    noQuorum = appendEntry(noQuorum, 'cancelled', { reason: 'retry' }, AT);
    noQuorum = appendEntry(
      noQuorum,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: decisionUri() },
      AT
    );
    const noQuorumRes = verifyJournal(noQuorum, [decision]);
    expect(noQuorumRes.ok).toBe(true);
    expect(noQuorumRes.errors.filter((e) => e.includes('quorum is not approved'))).toHaveLength(2);
    expect(noQuorumRes.state?.status).toBe('blocked');
    expect(noQuorumRes.state?.allowed).toEqual([]);
  });

  it('reports a bad at and a demo:false non-hex txid as structural errors (ok=false)', () => {
    const chain = (specs: Array<{ type: string; payload: unknown; at?: string }>): JournalEntry[] => {
      let prevHash: string = ZERO_HASH;
      return specs.map((spec, index) => {
        const entry = {
          seq: index,
          prevHash,
          type: spec.type,
          payload: spec.payload,
          at: spec.at ?? AT,
        } as unknown as JournalEntry;
        prevHash = entryHash(entry);
        return entry;
      });
    };
    const badAt = chain([
      { type: 'rules-fixed', payload: { rules } },
      { type: 'approval', payload: approve('boris'), at: '2026-02-30T00:00:00Z' },
    ]);
    const badAtRes = verifyJournal(badAt, [decision]);
    expect(badAtRes.ok).toBe(false);
    expect(badAtRes.errors.join('\n')).toContain('at must be');

    const badTxid = chain([
      { type: 'rules-fixed', payload: { rules } },
      { type: 'approval', payload: approve('boris') },
      { type: 'approval', payload: approve('dana') },
      { type: 'request-opened', payload: { decisionHash: decisionHash(decision), uri: decisionUri() } },
      { type: 'paid-claimed', payload: { txid: 'not-a-txid', demo: false } },
    ]);
    const badTxidRes = verifyJournal(badTxid, [decision]);
    expect(badTxidRes.ok).toBe(false);
    expect(badTxidRes.state).toBeUndefined();
    expect(badTxidRes.errors.join('\n')).toContain('txid');

    const goodTxid = chain([
      { type: 'rules-fixed', payload: { rules } },
      { type: 'rules-signature', payload: endorse('boris') },
      { type: 'rules-signature', payload: endorse('dana') },
      { type: 'approval', payload: approve('boris') },
      { type: 'approval', payload: approve('dana') },
      { type: 'request-opened', payload: { decisionHash: decisionHash(decision), uri: decisionUri() } },
      { type: 'paid-claimed', payload: { txid: 'ab'.repeat(32), demo: false } },
    ]);
    const goodTxidRes = verifyJournal(goodTxid, [decision]);
    expect(goodTxidRes.ok).toBe(true);
    expect(goodTxidRes.errors).toEqual([]);
    expect(goodTxidRes.state?.status).toBe('sent-claimed');
  });

  it('treats structurally broken chains, seq gaps, and malformed shapes as structural (ok=false)', () => {
    const journal = requestedJournal();
    const tamperedMiddle: JournalEntry[] = journal.map((entry, index) =>
      index === 1 ? ({ ...entry, payload: { ...(entry.payload as Approval), sig: '00'.repeat(64) } } as JournalEntry) : entry
    );
    const resMiddle = verifyJournal(tamperedMiddle, [decision]);
    expect(resMiddle.ok).toBe(false);
    expect(resMiddle.state).toBeUndefined();
    expect(resMiddle.errors.length).toBeGreaterThan(0);

    const shifted = journal.map((entry, index) => (index === 2 ? { ...entry, seq: 7 } : entry)) as JournalEntry[];
    expect(verifyJournal(shifted, [decision]).ok).toBe(false);

    expect(verifyJournal([{ ...journal[0], prevHash: '0'.repeat(63) }] as unknown as JournalEntry[], [decision]).ok).toBe(false);
    expect(verifyJournal(journal, [{ ...decision, milestoneId: 'm2' }, decision] as Decision[]).ok).toBe(false);
    expect(verifyJournal(journal, [{ ...decision, amountZat: '00' }] as unknown as Decision[]).ok).toBe(false);
    expect(verifyJournal([], [decision]).ok).toBe(false);
    expect(verifyJournal(null as unknown as JournalEntry[], [decision]).ok).toBe(false);
    expect(verifyJournal(journal, null as unknown as Decision[]).ok).toBe(false);
  });

  it('never throws on garbage journal or decision input', () => {
    const journal = requestedJournal();
    const garbage: unknown[] = [null, undefined, 42, 'journal', {}, [{}, 1], [null]];
    for (const input of garbage) {
      expect(() => verifyJournal(input as JournalEntry[], [decision])).not.toThrow();
      expect(verifyJournal(input as JournalEntry[], [decision]).ok).toBe(false);
    }
    const garbageDecisions: unknown[] = [null, undefined, 42, 'decisions', {}, [null], [{}]];
    for (const input of garbageDecisions) {
      expect(() => verifyJournal(journal, input as Decision[])).not.toThrow();
      expect(verifyJournal(journal, input as Decision[]).ok).toBe(false);
    }
  });

  it('keeps decisionHash-like middle entries semantic when re-hashed, and flags conflict as blocked', () => {
    // A second decision version signed by the same two members creates a conflict.
    const second: Decision = { ...decision, amountZat: '1000001' };
    let journal = endorsedJournal();
    journal = appendEntry(journal, 'approval', approve('boris', decision), AT);
    journal = appendEntry(journal, 'approval', approve('dana', decision), AT);
    journal = appendEntry(journal, 'approval', approve('boris', second), AT);
    journal = appendEntry(journal, 'approval', approve('dana', second), AT);
    const res = verifyJournal(journal, [decision, second]);
    expect(res.ok).toBe(true);
    expect(res.state?.verdict.status).toBe('conflict');
    expect(res.state?.status).toBe('blocked');
    expect(res.state?.allowed).toEqual([]);
    expect(res.errors.join('\n')).toContain('conflict');
  });

  it('semantic errors take priority over closed and sent-claimed statuses', () => {
    let journal = approvedJournal();
    journal = appendEntry(
      journal,
      'request-opened',
      { decisionHash: decisionHash(decision), uri: decisionUri(tampered) },
      AT
    );
    journal = appendEntry(journal, 'paid-claimed', { txid: 'demo-txid-0001', demo: true }, AT);
    const claimed = verifyJournal(journal, [decision]);
    expect(claimed.ok).toBe(true);
    expect(claimed.state?.status).toBe('blocked');
    expect(claimed.state?.allowed).toEqual([]);

    journal = appendEntry(journal, 'closed', {}, AT);
    const closed = verifyJournal(journal, [decision]);
    expect(closed.ok).toBe(true);
    expect(closed.errors.join('\n')).toContain('uri does not match');
    expect(closed.state?.status).toBe('blocked');
    expect(closed.state?.allowed).toEqual([]);
  });
});
