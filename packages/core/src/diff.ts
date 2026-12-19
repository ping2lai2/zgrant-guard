// T1 (dsh): field-by-field difference of two decisions.
import type { Decision, FieldDiff } from './types.ts';

const FIELDS: (keyof Decision)[] = [
  'v',
  'grantId',
  'milestoneId',
  'rulesHash',
  'network',
  'recipient',
  'amountZat',
  'memo',
];

export function diffDecisions(before: Decision, after: Decision): FieldDiff[] {
  const diffs: FieldDiff[] = [];
  for (const field of FIELDS) {
    if (before[field] !== after[field]) {
      diffs.push({ field, before: String(before[field]), after: String(after[field]) });
    }
  }
  return diffs;
}
