import { expect, test } from 'bun:test';
import type { Reported } from '@stu/model';
import { formatSummaryMessages } from './format-summary-messages.ts';

function setupTest() {
  const since = '2026-11-17T08:00:00.000Z';

  return {
    since,
    lead: `SUMMARY you may have missed messages from stu-watch since ${since}. Every fault not listed here has cleared.`,
    buildReported: (count: number): Reported => ({
      faults: Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `disk:f${String(index)}`,
          { check: 'disk', line: 'down', since, owed: null, sendKey: null },
        ]),
      ),
      lastRun: {},
    }),
  };
}

test('it sends one message when nothing is broken', () => {
  const ctx = setupTest();

  expect(formatSummaryMessages(ctx.buildReported(0), ctx.since, [])).toStrictEqual([
    { text: `${ctx.lead} Nothing is broken now.`, faultKeys: [], isTold: false },
  ]);
});

test('it sends one message with no part number for one fault', () => {
  const ctx = setupTest();

  expect(formatSummaryMessages(ctx.buildReported(1), ctx.since, [])).toStrictEqual([
    {
      text: `${ctx.lead} Broken now:\n- disk:f0 (failing since ${ctx.since}): down`,
      faultKeys: ['disk:f0'],
      isTold: false,
    },
  ]);
});

test('it splits 51 faults into two numbered parts', () => {
  const ctx = setupTest();
  const messages = formatSummaryMessages(ctx.buildReported(51), ctx.since, []);

  expect(messages.map((message) => message.text.split('\n').length)).toStrictEqual([51, 2]);
  expect(messages[1]?.text.split('\n')[0]).toBe(`${ctx.lead} Broken now (part 2 of 2):`);
});

test('it puts the faults stu has heard of in parts of their own, ahead of the rest', () => {
  const ctx = setupTest();
  const messages = formatSummaryMessages(ctx.buildReported(3), ctx.since, ['disk:f0', 'disk:f2']);

  expect(messages.map((message) => [message.faultKeys, message.isTold])).toStrictEqual([
    [['disk:f0', 'disk:f2'], true],
    [['disk:f1'], false],
  ]);
});

test('it leaves notices out', () => {
  const ctx = setupTest();

  const reported: Reported = {
    faults: {
      'missed:a': {
        check: 'missed',
        line: 'fired',
        since: ctx.since,
        isNotice: true,
        owed: 'open',
        sendKey: 'stu-watch:n',
      },
    },
    lastRun: {},
  };

  expect(formatSummaryMessages(reported, ctx.since, [])).toStrictEqual([
    { text: `${ctx.lead} Nothing is broken now.`, faultKeys: [], isTold: false },
  ]);
});
