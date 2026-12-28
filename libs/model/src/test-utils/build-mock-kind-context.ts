import type { KindContext } from '../types.ts';

export function buildMockKindContext(overrides: Partial<KindContext> = {}): KindContext {
  return {
    at: Temporal.Instant.from('2026-11-17T08:00:00Z'),
    lastSeenAt: null,
    ...overrides,
  };
}
