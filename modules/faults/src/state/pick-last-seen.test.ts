import { expect, test } from 'bun:test';
import { pickLastSeen } from './pick-last-seen.ts';

test.each<[string, Record<string, string | null> | undefined, string | null]>([
  ['the last run, for a check with no lastSeen entry', undefined, '2026-11-17T08:02:00.000Z'],
  [
    'its lastSeen entry, for a check whose last run threw',
    { tunnel: '2026-11-17T08:00:00.000Z' },
    '2026-11-17T08:00:00.000Z',
  ],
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
