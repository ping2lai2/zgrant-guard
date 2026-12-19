import demoRulesJson from '../../../fixtures/demo/rules.json' with { type: 'json' };
import demoDecisionJson from '../../../fixtures/demo/decision.json' with { type: 'json' };
import demoTamperedDecisionJson from '../../../fixtures/demo/decision.tampered.json' with { type: 'json' };
import aliyaKeyJson from '../../../fixtures/demo/aliya.DEMO.key.json' with { type: 'json' };
import borisKeyJson from '../../../fixtures/demo/boris.DEMO.key.json' with { type: 'json' };
import danaKeyJson from '../../../fixtures/demo/dana.DEMO.key.json' with { type: 'json' };
import type { Decision, Hex, Rules } from './core.ts';

export interface DemoKeyFixture {
  warning: string;
  memberId: string;
  secretKey: Hex;
  pubkey: Hex;
}

export const DEMO_RULES = demoRulesJson as Rules;
export const DEMO_DECISION = demoDecisionJson as Decision;
export const DEMO_TAMPERED_DECISION = demoTamperedDecisionJson as Decision;

export const DEMO_KEYS: Record<string, DemoKeyFixture> = {
  [aliyaKeyJson.memberId]: aliyaKeyJson as DemoKeyFixture,
  [borisKeyJson.memberId]: borisKeyJson as DemoKeyFixture,
  [danaKeyJson.memberId]: danaKeyJson as DemoKeyFixture,
};
