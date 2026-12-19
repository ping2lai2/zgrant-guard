import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { diffDecisions } from '../src/index.ts';
import type { Decision } from '../src/index.ts';

const fx = (name: string) => JSON.parse(readFileSync(new URL(`../../../fixtures/demo/${name}`, import.meta.url), 'utf8'));
const base: Decision = fx('decision.json');
const tampered: Decision = fx('decision.tampered.json');

describe('diffDecisions', () => {
  it('returns no diffs for identical decisions', () => {
    expect(diffDecisions(base, { ...base })).toEqual([]);
  });

  it('decision.tampered.json differs only in recipient', () => {
    expect(diffDecisions(base, tampered)).toEqual([
      { field: 'recipient', before: base.recipient, after: tampered.recipient },
    ]);
  });

  it('amountZat +1 zat differs only in amountZat, in either direction', () => {
    const bumped: Decision = { ...base, amountZat: '1000001' };
    expect(diffDecisions(base, bumped)).toEqual([
      { field: 'amountZat', before: '1000000', after: '1000001' },
    ]);
    expect(diffDecisions(bumped, base)).toEqual([
      { field: 'amountZat', before: '1000001', after: '1000000' },
    ]);
  });

  it('reports every differing field in the fixed order with string values', () => {
    const changed = {
      ...base,
      v: 2,
      grantId: 'other-grant',
      milestoneId: 'm2',
      rulesHash: 'f'.repeat(64),
      network: 'main',
      recipient: tampered.recipient,
      amountZat: '2',
      memo: 'changed',
    } as unknown as Decision;
    expect(diffDecisions(base, changed)).toEqual([
      { field: 'v', before: '1', after: '2' },
      { field: 'grantId', before: 'demo-grant', after: 'other-grant' },
      { field: 'milestoneId', before: 'm1', after: 'm2' },
      { field: 'rulesHash', before: base.rulesHash, after: 'f'.repeat(64) },
      { field: 'network', before: 'test', after: 'main' },
      { field: 'recipient', before: base.recipient, after: tampered.recipient },
      { field: 'amountZat', before: '1000000', after: '2' },
      { field: 'memo', before: base.memo, after: 'changed' },
    ]);
  });

  it('keeps the fixed field order for a subset of changes', () => {
    const subset: Decision = { ...base, memo: 'edited', amountZat: '1000001', recipient: tampered.recipient };
    expect(diffDecisions(base, subset).map((d) => d.field)).toEqual(['recipient', 'amountZat', 'memo']);
    expect(diffDecisions(base, { ...base, memo: 'edited' })).toEqual([
      { field: 'memo', before: base.memo, after: 'edited' },
    ]);
  });
});
