// T1 (dsh): ARCHITECTURE.md §4.
import type { Approval, Decision, Rules, Verdict } from './types.ts';

export function evaluate(rules: Rules, decisions: Decision[], approvals: Approval[]): Verdict {
  throw new Error('not implemented: evaluate');
}
