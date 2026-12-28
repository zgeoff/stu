import { expect, test } from 'bun:test';
import type {
  CheckConfig,
  Fault,
  KindTable,
  Notifier,
  OwedMessage,
  Reported,
  SendOutcome,
} from '@stu/model';
import { REPORTED_SCHEMA } from '@stu/model';
import { z } from 'zod';
import { runWatch } from './run-watch.ts';
import { buildStubNotifier } from './test-utils/build-stub-notifier.ts';
import { makeStubKind } from './test-utils/make-stub-kind.ts';

function setupTest() {
  const empty: Reported = { faults: {}, lastRun: {} };
  const file = { state: empty, saves: 0 };

  return {
    file,
    notifier: buildStubNotifier([{ kind: 'sent' }]),
    runAt: (at: string, checks: readonly CheckConfig[], kinds: KindTable, notifier: Notifier) =>
      runWatch({
        checks,
        isEveryCheckListed: true,
        kinds,
        state: file.state,
        at: Temporal.Instant.from(at),
        notifier,
        writeReported: (next) => {
          file.state = next;
          file.saves += 1;

          return Promise.resolve();
        },
      }),
  };
}

test('it sends stu one FAULT message when a check goes from passing to failing', async () => {
  const ctx = setupTest();
  const kinds = { disk: makeStubKind([[], [{ key: '/home', line: '/home is 95% full' }]]) };
  const checks = [{ id: 'disk-main', kind: 'disk' }];

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent).toStrictEqual([
    {
      text: 'FAULT disk-main:/home: /home is 95% full',
      idempotencyKey: expect.stringMatching(/^stu-watch:[0-9a-f]{32}$/u),
    },
  ]);
});

test('it sends one FAULT message with the first line when a check yields the same key twice', async () => {
  const ctx = setupTest();

  const kinds = {
    disk: makeStubKind([
      [
        { key: '/home', line: '/home is 95% full' },
        { key: '/home', line: '/home is 96% full' },
      ],
    ]),
  };

  const checks = [{ id: 'disk-main', kind: 'disk' }];

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent).toStrictEqual([
    {
      text: 'FAULT disk-main:/home: /home is 95% full',
      idempotencyKey: expect.stringMatching(/^stu-watch:[0-9a-f]{32}$/u),
    },
  ]);
});

test('it keeps an open fault its check cannot see, and sends its recovery once the check sees it gone', async () => {
  const ctx = setupTest();
  const checks = [{ id: 'sessions', kind: 'stuck' }];

  const kinds = {
    stuck: makeStubKind([
      [{ key: 's1', line: 's1 is stuck' }],
      [{ key: 's1', isUnseen: true }],
      [],
    ]),
  };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  const sentWhileUnseen = ctx.notifier.sent.map((message) => message.text);

  await ctx.runAt('2026-11-17T08:02:00Z', checks, kinds, ctx.notifier);

  expect(sentWhileUnseen).toStrictEqual(['FAULT sessions:s1: s1 is stuck']);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT sessions:s1: s1 is stuck',
    'RECOVERED sessions:s1 (failing since 2026-11-17T08:00:00.000Z): s1 is stuck',
  ]);
});

test('it opens nothing for a fault its check cannot see', async () => {
  const ctx = setupTest();
  const kinds = { stuck: makeStubKind([[{ key: 's1', isUnseen: true }]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'sessions', kind: 'stuck' }], kinds, ctx.notifier);

  expect(ctx.notifier.sent).toStrictEqual([]);
});

test('it sends stu one RECOVERED message when the failing check passes again', async () => {
  const ctx = setupTest();
  const kinds = { disk: makeStubKind([[{ key: '/home', line: '/home is 95% full' }], []]) };
  const checks = [{ id: 'disk-main', kind: 'disk' }];

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent).toStrictEqual([
    {
      text: 'FAULT disk-main:/home: /home is 95% full',
      idempotencyKey: expect.stringMatching(/^stu-watch:[0-9a-f]{32}$/u),
    },
    {
      text: 'RECOVERED disk-main:/home (failing since 2026-11-17T08:00:00.000Z): /home is 95% full',
      idempotencyKey: expect.stringMatching(/^stu-watch:[0-9a-f]{32}$/u),
    },
  ]);
});

test('it sends the recovery under a key of its own, not the open message key', async () => {
  const ctx = setupTest();
  const kinds = { disk: makeStubKind([[{ key: '/home', line: '/home is 95% full' }], []]) };
  const checks = [{ id: 'disk-main', kind: 'disk' }];

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  const [open, recovery] = ctx.notifier.sent;

  expect(recovery?.idempotencyKey).not.toBe(open?.idempotencyKey);
});

test('it keeps no send key for a fault whose open atc took', async () => {
  const ctx = setupTest();
  const kinds = { disk: makeStubKind([[{ key: '/home', line: '/home is 95% full' }]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'disk-main', kind: 'disk' }], kinds, ctx.notifier);

  expect(ctx.file.state.faults['disk-main:/home']?.sendKey).toBeNull();
});

test('it sends one message over 5 runs of a fault that stays failing', async () => {
  const ctx = setupTest();
  const fault = { key: '/home', line: '/home is 95% full' };
  const kinds = { disk: makeStubKind([[fault], [fault], [fault], [fault], [fault]]) };
  const checks = [{ id: 'disk-main', kind: 'disk' }];

  for (const minute of ['00', '01', '02', '03', '04']) {
    await ctx.runAt(`2026-11-17T08:${minute}:00Z`, checks, kinds, ctx.notifier);
  }

  expect(ctx.notifier.sent).toHaveLength(1);
});

test('it sends nothing and saves only lastRun on a run where nothing changed', async () => {
  const ctx = setupTest();
  const fault = { key: '/home', line: '/home is 95% full' };
  const checks = [{ id: 'disk-main', kind: 'disk' }];
  const kinds = { disk: makeStubKind([[fault], [fault]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);

  const before = ctx.file.state;

  const result = await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  expect(result.sent).toBe(0);
  expect(ctx.notifier.sent).toHaveLength(1);

  expect(ctx.file.state).toStrictEqual({
    faults: before.faults,
    lastRun: { 'disk-main': '2026-11-17T08:01:00.000Z' },
    lastSeen: { 'disk-main': '2026-11-17T08:01:00.000Z' },
  });
});

test('it writes nothing on a run with no due check and nothing owed', async () => {
  const ctx = setupTest();
  const checks = [{ id: 'disk-main', kind: 'disk', everyMin: 15 }];
  const kinds = { disk: makeStubKind([[]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);

  const saves = ctx.file.saves;

  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  expect(ctx.file.saves).toBe(saves);
});

test('it resends a failed send once on the next run under the same idempotency key', async () => {
  const ctx = setupTest();

  const notifier = buildStubNotifier([
    { kind: 'failed', reason: 'atc unreachable' },
    { kind: 'sent' },
  ]);

  const fault = { key: '/home', line: '/home is 95% full' };
  const checks = [{ id: 'disk-main', kind: 'disk' }];
  const kinds = { disk: makeStubKind([[fault], [fault], [fault]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:02:00Z', checks, kinds, notifier);

  const message = {
    text: 'FAULT disk-main:/home: /home is 95% full',
    idempotencyKey: expect.stringMatching(/^stu-watch:[0-9a-f]{32}$/u),
  };

  expect(notifier.sent).toStrictEqual([message, message]);
  expect(notifier.sent[1]).toStrictEqual(notifier.sent[0]);
});

test('it keeps a failed send owed in the file', async () => {
  const ctx = setupTest();
  const notifier = buildStubNotifier([{ kind: 'failed', reason: 'atc unreachable' }]);
  const checks = [{ id: 'disk-main', kind: 'disk' }];
  const kinds = { disk: makeStubKind([[{ key: '/home', line: '/home is 95% full' }]]) };

  const result = await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);

  expect(result.failures).toStrictEqual([{ key: 'disk-main:/home', reason: 'atc unreachable' }]);
  expect(ctx.file.state.faults['disk-main:/home']?.owed).toBe('open');
});

test('it opens one cannot-run fault for a check that throws, and clears none of its faults', async () => {
  const ctx = setupTest();
  const fault = { key: '/home', line: '/home is 95% full' };
  const checks = [{ id: 'disk-main', kind: 'disk' }];
  const kinds = { disk: makeStubKind([[fault], new Error('df: not found')]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT disk-main:/home: /home is 95% full',
    'FAULT disk-main: cannot run: df: not found',
  ]);
});

test('it sends nothing on a second run that throws while the cannot-run fault is held', async () => {
  const ctx = setupTest();
  const checks = [{ id: 'disk-main', kind: 'disk' }];
  const kinds = { disk: makeStubKind([new Error('df: not found'), new Error('df: not found')]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);

  const result = await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  expect(result).toStrictEqual({ state: expect.any(Object), sent: 0, failures: [] });

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT disk-main: cannot run: df: not found',
  ]);

  expect(ctx.file.state.faults['disk-main']?.since).toBe('2026-11-17T08:00:00.000Z');
});

test('it cuts the reason of a check that throws to its first line, at 200 characters', async () => {
  const ctx = setupTest();
  const reason = `${'x'.repeat(300)}\n    at readDiskUsage (create-host-linux.ts:12:3)`;
  const kinds = { disk: makeStubKind([new Error(reason)]) };

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'disk-main', kind: 'disk' }], kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    `FAULT disk-main: cannot run: ${'x'.repeat(200)}`,
  ]);
});

test('it names the field and the cause when a check throws a schema error', async () => {
  const ctx = setupTest();
  const parsed = z.object({ host: z.string(), port: z.number() }).safeParse({ host: 'a' });
  const kinds = { tcp: makeStubKind([parsed.error ?? new Error('parsed')]) };

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'tunnel', kind: 'tcp' }], kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel: cannot run: port: Invalid input: expected number, received undefined',
  ]);
});

test('it clears the cannot-run fault on the check next good run', async () => {
  const ctx = setupTest();
  const fault = { key: '/home', line: '/home is 95% full' };
  const checks = [{ id: 'disk-main', kind: 'disk' }];
  const kinds = { disk: makeStubKind([[fault], new Error('df: not found'), [fault]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:02:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT disk-main:/home: /home is 95% full',
    'FAULT disk-main: cannot run: df: not found',
    'RECOVERED disk-main (failing since 2026-11-17T08:01:00.000Z): cannot run: df: not found',
  ]);
});

test('it opens a cannot-run fault for a check whose kind is not in the table', async () => {
  const ctx = setupTest();

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'web', kind: 'htp' }], {}, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT web: cannot run: no kind named htp',
  ]);
});

test('it opens a cannot-run fault for a check whose kind names a member every object inherits', async () => {
  const ctx = setupTest();

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'web', kind: 'toString' }], {}, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT web: cannot run: no kind named toString',
  ]);
});

test('it runs a check whose id names a member every object inherits', async () => {
  const ctx = setupTest();
  const kind = makeStubKind([[]]);

  await ctx.runAt(
    '2026-11-17T08:00:00Z',
    [{ id: 'constructor', kind: 'disk', everyMin: 15 }],
    { disk: kind },
    ctx.notifier,
  );

  expect(kind).toHaveBeenCalledTimes(1);
});

test('it opens a cannot-run fault keyed by a check id that names a member every object inherits', async () => {
  const ctx = setupTest();

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'constructor', kind: 'htp' }], {}, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT constructor: cannot run: no kind named htp',
  ]);
});

test('it runs a check with everyMin 15 once over 15 one-minute runs', async () => {
  const ctx = setupTest();
  const kind = makeStubKind([[]]);
  const checks = [{ id: 'disk-main', kind: 'disk', everyMin: 15 }];

  for (let minute = 0; minute < 15; minute += 1) {
    await ctx.runAt(
      `2026-11-17T08:${String(minute).padStart(2, '0')}:00Z`,
      checks,
      { disk: kind },
      ctx.notifier,
    );
  }

  expect(kind).toHaveBeenCalledTimes(1);
});

test('it runs a check with everyMin 15 again on a timer that fires 3 seconds early', async () => {
  const ctx = setupTest();
  const kind = makeStubKind([[], []]);
  const checks = [{ id: 'disk-main', kind: 'disk', everyMin: 15 }];

  await ctx.runAt('2026-11-17T08:00:00Z', checks, { disk: kind }, ctx.notifier);
  await ctx.runAt('2026-11-17T08:14:57Z', checks, { disk: kind }, ctx.notifier);

  expect(kind).toHaveBeenCalledTimes(2);
});

test('it runs a check with everyMin 15 again when its last run is later than now', async () => {
  const ctx = setupTest();
  const kind = makeStubKind([[], []]);
  const checks = [{ id: 'disk-main', kind: 'disk', everyMin: 15 }];

  await ctx.runAt('2026-11-17T16:00:00Z', checks, { disk: kind }, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, { disk: kind }, ctx.notifier);

  expect(kind).toHaveBeenCalledTimes(2);

  expect(ctx.file.state).toStrictEqual({
    faults: {},
    lastRun: { 'disk-main': '2026-11-17T08:01:00.000Z' },
    lastSeen: { 'disk-main': '2026-11-17T08:01:00.000Z' },
  });
});

test('it clears no fault of a check that was not due', async () => {
  const ctx = setupTest();
  const checks = [{ id: 'disk-main', kind: 'disk', everyMin: 15 }];
  const kinds = { disk: makeStubKind([[{ key: '/home', line: '/home is 95% full' }]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent).toHaveLength(1);
});

test('it sends one recovery for each fault stu holds open for a check dropped from the config', async () => {
  const ctx = setupTest();

  const kinds = {
    disk: makeStubKind([
      [
        { key: '/home', line: '/home is 95% full' },
        { key: '/var', line: '/var is 97% full' },
      ],
    ]),
    tcp: makeStubKind([[], []]),
  };

  const tunnel = { id: 'tunnel', kind: 'tcp' };

  await ctx.runAt(
    '2026-11-17T08:00:00Z',
    [{ id: 'disk-main', kind: 'disk' }, tunnel],
    kinds,
    ctx.notifier,
  );

  await ctx.runAt('2026-11-17T08:01:00Z', [tunnel], kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT disk-main:/home: /home is 95% full',
    'FAULT disk-main:/var: /var is 97% full',
    'RECOVERED disk-main:/home (failing since 2026-11-17T08:00:00.000Z): /home is 95% full',
    'RECOVERED disk-main:/var (failing since 2026-11-17T08:00:00.000Z): /var is 97% full',
  ]);

  expect(ctx.file.state).toStrictEqual({
    faults: {},
    lastRun: { tunnel: '2026-11-17T08:01:00.000Z' },
    lastSeen: { tunnel: '2026-11-17T08:01:00.000Z' },
  });
});

test('it saves a new send key before the send that uses it when atc answers rekey', async () => {
  const ctx = setupTest();
  const keysOnFile: (string | null | undefined)[] = [];
  const answers: SendOutcome[] = [{ kind: 'rekey', reason: 'outcome_unknown' }, { kind: 'sent' }];
  const sent: OwedMessage[] = [];

  const notifier: Notifier = {
    send: (message) => {
      sent.push(message);
      keysOnFile.push(ctx.file.state.faults['tunnel:a:22']?.sendKey);

      return Promise.resolve(answers.shift() ?? { kind: 'sent' });
    },
  };

  const kinds = { tcp: makeStubKind([[{ key: 'a:22', line: 'no answer from a:22' }]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'tunnel', kind: 'tcp' }], kinds, notifier);

  const [first, second] = sent;

  expect(keysOnFile).toStrictEqual([first?.idempotencyKey, `${first?.idempotencyKey}:2`]);
  expect(second?.idempotencyKey).toBe(`${first?.idempotencyKey}:2`);
});

test('it saves the third key and keeps the send owed when atc answers rekey twice in a row', async () => {
  const ctx = setupTest();

  const notifier = buildStubNotifier([
    { kind: 'rekey', reason: 'outcome_unknown' },
    { kind: 'rekey', reason: 'idempotency_conflict' },
  ]);

  const kinds = { tcp: makeStubKind([[{ key: 'a:22', line: 'no answer from a:22' }]]) };

  const result = await ctx.runAt(
    '2026-11-17T08:00:00Z',
    [{ id: 'tunnel', kind: 'tcp' }],
    kinds,
    notifier,
  );

  const firstKey = notifier.sent[0]?.idempotencyKey;

  expect(firstKey).toMatch(/^stu-watch:[0-9a-f]{32}$/u);
  expect(notifier.sent).toHaveLength(2);
  expect(notifier.sent[1]?.idempotencyKey).toBe(`${String(firstKey)}:2`);
  expect(ctx.file.state.faults['tunnel:a:22']?.sendKey).toBe(`${String(firstKey)}:3`);
  expect(result.failures).toStrictEqual([{ key: 'tunnel:a:22', reason: 'idempotency_conflict' }]);
});

test('it keeps owing an open whose send failed when the fault clears, then sends the open and the recovery', async () => {
  const ctx = setupTest();
  const notifier = buildStubNotifier([{ kind: 'failed', reason: 'reply lost' }, { kind: 'sent' }]);
  const checks = [{ id: 'tunnel', kind: 'tcp' }];
  const kinds = { tcp: makeStubKind([[{ key: 'a:22', line: 'no answer from a:22' }], []]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, notifier);

  expect(notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
    'FAULT tunnel:a:22: no answer from a:22',
    'RECOVERED tunnel:a:22 (failing since 2026-11-17T08:00:00.000Z): no answer from a:22',
  ]);
});

test('it resends an owed recovery before it opens the fault that came back, under a new since', async () => {
  const ctx = setupTest();

  const notifier = buildStubNotifier([
    { kind: 'sent' },
    { kind: 'failed', reason: 'reply lost' },
    { kind: 'sent' },
  ]);

  const fault = { key: 'a:22', line: 'no answer from a:22' };
  const checks = [{ id: 'tunnel', kind: 'tcp' }];
  const kinds = { tcp: makeStubKind([[fault], [], [fault]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:02:00Z', checks, kinds, notifier);

  const [open, recovery, recoveryResend, reopen] = notifier.sent;

  expect(notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
    'RECOVERED tunnel:a:22 (failing since 2026-11-17T08:00:00.000Z): no answer from a:22',
    'RECOVERED tunnel:a:22 (failing since 2026-11-17T08:00:00.000Z): no answer from a:22',
    'FAULT tunnel:a:22: no answer from a:22',
  ]);

  expect(recoveryResend).toStrictEqual(recovery);
  expect(reopen?.idempotencyKey).not.toBe(open?.idempotencyKey);
});

test('it sends the summary it first tried, then what changed since, after days of failed sends', async () => {
  const ctx = setupTest();

  const notifier = buildStubNotifier([
    { kind: 'failed', reason: 'no_such_session' },
    { kind: 'failed', reason: 'no_such_session' },
    { kind: 'failed', reason: 'no_such_session' },
    { kind: 'failed', reason: 'no_such_session' },
    { kind: 'sent' },
  ]);

  const disk = { key: '/home', line: '/home is 95% full' };
  const checks = [{ id: 'pc', kind: 'pc' }];

  const kinds = {
    pc: makeStubKind([
      [disk, { key: 's1', line: 's1 is dead' }],
      [disk, { key: 's2', line: 's2 is dead' }],
      [disk],
      [disk],
      [disk, { key: 's3', line: 's3 is dead' }],
    ]),
  };

  await ctx.runAt('2026-11-01T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-03T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-05T08:00:00Z', checks, kinds, notifier);

  const failedSends = notifier.sent.length;

  await ctx.runAt('2026-11-05T08:01:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-05T08:02:00Z', checks, kinds, notifier);

  expect(notifier.sent.slice(failedSends).map((message) => message.text)).toStrictEqual([
    'SUMMARY you may have missed messages from stu-watch since 2026-11-01T08:00:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-03T08:00:00.000Z. A fault you heard of before its start time here had cleared and come back. Broken then:\n- pc:/home (failing since 2026-11-01T08:00:00.000Z): /home is 95% full\n- pc:s2 (failing since 2026-11-03T08:00:00.000Z): s2 is dead',
    'RECOVERED pc:s2 (failing since 2026-11-03T08:00:00.000Z): s2 is dead',
    'FAULT pc:s3: s3 is dead',
  ]);

  expect(ctx.file.state.silence).toBeUndefined();
});

test('it says that nothing was broken when every fault of a long silence came and went', async () => {
  const ctx = setupTest();
  const notifier = buildStubNotifier([{ kind: 'failed', reason: 'reply lost' }, { kind: 'sent' }]);
  const checks = [{ id: 'tunnel', kind: 'tcp' }];
  const kinds = { tcp: makeStubKind([[{ key: 'a:22', line: 'no answer from a:22' }], [], []]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T10:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T10:01:00Z', checks, kinds, notifier);

  expect(notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:00:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-17T10:00:00.000Z. Nothing was broken then.',
  ]);

  expect(ctx.file.state).toStrictEqual({
    faults: {},
    lastRun: { tunnel: '2026-11-17T10:01:00.000Z' },
    lastSeen: { tunnel: '2026-11-17T10:01:00.000Z' },
  });
});

test('it counts the hour from the first failed send while the watcher keeps running', async () => {
  const ctx = setupTest();

  const notifier = buildStubNotifier([
    { kind: 'failed', reason: 'atc unreachable' },
    { kind: 'failed', reason: 'atc unreachable' },
    { kind: 'sent' },
  ]);

  const checks = [{ id: 'disk-main', kind: 'disk' }];

  const kinds = {
    disk: makeStubKind([
      [{ key: '/home', line: '/home is 91% full' }],
      [{ key: '/home', line: '/home is 95% full' }],
      [{ key: '/home', line: '/home is 100% full' }],
    ]),
  };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:40:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:20:00Z', checks, kinds, notifier);

  expect(notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT disk-main:/home: /home is 91% full',
    'FAULT disk-main:/home: /home is 91% full',
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:00:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-17T09:20:00.000Z. A fault you heard of before its start time here had cleared and come back. Broken then:\n- disk-main:/home (failing since 2026-11-17T08:00:00.000Z): /home is 100% full',
  ]);
});

test('it lists an open fault its check cannot see in the summary', async () => {
  const ctx = setupTest();

  const notifier = buildStubNotifier([
    { kind: 'sent' },
    { kind: 'failed', reason: 'atc unreachable' },
    { kind: 'sent' },
  ]);

  const checks = [{ id: 'sessions', kind: 'stuck' }];

  const kinds = {
    stuck: makeStubKind([
      [{ key: 's1', line: 's1 is stuck' }],
      [
        { key: 's1', isUnseen: true },
        { key: 's2', line: 's2 is stuck' },
      ],
      [{ key: 's1', isUnseen: true }],
    ]),
  };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:01:00Z', checks, kinds, notifier);

  expect(notifier.sent.at(-1)?.text).toBe(
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:01:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-17T09:01:00.000Z. A fault you heard of before its start time here had cleared and come back. Broken then:\n- sessions:s1 (failing since 2026-11-17T08:00:00.000Z): s1 is stuck',
  );
});

test('it still owes the summary after the clock steps back under the hour', async () => {
  const ctx = setupTest();

  const notifier = buildStubNotifier([
    { kind: 'sent' },
    { kind: 'failed', reason: 'atc unreachable' },
    { kind: 'failed', reason: 'atc unreachable' },
    { kind: 'sent' },
  ]);

  const checks = [{ id: 'tunnel', kind: 'tcp' }];
  const other = { key: 'b:22', line: 'no answer from b:22' };
  const kinds = { tcp: makeStubKind([[{ key: 'a:22', line: 'a is down' }], [], [], [other]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:01:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:00:00Z', checks, kinds, notifier);

  expect(notifier.sent.at(-1)?.text).toBe(
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:01:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-17T09:00:00.000Z. A fault you heard of before its start time here had cleared and come back. Broken then:\n- tunnel:b:22 (failing since 2026-11-17T09:00:00.000Z): no answer from b:22',
  );
});

test('it sends each summary under a key of its own when a slow check never ran between them', async () => {
  const ctx = setupTest();
  const fault = { key: 'a:22', line: 'a is down' };

  const checks = [
    { id: 'tunnel', kind: 'tcp' },
    { id: 'daily', kind: 'disk', everyMin: 85 },
  ];

  const kinds = { tcp: makeStubKind([[fault], [], [fault], []]), disk: makeStubKind([[], []]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T09:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T09:01:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T10:30:00Z', checks, kinds, ctx.notifier);

  const [, first, , second] = ctx.notifier.sent;

  expect([first, second].map((message) => message?.text.split(' ')[0])).toStrictEqual([
    'SUMMARY',
    'SUMMARY',
  ]);

  expect(second?.idempotencyKey).not.toBe(first?.idempotencyKey);
});

test('it sends one summary when the watcher itself stopped for an hour and the faults changed', async () => {
  const ctx = setupTest();
  const checks = [{ id: 'tunnel', kind: 'tcp', everyMin: 5 }];

  const kinds = {
    tcp: makeStubKind([
      [
        { key: 'a:22', line: 'no answer from a:22' },
        { key: 'b:22', line: 'no answer from b:22' },
      ],
      [{ key: 'c:22', line: 'no answer from c:22' }],
    ]),
  };

  await ctx.runAt('2026-11-17T06:58:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
    'FAULT tunnel:b:22: no answer from b:22',
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T06:58:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-17T08:00:00.000Z. A fault you heard of before its start time here had cleared and come back. Broken then:\n- tunnel:c:22 (failing since 2026-11-17T08:00:00.000Z): no answer from c:22',
  ]);
});

test('it sends nothing when the watcher itself stopped for days and nothing changed', async () => {
  const ctx = setupTest();
  const fault = { key: 'a:22', line: 'no answer from a:22' };
  const checks = [{ id: 'tunnel', kind: 'tcp' }];
  const kinds = { tcp: makeStubKind([[fault], [fault]]) };

  await ctx.runAt('2026-11-01T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
  ]);
});

test('it sends one summary for a file whose owed messages carry no silence', async () => {
  const ctx = setupTest();
  const since = '2026-11-01T08:00:00.000Z';

  ctx.file.state = {
    faults: {
      'tunnel:a:22': { check: 'tunnel', line: 'a is down', since, owed: 'open', sendKey: 'key-a' },
      'tunnel:b:22': { check: 'tunnel', line: 'b is down', since, owed: 'clear', sendKey: 'key-b' },
    },
    lastRun: { tunnel: '2026-11-17T07:59:00.000Z' },
  };

  const kinds = { tcp: makeStubKind([[{ key: 'a:22', line: 'a is down' }]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'tunnel', kind: 'tcp' }], kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    `SUMMARY you may have missed messages from stu-watch since ${since}. Every fault that no part of this summary lists had cleared by 2026-11-17T08:00:00.000Z. A fault you heard of before its start time here had cleared and come back. Broken then:\n- tunnel:a:22 (failing since ${since}): a is down`,
  ]);
});

test('it sends the summary again under the next key when atc will never run its key', async () => {
  const ctx = setupTest();

  const notifier = buildStubNotifier([
    { kind: 'failed', reason: 'reply lost' },
    { kind: 'rekey', reason: 'idempotency_conflict' },
    { kind: 'sent' },
  ]);

  const fault = { key: 'a:22', line: 'no answer from a:22' };
  const checks = [{ id: 'tunnel', kind: 'tcp' }];
  const kinds = { tcp: makeStubKind([[fault], [fault]]) };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:00:00Z', checks, kinds, notifier);

  const [, first, second] = notifier.sent;

  expect(second).toStrictEqual({
    text: String(first?.text),
    idempotencyKey: `${String(first?.idempotencyKey)}:2`,
  });
});

test('it sends stu one NOTICE message for the notices a check opens in one run, and nothing while it keeps them', async () => {
  const ctx = setupTest();
  const first = { key: 'a', line: 'AgentThing started', isNotice: true as const };
  const second = { key: 'b', line: 'OtherThing started', isNotice: true as const };

  const kinds = {
    agent: makeStubKind([
      [first, second],
      [first, second],
    ]),
  };

  const checks = [{ id: 'agent', kind: 'agent' }];

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'NOTICE agent, 2 of them:\n- AgentThing started\n- OtherThing started',
  ]);
});

test('it sends no recovery when a check stops returning a notice that stu has heard', async () => {
  const ctx = setupTest();
  const notice = { key: 'a', line: 'AgentThing started', isNotice: true as const };
  const kinds = { agent: makeStubKind([[notice], []]) };
  const checks = [{ id: 'agent', kind: 'agent' }];

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'NOTICE agent: AgentThing started',
  ]);

  expect(ctx.file.state.faults).toStrictEqual({});
});

test('it resends an unsent NOTICE under its key after the check stops returning it', async () => {
  const ctx = setupTest();
  const notice = { key: 'a', line: 'AgentThing started', isNotice: true as const };
  const kinds = { agent: makeStubKind([[notice], []]) };
  const checks = [{ id: 'agent', kind: 'agent' }];
  const notifier = buildStubNotifier([{ kind: 'failed', reason: 'atc down' }, { kind: 'sent' }]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, notifier);

  const [failed, resent] = notifier.sent;

  expect(resent).toStrictEqual(failed);
  expect(ctx.file.state.faults).toStrictEqual({});
});

test('it moves every notice of a send to the next key when atc answers rekey', async () => {
  const ctx = setupTest();

  const kinds = {
    agent: makeStubKind([
      [
        { key: 'a', line: 'AgentThing started', isNotice: true },
        { key: 'b', line: 'OtherThing started', isNotice: true },
      ],
    ]),
  };

  const notifier = buildStubNotifier([
    { kind: 'rekey', reason: 'outcome_unknown' },
    { kind: 'sent' },
  ]);

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'agent', kind: 'agent' }], kinds, notifier);

  const [first, second] = notifier.sent;

  expect(second?.text).toBe(first?.text);
  expect(second?.idempotencyKey).toBe(`${String(first?.idempotencyKey)}:2`);

  expect(Object.values(ctx.file.state.faults).map((fault) => fault.owed)).toStrictEqual([
    null,
    null,
  ]);
});

test('it keeps every notice of a send owed under the next key when the send after a rekey fails', async () => {
  const ctx = setupTest();

  const kinds = {
    agent: makeStubKind([
      [
        { key: 'a', line: 'AgentThing started', isNotice: true },
        { key: 'b', line: 'OtherThing started', isNotice: true },
      ],
    ]),
  };

  const notifier = buildStubNotifier([
    { kind: 'rekey', reason: 'outcome_unknown' },
    { kind: 'failed', reason: 'atc down' },
  ]);

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'agent', kind: 'agent' }], kinds, notifier);

  const [first] = notifier.sent;

  expect(
    Object.values(ctx.file.state.faults).map((fault) => [fault.owed, fault.sendKey]),
  ).toStrictEqual([
    ['open', `${String(first?.idempotencyKey)}:2`],
    ['open', `${String(first?.idempotencyKey)}:2`],
  ]);
});

test('it splits the notices a check opens in one run into messages of at most 50', async () => {
  const ctx = setupTest();

  const notices = Array.from({ length: 51 }, (_, index) => ({
    key: `n${String(index)}`,
    line: `Thing${String(index)} fired and cleared`,
    isNotice: true as const,
  }));

  const kinds = { missed: makeStubKind([notices]) };
  const notifier = buildStubNotifier([{ kind: 'sent' }, { kind: 'sent' }]);

  await ctx.runAt('2026-11-17T08:00:00Z', [{ id: 'missed', kind: 'missed' }], kinds, notifier);

  expect(notifier.sent.map((message) => message.text.split('\n')[0])).toStrictEqual([
    'NOTICE missed, 50 of them:',
    'NOTICE missed: Thing50 fired and cleared',
  ]);

  expect(new Set(notifier.sent.map((message) => message.idempotencyKey)).size).toBe(2);
});

test.each([
  [
    'a notice',
    { key: 'big', line: 'x'.repeat(2_000_000), isNotice: true as const },
    'NOTICE missed: ',
  ],
  ['a fault', { key: 'big', line: 'x'.repeat(2_000_000) }, 'FAULT missed:big: '],
])(
  "it cuts a line over atc's request limit in %s to a size atc takes",
  async (_name, fault, start) => {
    const ctx = setupTest();
    const kinds = { missed: makeStubKind([[fault]]) };

    await ctx.runAt(
      '2026-11-17T08:00:00Z',
      [{ id: 'missed', kind: 'missed' }],
      kinds,
      ctx.notifier,
    );

    expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
      `${start}${'x'.repeat(4000)} [cut]`,
    ]);
  },
);

test.each([
  ['control characters', '\u0001'],
  ['lone surrogates', '\uD800'],
])('it sends a batch of notices full of %s in one request atc takes', async (_name, character) => {
  const ctx = setupTest();

  const notices = Array.from({ length: 50 }, (_, index) => ({
    key: `n${String(index)}`,
    line: character.repeat(6000),
    isNotice: true as const,
  }));

  await ctx.runAt(
    '2026-11-17T08:00:00Z',
    [{ id: 'missed', kind: 'missed' }],
    { missed: makeStubKind([notices]) },
    ctx.notifier,
  );

  const bytes = ctx.notifier.sent.map(
    (message) => new TextEncoder().encode(JSON.stringify(message)).length,
  );

  expect(bytes).toHaveLength(1);
  expect(bytes[0]).toBeLessThan(1_048_576);
});

test('it sends the summary of a long silence in parts that each fit a request atc takes', async () => {
  const ctx = setupTest();

  const faults = Array.from({ length: 120 }, (_, index) => ({
    key: `f${String(index)}`,
    line: '\u0001'.repeat(6000),
  }));

  const kinds = { disk: makeStubKind([faults]) };
  const checks = [{ id: 'disk', kind: 'disk' }];
  const notifier = buildStubNotifier([{ kind: 'failed', reason: 'atc down' }]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);

  const summary = buildStubNotifier([{ kind: 'sent' }]);

  await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, summary);

  const bytes = summary.sent.map(
    (message) => new TextEncoder().encode(JSON.stringify(message)).length,
  );

  expect(summary.sent.map((message) => message.text.split('\n')[0])).toStrictEqual([
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:00:00.000Z. More of this summary follows. A fault you heard of before its start time here had cleared and come back. Broken at 2026-11-17T09:30:00.000Z:',
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:00:00.000Z. More of this summary follows. A fault you heard of before its start time here had cleared and come back. Broken at 2026-11-17T09:30:00.000Z:',
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:00:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-17T09:30:00.000Z. A fault you heard of before its start time here had cleared and come back. Broken then:',
  ]);

  expect(new Set(summary.sent.map((message) => message.idempotencyKey)).size).toBe(3);
  expect(bytes.every((size) => size < 1_048_576)).toBeTrue();
  expect(ctx.file.state.silence).toBeUndefined();
});

test('it lists each fault once when a fault clears while the summary goes out one part a run', async () => {
  const ctx = setupTest();
  const down = { kind: 'failed', reason: 'atc down' } as const;

  const faults = Array.from({ length: 51 }, (_, index) => ({
    key: `f${String(index)}`,
    line: 'down',
  }));

  const kinds = { disk: makeStubKind([faults, faults, faults.slice(1), faults.slice(1)]) };
  const checks = [{ id: 'disk', kind: 'disk' }];
  const second = buildStubNotifier([{ kind: 'sent' }, down]);
  const third = buildStubNotifier([{ kind: 'sent' }, down]);
  const fourth = buildStubNotifier([{ kind: 'sent' }]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, buildStubNotifier([down]));
  await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, second);
  await ctx.runAt('2026-11-17T09:31:00Z', checks, kinds, third);
  await ctx.runAt('2026-11-17T09:32:00Z', checks, kinds, fourth);

  const taken = [second.sent[0], third.sent[0], ...fourth.sent].map((message) => message?.text);
  const listed = taken.flatMap((text) => text?.match(/(?<=^- )disk:f\d+/gmu) ?? []);

  expect(listed).toStrictEqual(faults.map((fault) => `disk:${fault.key}`));

  expect(taken.slice(1)).toStrictEqual([
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:00:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-17T09:30:00.000Z. A fault you heard of before its start time here had cleared and come back. Broken then:\n- disk:f50 (failing since 2026-11-17T08:00:00.000Z): down',
    'RECOVERED disk:f0 (failing since 2026-11-17T08:00:00.000Z): down',
  ]);

  expect(ctx.file.state.silence).toBeUndefined();
});

test('it ends the summary with a part that lists nothing when no fault is left to list', async () => {
  const ctx = setupTest();
  const since = '2026-11-17T08:00:00.000Z';

  ctx.file.state = {
    faults: { 'disk:a': { check: 'disk', line: 'a is down', since, owed: null, sendKey: null } },
    lastRun: { disk: '2026-11-17T09:30:00.000Z' },
    silence: { since, sendKey: 'stu-watch:s', faultsTold: ['disk:a'] },
  };

  const kinds = { disk: makeStubKind([[{ key: 'a', line: 'a is down' }]]) };

  await ctx.runAt('2026-11-17T09:31:00Z', [{ id: 'disk', kind: 'disk' }], kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    `SUMMARY you may have missed messages from stu-watch since ${since}. Every fault that no part of this summary lists had cleared by 2026-11-17T09:31:00.000Z. This last part lists none.`,
  ]);
});

test.each<[string, Fault[]]>([
  ['its fault cleared', []],
  ['its fault changed', [{ key: 'a', line: 'a is worse' }]],
  [
    'another fault opened',
    [
      { key: 'a', line: 'a is down' },
      { key: 'b', line: 'b is down' },
    ],
  ],
])(
  'it resends a summary whose reply was lost under the same key and text after %s',
  async (_name, after) => {
    const ctx = setupTest();
    const before = [{ key: 'a', line: 'a is down' }];
    const kinds = { disk: makeStubKind([before, before, after]) };
    const checks = [{ id: 'disk', kind: 'disk' }];

    const notifier = buildStubNotifier([
      { kind: 'failed', reason: 'atc down' },
      { kind: 'failed', reason: 'reply lost' },
      { kind: 'sent' },
    ]);

    await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
    await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, notifier);
    await ctx.runAt('2026-11-17T09:31:00Z', checks, kinds, notifier);

    expect(notifier.sent[2]).toStrictEqual(notifier.sent[1]);
  },
);

test('it sends the recovery of a fault that cleared while its summary was owed, after the summary', async () => {
  const ctx = setupTest();
  const fault = { key: 'a', line: 'a is down' };
  const kinds = { disk: makeStubKind([[fault], [fault], [], []]) };
  const checks = [{ id: 'disk', kind: 'disk' }];

  const notifier = buildStubNotifier([
    { kind: 'failed', reason: 'atc down' },
    { kind: 'failed', reason: 'reply lost' },
    { kind: 'failed', reason: 'atc down' },
    { kind: 'sent' },
  ]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:31:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:32:00Z', checks, kinds, notifier);

  expect(notifier.sent.map((message) => message.text.split(' ')[0])).toStrictEqual([
    'FAULT',
    'SUMMARY',
    'SUMMARY',
    'SUMMARY',
    'RECOVERED',
  ]);
});

test('it sends the recovery, then a new open, for a listed fault that cleared and came back', async () => {
  const ctx = setupTest();
  const fault = { key: 'a', line: 'a is down' };
  const kinds = { disk: makeStubKind([[fault], [fault], [], [fault]]) };
  const checks = [{ id: 'disk', kind: 'disk' }];

  const notifier = buildStubNotifier([
    { kind: 'failed', reason: 'atc down' },
    { kind: 'failed', reason: 'atc down' },
    { kind: 'failed', reason: 'atc down' },
    { kind: 'sent' },
  ]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:31:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:32:00Z', checks, kinds, notifier);

  expect(notifier.sent.slice(4).map((message) => message.text)).toStrictEqual([
    'RECOVERED disk:a (failing since 2026-11-17T08:00:00.000Z): a is down',
    'FAULT disk:a: a is down',
  ]);
});

test('it says a fault stu heard of before a long silence has cleared', async () => {
  const ctx = setupTest();
  const fault = { key: 'a', line: 'a is down' };
  const kinds = { disk: makeStubKind([[fault], [], []]) };
  const checks = [{ id: 'disk', kind: 'disk' }];

  const notifier = buildStubNotifier([
    { kind: 'sent' },
    { kind: 'failed', reason: 'atc down' },
    { kind: 'sent' },
  ]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, notifier);

  expect(notifier.sent.at(-1)?.text).toBe(
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:01:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-17T09:30:00.000Z. Nothing was broken then.',
  );
});

test('it sends a fault that opened after the last part was built in a part of its own', async () => {
  const ctx = setupTest();
  const first = { key: 'a', line: 'a is down' };
  const second = { key: 'b', line: 'b is down' };
  const kinds = { disk: makeStubKind([[first], [first], [first, second]]) };
  const checks = [{ id: 'disk', kind: 'disk' }];

  const notifier = buildStubNotifier([
    { kind: 'failed', reason: 'atc down' },
    { kind: 'failed', reason: 'atc down' },
    { kind: 'sent' },
  ]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:31:00Z', checks, kinds, notifier);

  expect(notifier.sent.slice(2).map((message) => message.text.split('\n').slice(1))).toStrictEqual([
    ['- disk:a (failing since 2026-11-17T08:00:00.000Z): a is down'],
    ['- disk:b (failing since 2026-11-17T09:31:00.000Z): b is down'],
  ]);

  expect(ctx.file.state.silence).toBeUndefined();
});

test('it moves only the part atc has not taken to the next key when atc answers rekey', async () => {
  const ctx = setupTest();

  const faults = Array.from({ length: 51 }, (_, index) => ({
    key: `f${String(index)}`,
    line: 'down',
  }));

  const kinds = { disk: makeStubKind([faults, faults]) };
  const checks = [{ id: 'disk', kind: 'disk' }];

  const notifier = buildStubNotifier([
    { kind: 'sent' },
    { kind: 'rekey', reason: 'idempotency_conflict' },
    { kind: 'sent' },
  ]);

  await ctx.runAt(
    '2026-11-17T08:00:00Z',
    checks,
    kinds,
    buildStubNotifier([{ kind: 'failed', reason: 'atc down' }]),
  );

  await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, notifier);

  const [, refused, resent, ...rest] = notifier.sent;

  expect([resent, rest]).toStrictEqual([
    { text: String(refused?.text), idempotencyKey: `${String(refused?.idempotencyKey)}:2` },
    [],
  ]);
});

test.each<[string, (index: number) => boolean, number]>([
  ['more faults open', () => true, 120],
  ['a fault of a taken part clears', (index) => index !== 0, 60],
])(
  'it sends the faults of a summary stu has not heard of first when %s',
  async (_name, isStillOpen, floodSize) => {
    const ctx = setupTest();

    const flood = Array.from({ length: 120 }, (_, index) => ({
      key: `f${String(index)}`,
      line: 'down',
    }));

    const home = { key: '/home', line: '/home is 95% full' };
    const before = [...flood.slice(0, 60), home];
    const after = [...flood.slice(0, floodSize).filter((_, index) => isStillOpen(index)), home];
    const kinds = { disk: makeStubKind([before, before, after]) };
    const checks = [{ id: 'disk', kind: 'disk' }];

    await ctx.runAt(
      '2026-11-17T08:00:00Z',
      checks,
      kinds,
      buildStubNotifier([{ kind: 'failed', reason: 'atc down' }]),
    );

    await ctx.runAt(
      '2026-11-17T09:30:00Z',
      checks,
      kinds,
      buildStubNotifier([{ kind: 'sent' }, { kind: 'failed', reason: 'atc down' }]),
    );

    const next = buildStubNotifier([{ kind: 'sent' }, { kind: 'failed', reason: 'atc down' }]);

    await ctx.runAt('2026-11-17T09:31:00Z', checks, kinds, next);

    expect(next.sent[0]?.text).toInclude('- disk:/home ');
  },
);

test('it sends an owed open ahead of the owed recoveries', async () => {
  const ctx = setupTest();
  const first = { key: 'a', line: 'a is down' };
  const second = { key: 'b', line: 'b is down' };
  const kinds = { disk: makeStubKind([[first], [second], [second]]) };
  const checks = [{ id: 'disk', kind: 'disk' }];

  const notifier = buildStubNotifier([
    { kind: 'sent' },
    { kind: 'failed', reason: 'atc down' },
    { kind: 'failed', reason: 'atc down' },
    { kind: 'sent' },
  ]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:02:00Z', checks, kinds, notifier);

  expect(notifier.sent.slice(3).map((message) => message.text)).toStrictEqual([
    'FAULT disk:b: b is down',
    'RECOVERED disk:a (failing since 2026-11-17T08:00:00.000Z): a is down',
  ]);
});

test('it tells stu how to see that a fault it heard of cleared and came back in a long silence', async () => {
  const ctx = setupTest();
  const fault = { key: 'a', line: 'a is down' };
  const kinds = { disk: makeStubKind([[fault], [], [fault]]) };
  const checks = [{ id: 'disk', kind: 'disk' }];

  const notifier = buildStubNotifier([
    { kind: 'sent' },
    { kind: 'failed', reason: 'atc down' },
    { kind: 'sent' },
  ]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, notifier);

  expect(notifier.sent.at(-1)?.text).toBe(
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:01:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-17T09:30:00.000Z. A fault you heard of before its start time here had cleared and come back. Broken then:\n- disk:a (failing since 2026-11-17T09:30:00.000Z): a is down',
  );
});

test('it moves a summary that an earlier version rekeyed to a fresh key on each refusal', async () => {
  const ctx = setupTest();
  const since = '2026-11-17T08:00:00.000Z';

  ctx.file.state = {
    faults: {},
    lastRun: { disk: '2026-11-17T09:30:00.000Z' },
    silence: { since, sendKey: 'stu-watch:0f3a:2' },
  };

  const kinds = { disk: makeStubKind([[], []]) };
  const checks = [{ id: 'disk', kind: 'disk' }];
  const notifier = buildStubNotifier([{ kind: 'rekey', reason: 'outcome_unknown' }]);

  await ctx.runAt('2026-11-17T09:31:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:32:00Z', checks, kinds, notifier);

  const [first] = notifier.sent;

  expect(notifier.sent.map((message) => message.idempotencyKey)).toStrictEqual([
    String(first?.idempotencyKey),
    `${String(first?.idempotencyKey)}:2`,
    `${String(first?.idempotencyKey)}:3`,
    `${String(first?.idempotencyKey)}:4`,
  ]);
});

test('it leaves a notice that atc refused twice to the next run once the summary is taken', async () => {
  const ctx = setupTest();
  const notice = { key: 'a', line: 'OwnerThing fired and cleared', isNotice: true as const };

  ctx.file.state = {
    faults: {},
    lastRun: {},
    silence: { since: '2026-11-17T08:00:00.000Z', sendKey: null },
  };

  const kinds = { missed: makeStubKind([[notice]]) };

  const notifier = buildStubNotifier([
    { kind: 'rekey', reason: 'outcome_unknown' },
    { kind: 'rekey', reason: 'outcome_unknown' },
    { kind: 'sent' },
  ]);

  await ctx.runAt('2026-11-17T09:30:00Z', [{ id: 'missed', kind: 'missed' }], kinds, notifier);

  expect(notifier.sent.map((message) => message.text.split(' ')[0])).toStrictEqual([
    'NOTICE',
    'NOTICE',
    'SUMMARY',
  ]);
});

test('it lists no fault again after a run killed between the summary and a recovery', async () => {
  const ctx = setupTest();
  const since = '2026-11-17T08:00:00.000Z';
  const fault = { check: 'disk', line: 'down', since, owed: null, sendKey: null };

  ctx.file.state = {
    faults: { 'disk:a': fault, 'disk:b': fault },
    lastRun: { disk: '2026-11-17T09:30:00.000Z' },
    silence: { since, sendKey: 'stu-watch:s', faultsTold: ['disk:a', 'disk:b'] },
  };

  const open = [{ key: 'b', line: 'down' }];
  const kinds = { disk: makeStubKind([open, open]) };
  const checks = [{ id: 'disk', kind: 'disk' }];

  const killed = {
    send: (message: OwedMessage) =>
      message.text.startsWith('SUMMARY')
        ? ctx.notifier.send(message)
        : Promise.reject(new Error('killed')),
  };

  await ctx.runAt('2026-11-17T09:31:00Z', checks, kinds, killed).catch(() => null);
  await ctx.runAt('2026-11-17T09:32:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text.split(' ')[0])).toStrictEqual([
    'SUMMARY',
    'RECOVERED',
  ]);
});

test('it sends only the recovery after a run killed before it could send it', async () => {
  const ctx = setupTest();
  const since = '2026-11-17T06:00:00.000Z';

  ctx.file.state = {
    faults: {
      'disk:a': { check: 'disk', line: 'a is down', since, owed: 'clear', sendKey: 'stu-watch:a' },
      'disk:b': { check: 'disk', line: 'b is down', since, owed: null, sendKey: null },
    },
    lastRun: { disk: '2026-11-17T09:30:00.000Z' },
  };

  const kinds = { disk: makeStubKind([[{ key: 'b', line: 'b is down' }]]) };

  await ctx.runAt('2026-11-17T09:31:00Z', [{ id: 'disk', kind: 'disk' }], kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    `RECOVERED disk:a (failing since ${since}): a is down`,
  ]);
});

test('it finishes a summary that an earlier version left halfway', async () => {
  const ctx = setupTest();
  const since = '2026-11-17T08:00:00.000Z';
  const fault = { check: 'disk', line: 'down', since, owed: null, sendKey: null };

  ctx.file.state = REPORTED_SCHEMA.parse({
    version: 2,
    faults: { 'disk:told': fault, 'disk:untold': fault },
    lastRun: { disk: '2026-11-17T09:30:00.000Z' },
    silence: {
      since,
      sendKey: 'stu-watch:s',
      partsTaken: ['stu-watch:s/0123456789abcdef'],
      faultsTold: ['disk:told', 'disk:cleared'],
    },
  });

  const open = [
    { key: 'told', line: 'down' },
    { key: 'untold', line: 'down' },
  ];

  const kinds = { disk: makeStubKind([open]) };

  await ctx.runAt('2026-11-17T09:31:00Z', [{ id: 'disk', kind: 'disk' }], kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    `SUMMARY you may have missed messages from stu-watch since ${since}. Every fault not listed here had cleared by 2026-11-17T09:31:00.000Z, except these, which an earlier part listed: disk:told. A fault you heard of before its start time here had cleared and come back. Broken then:\n- disk:untold (failing since ${since}): down`,
  ]);

  expect(ctx.file.state.silence).toBeUndefined();
});

test('it keeps every fault of a blind check and opens no cannot-run fault while another check reports the cause', async () => {
  const ctx = setupTest();
  const fault = { key: 'OwnerThing', line: 'OwnerThing is firing' };
  const down = { key: 'down', line: 'the source is down' };

  const kinds = {
    owner: makeStubKind([
      [fault],
      { isBlind: true, cause: { key: 'down', reason: 'the source is down' } },
      [],
    ]),
    heartbeat: makeStubKind([[], [down], []]),
  };

  const checks = [
    { id: 'owner', kind: 'owner' },
    { id: 'heartbeat', kind: 'heartbeat' },
  ];

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT owner:OwnerThing: OwnerThing is firing',
    'FAULT heartbeat:down: the source is down',
  ]);

  await ctx.runAt('2026-11-17T08:02:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent).toHaveLength(4);
});

test.each([
  ['no other check is due', 15, []],
  ['the other check is due and returns no such fault', undefined, [[]]],
] as const)(
  'it opens the cannot-run fault of a blind check, with its cause, when %s',
  async (_name, everyMin, heartbeatAnswers) => {
    const ctx = setupTest();

    const kinds = {
      owner: makeStubKind([
        { isBlind: true, cause: { key: 'down', reason: 'the source is down' } },
      ]),
      heartbeat: makeStubKind([...heartbeatAnswers]),
    };

    const checks = [
      { id: 'owner', kind: 'owner' },
      { id: 'heartbeat', kind: 'heartbeat', ...(everyMin === undefined ? {} : { everyMin }) },
    ];

    ctx.file.state = { faults: {}, lastRun: { heartbeat: '2026-11-17T07:59:00.000Z' } };

    await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);

    expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
      'FAULT owner: cannot run: the source is down',
    ]);
  },
);

test('it keeps a blind check quiet while a check that was not due holds the cause open', async () => {
  const ctx = setupTest();

  const kinds = {
    owner: makeStubKind([{ isBlind: true, cause: { key: 'down', reason: 'the source is down' } }]),
    heartbeat: makeStubKind([]),
  };

  const checks = [
    { id: 'owner', kind: 'owner' },
    { id: 'heartbeat', kind: 'heartbeat', everyMin: 15 },
  ];

  ctx.file.state = {
    faults: {
      'heartbeat:down': {
        check: 'heartbeat',
        line: 'the source is down',
        since: '2026-11-17T07:59:00.000Z',
        owed: null,
        sendKey: null,
      },
    },
    lastRun: { heartbeat: '2026-11-17T07:59:00.000Z' },
  };

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, ctx.notifier);

  expect(ctx.notifier.sent).toStrictEqual([]);
});

test('it gives a kind the time of the last run that returned its faults, past runs that threw or ran blind', async () => {
  const ctx = setupTest();

  const kind = makeStubKind([
    [],
    new Error('no answer'),
    { isBlind: true, cause: { key: 'down', reason: 'the source is down' } },
    [],
  ]);

  const checks = [{ id: 'missed', kind: 'missed' }];

  for (const minute of ['00', '01', '02', '03']) {
    await ctx.runAt(`2026-11-17T08:${minute}:00Z`, checks, { missed: kind }, ctx.notifier);
  }

  const seen = kind.mock.calls.map(([, context]) => context.lastSeenAt?.toString() ?? null);

  expect(seen).toStrictEqual([
    null,
    '2026-11-17T08:00:00Z',
    '2026-11-17T08:00:00Z',
    '2026-11-17T08:00:00Z',
  ]);

  expect(ctx.file.state.lastSeen).toStrictEqual({ missed: '2026-11-17T08:03:00.000Z' });
});

test('it gives null as the last seen time to a check whose every run threw', async () => {
  const ctx = setupTest();
  const kind = makeStubKind([new Error('no answer'), []]);
  const checks = [{ id: 'missed', kind: 'missed' }];

  await ctx.runAt('2026-11-17T08:00:00Z', checks, { missed: kind }, ctx.notifier);
  await ctx.runAt('2026-11-17T08:01:00Z', checks, { missed: kind }, ctx.notifier);

  expect(kind.mock.calls.map(([, context]) => context.lastSeenAt)).toStrictEqual([null, null]);
});

test('it resends an owed notice after a long silence with the line it first sent, under the same key', async () => {
  const ctx = setupTest();

  const kinds = {
    agent: makeStubKind([
      [{ key: 'a', line: 'first line', isNotice: true }],
      [{ key: 'a', line: 'changed line', isNotice: true }],
    ]),
  };

  const checks = [{ id: 'agent', kind: 'agent' }];
  const notifier = buildStubNotifier([{ kind: 'failed', reason: 'reply lost' }, { kind: 'sent' }]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, notifier);

  const notices = notifier.sent.filter((message) => message.text.startsWith('NOTICE'));

  expect(notices.map((message) => message.text)).toStrictEqual([
    'NOTICE agent: first line',
    'NOTICE agent: first line',
  ]);

  expect(new Set(notices.map((message) => message.idempotencyKey)).size).toBe(1);
});

test('it sends owed notices while atc refuses the summary of a long silence', async () => {
  const ctx = setupTest();
  const notice = { key: 'a', line: 'OwnerThing fired and cleared', isNotice: true as const };
  const kinds = { missed: makeStubKind([[notice], [notice]]) };
  const checks = [{ id: 'missed', kind: 'missed' }];

  const notifier = buildStubNotifier([
    { kind: 'failed', reason: 'atc down' },
    { kind: 'sent' },
    { kind: 'failed', reason: 'too big' },
  ]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, notifier);

  expect(notifier.sent.map((message) => message.text.split(' ')[0])).toStrictEqual([
    'NOTICE',
    'NOTICE',
    'SUMMARY',
  ]);

  expect(ctx.file.state.faults['missed:a']?.owed).toBeNull();
  expect(ctx.file.state.silence?.sendKey).toBeString();
});

test('it leaves owed notices out of the summary after a long silence, and sends them ahead of it', async () => {
  const ctx = setupTest();
  const notice = { key: 'a', line: 'OwnerThing fired and cleared', isNotice: true as const };
  const kinds = { missed: makeStubKind([[notice], [notice]]) };
  const checks = [{ id: 'missed', kind: 'missed' }];
  const notifier = buildStubNotifier([{ kind: 'failed', reason: 'atc down' }, { kind: 'sent' }]);

  await ctx.runAt('2026-11-17T08:00:00Z', checks, kinds, notifier);
  await ctx.runAt('2026-11-17T09:30:00Z', checks, kinds, notifier);

  expect(notifier.sent.map((message) => message.text)).toStrictEqual([
    'NOTICE missed: OwnerThing fired and cleared',
    'NOTICE missed: OwnerThing fired and cleared',
    'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:00:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-17T09:30:00.000Z. Nothing was broken then.',
  ]);

  expect(ctx.file.state.faults['missed:a']?.owed).toBeNull();
});
