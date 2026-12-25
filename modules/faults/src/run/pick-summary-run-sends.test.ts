import { expect, test } from 'bun:test';
import type { Reported } from '@stu/model';
import { pickSummaryRunSends } from './pick-summary-run-sends.ts';
import type { RunSend } from './pick-summary-run-sends.ts';

test.each<[string, Reported, RunSend[]]>([
  ['nothing owed', { faults: {}, lastRun: {} }, []],
  [
    'a summary owed',
    {
      faults: {},
      lastRun: {},
      silence: { since: '2026-11-17T08:00:00.000Z', sendKey: 'stu-watch:s' },
    },
    [{ kind: 'summary' }],
  ],
  [
    'a notice owed ahead of the summary',
    {
      faults: {
        'missed:a': {
          check: 'missed',
          line: 'fired',
          since: '2026-11-17T08:00:00.000Z',
          isNotice: true,
          owed: 'open',
          sendKey: 'stu-watch:n',
        },
      },
      lastRun: {},
      silence: { since: '2026-11-17T08:00:00.000Z', sendKey: 'stu-watch:s' },
    },
    [{ kind: 'owed', sendKey: 'stu-watch:n' }, { kind: 'summary' }],
  ],
  [
    'a notice owed and no summary, after atc took it',
    {
      faults: {
        'missed:a': {
          check: 'missed',
          line: 'fired',
          since: '2026-11-17T08:00:00.000Z',
          isNotice: true,
          owed: 'open',
          sendKey: 'stu-watch:n',
        },
        'missed:b': {
          check: 'missed',
          line: 'fired',
          since: '2026-11-17T08:00:00.000Z',
          isNotice: true,
          owed: 'open',
          sendKey: 'stu-watch:n',
        },
      },
      lastRun: {},
    },
    [{ kind: 'owed', sendKey: 'stu-watch:n' }],
  ],
])('it picks the sends after a long silence with %s', (_name, reported, sends) => {
  expect(pickSummaryRunSends(reported)).toStrictEqual(sends);
});
