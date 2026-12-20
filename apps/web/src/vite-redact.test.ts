import { describe, expect, it } from 'vitest';
import { redactCapabilityTokens } from '../vite.config.ts';

describe('dev proxy log redaction', () => {
  it('redacts invite and coordinator capability tokens', () => {
    expect(redactCapabilityTokens('/api/grants/g1/members/bo/pubkey?invite=SECRET123')).toBe(
      '/api/grants/g1/members/bo/pubkey?invite=REDACTED',
    );
    expect(redactCapabilityTokens('/api/grants/g1/activate?coord=abc-_DEF&x=1')).toBe(
      '/api/grants/g1/activate?coord=REDACTED&x=1',
    );
    expect(redactCapabilityTokens('/api/grants/g1/events?since=3')).toBe('/api/grants/g1/events?since=3');
  });
});
