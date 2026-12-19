import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  decisionHash,
  evaluate,
  hexToBytes,
  rulesHash,
  signDecision,
  validateDecision,
  validateRules,
} from '../src/index.ts';
import type { Approval, Decision, Rules } from '../src/index.ts';

const fx = (name: string) => JSON.parse(readFileSync(new URL(`../../../fixtures/demo/${name}`, import.meta.url), 'utf8'));
const rules: Rules = fx('rules.json');
const decision: Decision = fx('decision.json');
const tampered: Decision = fx('decision.tampered.json');
type MemberId = 'aliya' | 'boris' | 'dana';
type KeyFile = { memberId: string; secretKey: string; pubkey: string };
const keys: Record<MemberId, KeyFile> = {
  aliya: fx('aliya.DEMO.key.json'),
  boris: fx('boris.DEMO.key.json'),
  dana: fx('dana.DEMO.key.json'),
};
const sk = (id: MemberId): Uint8Array => hexToBytes(keys[id].secretKey);
const approve = (memberId: MemberId, target: Decision = decision): Approval =>
  signDecision(decisionHash(target), memberId, sk(memberId));

describe('evaluate — acceptance cases', () => {
  it('1. Aliya + Boris approve, Aliya recused on m1 => 1 counted, pending', () => {
    const verdict = evaluate(rules, [decision], [approve('aliya'), approve('boris')]);
    expect(verdict.rulesHash).toBe(rulesHash(rules));
    expect(verdict.threshold).toBe(2);
    expect(verdict.eligibleMembers).toEqual(['boris', 'dana']);
    expect(verdict.tallies).toEqual([
      { decisionHash: decisionHash(decision), counted: 1, memberIds: ['boris'] },
    ]);
    expect(verdict.perVote).toEqual([
      { index: 0, memberId: 'aliya', decisionHash: decisionHash(decision), status: 'recused', equivocation: false },
      { index: 1, memberId: 'boris', decisionHash: decisionHash(decision), status: 'counted', equivocation: false },
    ]);
    expect(verdict.status).toBe('pending');
    expect(verdict.approvedHash).toBeUndefined();
    expect('approvedHash' in verdict).toBe(false);
    expect(verdict.equivocators).toEqual([]);
  });

  it('2. adding Dana reaches quorum => approved with recomputed hash', () => {
    const verdict = evaluate(rules, [decision], [approve('aliya'), approve('boris'), approve('dana')]);
    expect(verdict.status).toBe('approved');
    expect(verdict.approvedHash).toBe(decisionHash(decision));
    expect(verdict.tallies).toEqual([
      { decisionHash: decisionHash(decision), counted: 2, memberIds: ['boris', 'dana'] },
    ]);
    expect(verdict.perVote.map((v) => v.status)).toEqual(['recused', 'counted', 'counted']);
    expect(verdict.perVote.every((v) => v.equivocation === false)).toBe(true);
    expect(verdict.equivocators).toEqual([]);
  });

  it('3. decision.tampered.json gets 0 votes from approvals for the original', () => {
    expect(validateDecision(tampered, rules).ok).toBe(true);
    expect(decisionHash(tampered)).not.toBe(decisionHash(decision));
    const originalApprovals = [approve('boris'), approve('dana')];

    const onlyTampered = evaluate(rules, [tampered], originalApprovals);
    expect(onlyTampered.tallies).toEqual([
      { decisionHash: decisionHash(tampered), counted: 0, memberIds: [] },
    ]);
    expect(onlyTampered.perVote.map((v) => v.status)).toEqual(['unknown-decision', 'unknown-decision']);
    expect(onlyTampered.status).toBe('pending');

    const both = evaluate(rules, [decision, tampered], originalApprovals);
    expect(both.tallies).toEqual([
      { decisionHash: decisionHash(decision), counted: 2, memberIds: ['boris', 'dana'] },
      { decisionHash: decisionHash(tampered), counted: 0, memberIds: [] },
    ]);
    expect(both.status).toBe('approved');
    expect(both.approvedHash).toBe(decisionHash(decision));
  });

  it('4. amountZat +1 zat => different hash and 0 votes', () => {
    const bumped: Decision = { ...decision, amountZat: '1000001' };
    expect(validateDecision(bumped, rules).ok).toBe(true);
    expect(decisionHash(bumped)).not.toBe(decisionHash(decision));
    const verdict = evaluate(rules, [bumped], [approve('boris'), approve('dana')]);
    expect(verdict.tallies).toEqual([{ decisionHash: decisionHash(bumped), counted: 0, memberIds: [] }]);
    expect(verdict.perVote.map((v) => v.status)).toEqual(['unknown-decision', 'unknown-decision']);
    expect(verdict.status).toBe('pending');
    expect(verdict.approvedHash).toBeUndefined();
  });

  it('5. Boris and Dana sign two versions => conflict, both equivocators, no approvedHash', () => {
    const second: Decision = { ...decision, amountZat: '1000001' };
    const approvals = [
      approve('boris', decision),
      approve('boris', second),
      approve('dana', decision),
      approve('dana', second),
    ];
    const verdict = evaluate(rules, [decision, second], approvals);
    expect(verdict.status).toBe('conflict');
    expect(verdict.approvedHash).toBeUndefined();
    expect('approvedHash' in verdict).toBe(false);
    expect(verdict.equivocators).toEqual(['boris', 'dana']);
    expect(verdict.tallies).toEqual([
      { decisionHash: decisionHash(decision), counted: 2, memberIds: ['boris', 'dana'] },
      { decisionHash: decisionHash(second), counted: 2, memberIds: ['boris', 'dana'] },
    ]);
    expect(verdict.perVote.map((v) => v.status)).toEqual(['counted', 'counted', 'counted', 'counted']);
    expect(verdict.perVote.map((v) => v.equivocation)).toEqual([true, true, true, true]);
  });

  it('6. Boris signs twice => second is duplicate, counted once', () => {
    const verdict = evaluate(rules, [decision], [approve('boris'), approve('boris')]);
    expect(verdict.perVote.map((v) => [v.index, v.status, v.equivocation])).toEqual([
      [0, 'counted', false],
      [1, 'duplicate', false],
    ]);
    expect(verdict.tallies).toEqual([
      { decisionHash: decisionHash(decision), counted: 1, memberIds: ['boris'] },
    ]);
    expect(verdict.status).toBe('pending');
    expect(verdict.equivocators).toEqual([]);
  });

  it('7. key not in rules, or Dana key labelled boris => rejected', () => {
    const outsiderSk = new Uint8Array(32).fill(7);
    const approvals = [
      signDecision(decisionHash(decision), 'boris', outsiderSk),
      signDecision(decisionHash(decision), 'boris', sk('dana')),
      signDecision(decisionHash(decision), 'eve', sk('dana')),
    ];
    const verdict = evaluate(rules, [decision], approvals);
    expect(verdict.perVote.map((v) => v.status)).toEqual(['rejected', 'rejected', 'rejected']);
    expect(verdict.perVote.every((v) => v.equivocation === false)).toBe(true);
    expect(verdict.tallies).toEqual([
      { decisionHash: decisionHash(decision), counted: 0, memberIds: [] },
    ]);
    expect(verdict.status).toBe('pending');
    expect(verdict.equivocators).toEqual([]);
  });
});

describe('evaluate — additional semantics', () => {
  it('throws TypeError for invalid rules or decisions with differing milestones', () => {
    expect(() => evaluate({ ...rules, threshold: 4 }, [decision], [])).toThrow(TypeError);
    expect(() => evaluate(rules, [decision, { ...decision, milestoneId: 'm2' }], [])).toThrow(TypeError);
  });

  it('checks milestoneId across all supplied decisions, including invalid ones', () => {
    const approvals = [approve('boris'), approve('dana')];
    const invalidOtherMilestone: Decision = { ...decision, milestoneId: 'm2', amountZat: '0' };
    expect(validateDecision(invalidOtherMilestone, rules).ok).toBe(false);
    expect(() => evaluate(rules, [decision, invalidOtherMilestone], approvals)).toThrow(TypeError);
    expect(() => evaluate(rules, [invalidOtherMilestone, decision], approvals)).toThrow(TypeError);
  });

  it('uses the shared milestone for recusals even when every decision is invalid', () => {
    const twoRecusals: Rules = {
      ...rules,
      recusals: [
        { milestoneId: 'm1', memberId: 'aliya' },
        { milestoneId: 'm1', memberId: 'boris' },
      ],
    };
    const invalidM1: Decision = { ...decision, amountZat: '0' };
    expect(validateDecision(invalidM1, twoRecusals).ok).toBe(false);
    const verdict = evaluate(twoRecusals, [invalidM1], []);
    expect(verdict.eligibleMembers).toEqual(['dana']);
    expect(verdict.tallies).toEqual([]);
    expect(verdict.perVote).toEqual([]);
    expect(verdict.threshold).toBe(2);
    expect(verdict.status).toBe('unreachable');
    expect(verdict.approvedHash).toBeUndefined();
    expect('approvedHash' in verdict).toBe(false);
  });

  it('new rules with an extra recusal change rulesHash and make old-decision votes rules-mismatch', () => {
    const newRules: Rules = {
      ...rules,
      recusals: [...rules.recusals, { milestoneId: 'm2', memberId: 'dana' }],
    };
    expect(validateRules(newRules).ok).toBe(true);
    expect(rulesHash(newRules)).not.toBe(rulesHash(rules));

    const verdict = evaluate(newRules, [decision], [approve('boris'), approve('dana')]);
    expect(verdict.rulesHash).toBe(rulesHash(newRules));
    expect(verdict.eligibleMembers).toEqual(['boris', 'dana']);
    expect(verdict.perVote.map((v) => v.status)).toEqual(['rules-mismatch', 'rules-mismatch']);
    expect(verdict.tallies).toEqual([
      { decisionHash: decisionHash(decision), counted: 0, memberIds: [] },
    ]);
    expect(verdict.status).toBe('pending');

    // Status priority: rules-mismatch wins over a bad signature.
    const badSig: Approval = { ...approve('boris'), sig: '00'.repeat(64) };
    expect(evaluate(newRules, [decision], [badSig]).perVote[0].status).toBe('rules-mismatch');
  });

  it('two recusals on m1 leave fewer eligible members than threshold => unreachable', () => {
    const twoRecusals: Rules = {
      ...rules,
      recusals: [
        { milestoneId: 'm1', memberId: 'aliya' },
        { milestoneId: 'm1', memberId: 'boris' },
      ],
    };
    expect(validateRules(twoRecusals).ok).toBe(true);
    const danaDecision: Decision = { ...decision, rulesHash: rulesHash(twoRecusals) };
    expect(validateDecision(danaDecision, twoRecusals).ok).toBe(true);

    const verdict = evaluate(twoRecusals, [danaDecision], [approve('dana', danaDecision)]);
    expect(verdict.eligibleMembers).toEqual(['dana']);
    expect(verdict.threshold).toBe(2);
    expect(verdict.tallies).toEqual([
      { decisionHash: decisionHash(danaDecision), counted: 1, memberIds: ['dana'] },
    ]);
    expect(verdict.status).toBe('unreachable');
    expect(verdict.approvedHash).toBeUndefined();
    expect('approvedHash' in verdict).toBe(false);

    const noVotes = evaluate(twoRecusals, [danaDecision], []);
    expect(noVotes.status).toBe('unreachable');
    expect(noVotes.threshold).toBe(2);
  });

  it('memo edited after signing => 0 votes for the edited version', () => {
    const edited: Decision = { ...decision, memo: `${decision.memo}!` };
    expect(validateDecision(edited, rules).ok).toBe(true);
    expect(decisionHash(edited)).not.toBe(decisionHash(decision));
    const approvals = [approve('boris'), approve('dana')];

    const both = evaluate(rules, [decision, edited], approvals);
    expect(both.tallies).toEqual([
      { decisionHash: decisionHash(decision), counted: 2, memberIds: ['boris', 'dana'] },
      { decisionHash: decisionHash(edited), counted: 0, memberIds: [] },
    ]);
    expect(both.status).toBe('approved');
    expect(both.approvedHash).toBe(decisionHash(decision));

    const onlyEdited = evaluate(rules, [edited], approvals);
    expect(onlyEdited.tallies[0].counted).toBe(0);
    expect(onlyEdited.perVote.map((v) => v.status)).toEqual(['unknown-decision', 'unknown-decision']);
    expect(onlyEdited.status).toBe('pending');
  });

  it('ignores invalid decisions and dedupes valid decisions by recomputed hash', () => {
    const invalid = { ...decision, amountZat: '00' } as unknown as Decision;
    expect(validateDecision(invalid, rules).ok).toBe(false);
    const approvals = [
      approve('boris'),
      approve('dana'),
      signDecision(decisionHash(invalid), 'boris', sk('boris')),
    ];
    const verdict = evaluate(rules, [decision, { ...decision }, invalid], approvals);
    expect(verdict.tallies).toEqual([
      { decisionHash: decisionHash(decision), counted: 2, memberIds: ['boris', 'dana'] },
    ]);
    expect(verdict.perVote.map((v) => v.status)).toEqual(['counted', 'counted', 'unknown-decision']);
    expect(verdict.status).toBe('approved');

    const lone = evaluate(rules, [invalid], approvals);
    expect(lone.tallies).toEqual([]);
    expect(lone.perVote.map((v) => v.status)).toEqual([
      'unknown-decision',
      'unknown-decision',
      'unknown-decision',
    ]);
    expect(lone.status).toBe('pending');
  });

  it('applies vote status priority and returns input-indexed votes', () => {
    const badAliyaSig: Approval = { ...approve('aliya'), sig: '00'.repeat(64) };
    const badBorisSig: Approval = { ...approve('boris'), sig: 'ff'.repeat(64) };
    const verdict = evaluate(rules, [decision], [
      badAliyaSig,
      badBorisSig,
      approve('boris'),
      approve('boris'),
    ]);
    expect(verdict.perVote.map((v) => [v.index, v.status])).toEqual([
      [0, 'rejected'],
      [1, 'rejected'],
      [2, 'counted'],
      [3, 'duplicate'],
    ]);
    expect(verdict.perVote.map((v) => v.memberId)).toEqual(['aliya', 'boris', 'boris', 'boris']);
    expect(verdict.tallies[0].counted).toBe(1);
  });

  it('treats non-string approval fields as empty without coercion or throwing', () => {
    const good = approve('boris');
    const malformed = [
      { memberId: { toString: 0 }, decisionHash: good.decisionHash, sig: good.sig },
      { memberId: 'boris', decisionHash: [good.decisionHash], sig: good.sig },
      { memberId: 'boris', decisionHash: good.decisionHash, sig: 123 },
      { memberId: ['boris'], decisionHash: good.decisionHash, sig: good.sig },
      { memberId: 'boris', decisionHash: good.decisionHash, sig: [good.sig] },
    ] as unknown as Approval[];
    const run = () => evaluate(rules, [decision], malformed);
    expect(run).not.toThrow();
    const verdict = run();
    expect(verdict.perVote.map((v) => v.status)).toEqual([
      'rejected',
      'unknown-decision',
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(verdict.perVote.map((v) => v.memberId)).toEqual(['', 'boris', 'boris', '', 'boris']);
    expect(verdict.perVote.map((v) => v.decisionHash)).toEqual([
      good.decisionHash,
      '',
      good.decisionHash,
      good.decisionHash,
      good.decisionHash,
    ]);
    expect(verdict.perVote.every((v) => v.equivocation === false)).toBe(true);
    expect(verdict.tallies).toEqual([
      { decisionHash: decisionHash(decision), counted: 0, memberIds: [] },
    ]);
    expect(verdict.status).toBe('pending');
  });

  it('treats empty decisions as all members eligible and pending', () => {
    const verdict = evaluate(rules, [], []);
    expect(verdict.eligibleMembers).toEqual(['aliya', 'boris', 'dana']);
    expect(verdict.tallies).toEqual([]);
    expect(verdict.perVote).toEqual([]);
    expect(verdict.status).toBe('pending');
    expect(verdict.approvedHash).toBeUndefined();
  });
});
