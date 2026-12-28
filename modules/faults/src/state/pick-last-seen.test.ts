import { expect, test } from 'bun:test';
import { pickLastSeen } from './pick-last-seen.ts';

test.each<[string, Record<string, string | null> | undefined, string | null]>([
  ['null, for a file from before lastSeen, whose last run may have thrown', undefined, null],
  ['null, for a check with no lastSeen entry', { other: '2026-11-17T08:00:00.000Z' }, null],
  ['its lastSeen entry', { tunnel: '2026-11-17T08:00:00.000Z' }, '2026-11-17T08:00:00.000Z'],
  ['null, for a check whose every run threw', { tunnel: null }, null],
])('it gives %s', (_name, lastSeen, expected) => {
  const reported = {
    faults: {},
    lastRun: { tunnel: '2026-11-17T08:02:00.000Z' },
    ...(lastSeen === undefined ? {} : { lastSeen }),
  };

  expect(pickLastSeen(reported, 'tunnel')).toBe(expected);
});

test('it gives null for a check that never ran', () => {
  expect(pickLastSeen({ faults: {}, lastRun: {} }, 'tunnel')).toBeNull();
});
