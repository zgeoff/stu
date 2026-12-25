import { expect, test } from 'bun:test';
import { buildMockKindContext } from './build-mock-kind-context.ts';

test('it builds a context for a check that has never seen its source', () => {
  const context = buildMockKindContext();

  expect(context.at.toString()).toBe('2026-11-17T08:00:00Z');
  expect(context.lastSeenAt).toBeNull();
});

test('it applies overrides on top of the defaults', () => {
  const lastSeenAt = Temporal.Instant.from('2026-11-17T07:59:00Z');
  const context = buildMockKindContext({ lastSeenAt });

  expect(context.lastSeenAt).toBe(lastSeenAt);
});
