import { expect, test } from 'bun:test';
import type { Reported } from '@stu/model';
import { moveSilence } from './move-silence.ts';

test.each([
  {
    case: 'starts the silence at the first failed send',
    held: undefined,
    sent: 'failed' as const,
    since: '2026-11-17T09:00:00.000Z',
  },
  {
    case: 'keeps the start of the silence over a later failed send',
    held: { since: '2026-11-17T08:00:00.000Z', sendKey: null },
    sent: 'failed' as const,
    since: '2026-11-17T08:00:00.000Z',
  },
  {
    case: 'starts a new silence when atc takes one of several messages',
    held: { since: '2026-11-17T08:00:00.000Z', sendKey: null },
    sent: 'taken' as const,
    since: '2026-11-17T09:00:00.000Z',
  },
])('it $case', (row) => {
  const faults: Reported['faults'] = {
    'tunnel:a:22': {
      check: 'tunnel',
      line: 'a is down',
      since: '2026-11-17T08:00:00.000Z',
      owed: 'open',
      sendKey: 'key-a',
    },
  };

  const next = moveSilence(
    { faults, lastRun: {}, ...(row.held && { silence: row.held }) },
    row.sent,
    '2026-11-17T09:00:00.000Z',
  );

  expect(next).toStrictEqual({
    faults,
    lastRun: {},
    silence: { since: row.since, sendKey: null },
  });
});

test('it ends the silence when atc takes the last message owed', () => {
  const next = moveSilence(
    { faults: {}, lastRun: {}, silence: { since: '2026-11-17T08:00:00.000Z', sendKey: null } },
    'taken',
    '2026-11-17T09:00:00.000Z',
  );

  expect(next).toStrictEqual({ faults: {}, lastRun: {} });
});

test('it keeps a silence that owes a summary when atc takes another message', () => {
  const reported: Reported = {
    faults: {},
    lastRun: {},
    silence: { since: '2026-11-17T08:00:00.000Z', sendKey: 'stu-watch:summary' },
  };

  expect(moveSilence(reported, 'taken', '2026-11-17T09:00:00.000Z')).toStrictEqual(reported);
});
