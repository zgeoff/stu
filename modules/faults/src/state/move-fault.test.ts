import { expect, test } from 'bun:test';
import type { Reported } from '@stu/model';
import { getFaultPhase } from './get-fault-phase.ts';
import type { FaultPhase } from './get-fault-phase.ts';
import { moveFault } from './move-fault.ts';
import type { FaultMove } from './move-fault.ts';

test.each<{ from: FaultPhase; steps: FaultMove['to'][]; move: FaultMove['to']; to: FaultPhase }>([
  { from: 'gone', steps: [], move: 'opening', to: 'opening' },
  { from: 'opening', steps: ['opening'], move: 'open', to: 'open' },
  { from: 'opening', steps: ['opening'], move: 'rekeyed', to: 'opening' },
  { from: 'open', steps: ['opening', 'open'], move: 'clearing', to: 'clearing' },
  { from: 'clearing', steps: ['opening', 'open', 'clearing'], move: 'gone', to: 'gone' },
  { from: 'clearing', steps: ['opening', 'open', 'clearing'], move: 'rekeyed', to: 'clearing' },
])('it moves a fault from $from (reached by $steps) by $move, to $to', (row) => {
  const key = 'tunnel:a:22';

  const moves: Readonly<Record<FaultMove['to'], FaultMove>> = {
    opening: {
      to: 'opening',
      check: 'tunnel',
      line: 'no answer from a:22',
      since: '2026-11-17T08:00:00.000Z',
    },
    open: { to: 'open' },
    clearing: { to: 'clearing' },
    gone: { to: 'gone' },
    dropped: { to: 'dropped' },
    rekeyed: { to: 'rekeyed' },
  };

  const start = row.steps.reduce<Reported>((file, step) => moveFault(file, key, moves[step]), {
    faults: {},
    lastRun: {},
  });

  const moved = moveFault(start, key, moves[row.move]);

  expect(getFaultPhase(moved.faults[key])).toBe(row.to);
});

test.each<[FaultPhase, FaultMove['to'][], FaultMove['to']]>([
  ['gone', [], 'open'],
  ['gone', [], 'clearing'],
  ['gone', [], 'gone'],
  ['gone', [], 'rekeyed'],
  ['opening', ['opening'], 'opening'],
  ['opening', ['opening'], 'clearing'],
  ['opening', ['opening'], 'gone'],
  ['open', ['opening', 'open'], 'opening'],
  ['open', ['opening', 'open'], 'open'],
  ['open', ['opening', 'open'], 'gone'],
  ['open', ['opening', 'open'], 'rekeyed'],
  ['clearing', ['opening', 'open', 'clearing'], 'opening'],
  ['clearing', ['opening', 'open', 'clearing'], 'open'],
  ['clearing', ['opening', 'open', 'clearing'], 'clearing'],
  ['clearing', ['opening', 'open', 'clearing'], 'dropped'],
  ['open', ['opening', 'open'], 'dropped'],
])('it refuses to move a fault from %s (reached by %p) to %s', (from, steps, to) => {
  const key = 'tunnel:a:22';

  const moves: Readonly<Record<FaultMove['to'], FaultMove>> = {
    opening: {
      to: 'opening',
      check: 'tunnel',
      line: 'no answer from a:22',
      since: '2026-11-17T08:00:00.000Z',
    },
    open: { to: 'open' },
    clearing: { to: 'clearing' },
    gone: { to: 'gone' },
    dropped: { to: 'dropped' },
    rekeyed: { to: 'rekeyed' },
  };

  const start = steps.reduce<Reported>((file, step) => moveFault(file, key, moves[step]), {
    faults: {},
    lastRun: {},
  });

  expect(() => moveFault(start, key, moves[to])).toThrow(
    `fault ${key} cannot move from ${from} to ${to}`,
  );
});

test('it gives a rekeyed fault the next send key', () => {
  const key = 'tunnel:a:22';

  const moves: Readonly<Record<FaultMove['to'], FaultMove>> = {
    opening: {
      to: 'opening',
      check: 'tunnel',
      line: 'no answer from a:22',
      since: '2026-11-17T08:00:00.000Z',
    },
    open: { to: 'open' },
    clearing: { to: 'clearing' },
    gone: { to: 'gone' },
    dropped: { to: 'dropped' },
    rekeyed: { to: 'rekeyed' },
  };

  const opening = moveFault({ faults: {}, lastRun: {} }, key, moves.opening);
  const sendKey = opening.faults[key]?.sendKey;
  const rekeyed = moveFault(opening, key, moves.rekeyed);

  expect(rekeyed.faults[key]?.sendKey).toBe(`${String(sendKey)}:2`);
});

test('it gives the notices that one check opens at one time one send key', () => {
  const since = '2026-11-17T08:00:00.000Z';

  const opened = ['agent:a', 'agent:b'].reduce<Reported>(
    (file, key) =>
      moveFault(file, key, { to: 'opening', check: 'agent', line: key, since, isNotice: true }),
    { faults: {}, lastRun: {} },
  );

  expect(opened.faults['agent:a']?.sendKey).toBe(opened.faults['agent:b']?.sendKey ?? null);
});

test('it drops an open notice with no recovery owed', () => {
  const key = 'agent:a';

  const opening = moveFault({ faults: {}, lastRun: {} }, key, {
    to: 'opening',
    check: 'agent',
    line: 'AgentThing started',
    since: '2026-11-17T08:00:00.000Z',
    isNotice: true,
  });

  const dropped = moveFault(moveFault(opening, key, { to: 'open' }), key, { to: 'dropped' });

  expect(dropped.faults).toStrictEqual({});
});

test('it refuses to drop an open fault that owes stu its recovery', () => {
  const key = 'tunnel:a:22';

  const opening = moveFault({ faults: {}, lastRun: {} }, key, {
    to: 'opening',
    check: 'tunnel',
    line: 'no answer from a:22',
    since: '2026-11-17T08:00:00.000Z',
  });

  expect(() => moveFault(moveFault(opening, key, { to: 'open' }), key, { to: 'dropped' })).toThrow(
    `fault ${key} cannot move from open to dropped`,
  );
});

test('it refuses to clear an open notice, which owes stu no recovery', () => {
  const key = 'agent:a';

  const opening = moveFault({ faults: {}, lastRun: {} }, key, {
    to: 'opening',
    check: 'agent',
    line: 'AgentThing started',
    since: '2026-11-17T08:00:00.000Z',
    isNotice: true,
  });

  expect(() => moveFault(moveFault(opening, key, { to: 'open' }), key, { to: 'clearing' })).toThrow(
    `fault ${key} cannot move from notice open to clearing`,
  );
});

test('it gives each batch of the notices that one check opens at one time its own send key', () => {
  const since = '2026-11-17T08:00:00.000Z';

  const opened = [0, 0, 1].reduce<Reported>(
    (file, batch, index) =>
      moveFault(file, `agent:${String(index)}`, {
        to: 'opening',
        check: 'agent',
        line: 'AgentThing started',
        since,
        isNotice: true,
        batch,
      }),
    { faults: {}, lastRun: {} },
  );

  const keys = Object.values(opened.faults).map((fault) => fault.sendKey);

  expect([keys[0] === keys[1], keys[1] === keys[2]]).toStrictEqual([true, false]);
});
