import { expect, test } from 'bun:test';
import type { Reported } from '@stu/model';
import type { CheckOutcome } from './pick-changes.ts';
import { pickReportedBlinds } from './pick-reported-blinds.ts';

function setupTest() {
  const blind: CheckOutcome = {
    kind: 'blind',
    check: 'owner',
    cause: { key: 'grafana', reason: 'Grafana answered 503' },
  };

  return {
    blind,
    held: (check: string): Reported => ({
      faults: {
        [`${check}:grafana`]: {
          check,
          line: 'Grafana answered 503',
          since: '2026-11-17T07:59:00.000Z',
          owed: null,
          sendKey: null,
        },
      },
      lastRun: {},
    }),
  };
}

test.each<[string, (ctx: ReturnType<typeof setupTest>) => [CheckOutcome[], Reported], string]>([
  [
    'another check returns the cause on this run',
    (ctx) => [
      [ctx.blind, { kind: 'ran', check: 'heartbeat', faults: [{ key: 'grafana', line: 'down' }] }],
      { faults: {}, lastRun: {} },
    ],
    'blind',
  ],
  [
    'a check that was not due holds the cause open',
    (ctx) => [[ctx.blind], ctx.held('heartbeat')],
    'blind',
  ],
  [
    'no other check reports the cause',
    (ctx) => [[ctx.blind], { faults: {}, lastRun: {} }],
    'threw',
  ],
  [
    'only the blind check itself holds the cause',
    (ctx) => [[ctx.blind], ctx.held('owner')],
    'threw',
  ],
  [
    'a due check holds the cause but no longer returns it',
    (ctx) => [[ctx.blind, { kind: 'ran', check: 'heartbeat', faults: [] }], ctx.held('heartbeat')],
    'threw',
  ],
  [
    'another check marks the cause unseen',
    (ctx) => [
      [
        ctx.blind,
        { kind: 'ran', check: 'heartbeat', faults: [{ key: 'grafana', isUnseen: true }] },
      ],
      { faults: {}, lastRun: {} },
    ],
    'threw',
  ],
])('it keeps a blind run blind only when %s', (_name, build, kind) => {
  const ctx = setupTest();
  const [outcomes, reported] = build(ctx);
  const threw: CheckOutcome = { kind: 'threw', check: 'owner', reason: 'Grafana answered 503' };
  const expected = kind === 'blind' ? ctx.blind : threw;

  expect(pickReportedBlinds(outcomes, reported)[0]).toStrictEqual(expected);
});
