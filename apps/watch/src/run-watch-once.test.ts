import { expect, onTestFinished, test } from 'bun:test';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeAxiomAlertsKind } from '@stu/alerts-axiom';
import { makeStubKind } from '@stu/faults/test-utils/make-stub-kind';
import type { Fault, RunProgram } from '@stu/model';
import { buildStubFetch } from '@stu/model/test-utils/build-stub-fetch';
import { buildStubSecrets } from '@stu/model/test-utils/build-stub-secrets';
import { createAtcClient } from '@stu/notifier-atc';
import { startStubAtc } from '@stu/notifier-atc/test-utils/start-stub-atc';
import { createSecretsOp } from '@stu/secrets-op';
import { readReported, writeDamagedCopy, writeReported } from '@stu/state-file';
import { withFileLock } from '@zgeoff/std/with-file-lock';
import { waitFor } from '@zgeoff/testing';
import { createFakeClock, runClockUntil } from '@zgeoff/testing/clock';
import { readWatchConfig } from './read-watch-config.ts';
import { runWatchOnce } from './run-watch-once.ts';
import type { WatchOnce } from './run-watch-once.ts';
import { buildNotifiers } from './tables/build-notifiers.ts';
import { buildSeeder } from './test-utils/build-seeder.ts';

async function setupTest() {
  const folder = await mkdtemp(join(tmpdir(), 'stu-test-'));

  onTestFinished(() => rm(folder, { recursive: true, force: true }));

  const atc = await startStubAtc(folder, {
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  onTestFinished(() => atc.stop());

  // the real notifiers, on the stub daemon unless the test names another socket
  const buildAtcNotifiers = (socketPath: string = atc.socketPath) =>
    buildNotifiers({
      atc: createAtcClient({
        socketPath,
        client: 'stu-watch/0.1.0',
        timeoutMs: 60_000,
      }),
    });

  return {
    folder,
    atc,
    seed: buildSeeder({ folder, stateFolder: join(folder, 'atc-state') }),
    buildAtcNotifiers,

    // holds the reported file's lock as another run would, until the test ends
    holdLock: (statePath: string) => {
      const released = Promise.withResolvers<undefined>();
      const holder = withFileLock(`${statePath}.lock`, () => released.promise);

      onTestFinished(async () => {
        released.resolve(undefined);

        await holder;
      });
    },
    runAt: (configPath: string, at: string, faults: readonly Fault[]) =>
      runWatchOnce({
        configPath,
        kinds: { tcp: makeStubKind([faults]) },
        at: Temporal.Instant.from(at),
        notifiers: buildAtcNotifiers(),
        secrets: buildStubSecrets({}).secrets,
        clock: createFakeClock({ startMs: Temporal.Instant.from(at).epochMilliseconds }),
        readConfig: readWatchConfig,
        readReported,
        writeReported,
        writeDamagedCopy,
      }),
    run: (
      watch: Pick<WatchOnce, 'configPath' | 'kinds' | 'at' | 'clock'> &
        Partial<Pick<WatchOnce, 'notifiers' | 'secrets' | 'readReported' | 'writeReported'>>,
    ) =>
      runWatchOnce({
        notifiers: buildAtcNotifiers(),
        secrets: buildStubSecrets({}).secrets,
        readReported,
        writeReported,
        ...watch,
        readConfig: readWatchConfig,
        writeDamagedCopy,
      }),
  };
}

test('it sends nothing new after a restart while the fault stays failing', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  await ctx.runAt(configPath, '2026-11-17T08:00:00Z', [
    { key: 'a:22', line: 'no answer from a:22' },
  ]);

  await ctx.runAt(configPath, '2026-11-17T09:30:00Z', [
    { key: 'a:22', line: 'no answer from a:22' },
  ]);

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
  ]);
});

test('it checks nothing and sends nothing while another run holds the reported file', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });
  const config = await readWatchConfig(configPath);

  ctx.holdLock(config.statePath);

  const result = await ctx.runAt(configPath, '2026-11-17T08:00:00Z', [
    { key: 'a:22', line: 'no answer from a:22' },
  ]);

  expect(result.problems).toStrictEqual([
    'another run of stu-watch holds the reported file, so this run checked nothing',
  ]);

  expect(ctx.atc.stored).toStrictEqual([]);
});

test('it neither announces nor saves a changed notify block while another run holds the reported file', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });
  const text = await readFile(configPath, 'utf8');
  const config = await readWatchConfig(configPath);

  await ctx.runAt(configPath, '2026-11-17T08:00:00Z', []);

  await writeFile(configPath, text.replace('s-stu', 's-next'));

  ctx.holdLock(config.statePath);

  await ctx.runAt(configPath, '2026-11-17T08:01:00Z', []);

  expect(ctx.atc.stored).toStrictEqual([]);
});

test('it makes the folder of the reported file before it locks the file', async () => {
  const ctx = await setupTest();

  const configPath = await ctx.seed.watchConfig({
    checks: [{ id: 'tunnel', kind: 'tcp' }],
    statePath: join(ctx.folder, 'state', 'nested', 'reported.json'),
  });

  await ctx.runAt(configPath, '2026-11-17T08:00:00Z', [
    { key: 'a:22', line: 'no answer from a:22' },
  ]);

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
  ]);
});

test('it sends one recovery after a restart when the fault cleared while the watcher was down', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  await ctx.runAt(configPath, '2026-11-17T08:00:00Z', [
    { key: 'a:22', line: 'no answer from a:22' },
  ]);

  await ctx.runAt(configPath, '2026-11-17T08:30:00Z', []);

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
    'RECOVERED tunnel:a:22 (failing since 2026-11-17T08:00:00.000Z): no answer from a:22',
  ]);
});

test('it opens a cannot-run fault for a check whose kind runs past 30 seconds', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  const startMs = Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds;
  const clock = createFakeClock({ startMs });

  const run = ctx.run({
    configPath,
    kinds: { tcp: () => new Promise(() => {}) },
    at: Temporal.Instant.from('2026-11-17T08:00:00Z'),
    clock,
  });

  // the check's timeout is the first sleep, once the run has read its config
  await waitFor(() => {
    expect(clock.readNextDueMs()).toBe(startMs + 30_000);
  });

  clock.advance(30_000);

  await run;

  // the send is cut 45 seconds into the run, which is 15 seconds after the check times out
  expect(clock.delays).toStrictEqual([30_000, 15_000]);

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel: cannot run: timed out after 30000 ms',
  ]);
});

test('it starts no send 35 seconds after the run starts, and keeps the send owed', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  const result = await ctx.run({
    configPath,
    kinds: { tcp: makeStubKind([[{ key: 'a:22', line: 'no answer from a:22' }]]) },
    at: Temporal.Instant.from('2026-11-17T08:00:00Z'),
    clock: createFakeClock({
      startMs: Temporal.Instant.from('2026-11-17T08:00:35Z').epochMilliseconds,
    }),
  });

  const config = await readWatchConfig(configPath);
  const stored = await readReported(config.statePath);

  expect(ctx.atc.stored).toStrictEqual([]);

  expect(result.failures).toStrictEqual([
    { key: 'tunnel:a:22', reason: 'no time left in this run' },
  ]);

  expect(stored.faults['tunnel:a:22']?.owed).toBe('open');
});

test('it sends a message that starts just under 35 seconds after the run starts', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  await ctx.run({
    configPath,
    kinds: { tcp: makeStubKind([[{ key: 'a:22', line: 'no answer from a:22' }]]) },
    at: Temporal.Instant.from('2026-11-17T08:00:00Z'),
    clock: createFakeClock({
      startMs: Temporal.Instant.from('2026-11-17T08:00:34.999Z').epochMilliseconds,
    }),
  });

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
  ]);
});

test('it cuts a resend that hangs past the end of the run, and saves the fault the run found', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  const silentSocketPath = join(ctx.folder, 'silent.sock');

  const silentAtc = createServer((socket) => {
    onTestFinished(() => socket.destroy());
  });

  silentAtc.listen(silentSocketPath);

  onTestFinished(() => silentAtc.close());

  await once(silentAtc, 'listening');

  const runHung = async (at: string, faults: readonly Fault[]) => {
    const startMs = Temporal.Instant.from(at).epochMilliseconds;
    const clock = createFakeClock({ startMs });

    const run = ctx.run({
      configPath,
      kinds: { tcp: makeStubKind([faults]) },
      at: Temporal.Instant.from(at),

      // now stays at the start of the run, so each owed send starts and reaches its own cut
      clock: { now: () => startMs, sleep: clock.sleep },
      notifiers: ctx.buildAtcNotifiers(silentSocketPath),
    });

    // only the cuts at the end of the sends fire: the check answers, so its timeout is cancelled
    const tracker = { isSettled: false };

    const trackWork = async () => {
      await Promise.allSettled([run]);

      tracker.isSettled = true;
    };

    const tracked = trackWork();

    await runClockUntil(clock, () => tracker.isSettled, { maxMs: 3_600_000 });
    await tracked;

    await run.catch(() => {});

    return run;
  };

  await runHung('2026-11-17T08:00:00Z', [{ key: 'a:22', line: 'no answer from a:22' }]);

  const result = await runHung('2026-11-17T08:01:00Z', [
    { key: 'a:22', line: 'no answer from a:22' },
    { key: 'b:22', line: 'no answer from b:22' },
  ]);

  const config = await readWatchConfig(configPath);
  const stored = await readReported(config.statePath);

  expect(result.failures.map((failure) => failure.reason)).toStrictEqual([
    'atc send ran past the end of the run',
    'atc send ran past the end of the run',
  ]);

  expect(stored.faults['tunnel:b:22']?.owed).toBe('open');
});

test.each([
  {
    what: 'monitors',
    hungPath: '/v2/monitors',
    routes: { '/v2/monitors': ['hang' as const] },
  },
  {
    what: 'history of mon_b2',
    hungPath: '/v2/monitors/mon_b2/history',
    routes: {
      '/v2/monitors': [
        Response.json([
          { id: 'mon_b2', name: 'API errors', type: 'Threshold', intervalMinutes: 5 },
        ]),
      ],
      '/v2/monitors/mon_b2/history': ['hang' as const],
    },
  },
])('it names what Axiom never answers, $what, inside the 30-second check timeout', async (row) => {
  const ctx = await setupTest();

  const configPath = await ctx.seed.watchConfig({
    checks: [
      {
        id: 'axiom',
        kind: 'alerts-axiom',
        apiURL: 'https://api.example.invalid',
        token: 'xaat-test-token',
      },
    ],
  });

  const clock = createFakeClock({
    startMs: Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds,
  });

  const axiom = buildStubFetch(row.routes);

  const run = ctx.run({
    configPath,
    kinds: {
      'alerts-axiom': makeAxiomAlertsKind({
        fetch: axiom.fetch,
        clock,
      }),
    },
    at: Temporal.Instant.from('2026-11-17T08:00:00Z'),
    clock,
  });

  await waitFor(() => {
    expect(axiom.requests.at(-1)?.target).toStartWith(row.hungPath);
  });

  // the first sleep to end is the 10-second limit of the hung request
  clock.advance(10_000);

  await run;

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    `FAULT axiom: cannot run: axiom gave no answer for ${row.what} (TimeoutError)`,
  ]);
});

test('it gives each kind the op:// references in its params read, and reads a shared reference once', async () => {
  const ctx = await setupTest();

  const quota = makeStubKind([[]]);
  const grafana = makeStubKind([[]]);

  const stub = buildStubSecrets({
    'op://vault-test/item-shared/credential': 'test-secret-shared',
    'op://vault-test/item-b/credential': 'test-secret-b',
  });

  const configPath = await ctx.seed.watchConfig({
    checks: [
      {
        id: 'claude-quota',
        kind: 'quota-anthropic',
        sevenPct: 85,
        slots: [
          { id: 'slot-a', token: 'op://vault-test/item-shared/credential' },
          { id: 'slot-b', token: 'op://vault-test/item-b/credential' },
        ],
      },
      {
        id: 'owner',
        kind: 'alerts-grafana',
        token: 'op://vault-test/item-shared/credential',
      },
    ],
  });

  await ctx.run({
    configPath,
    kinds: { 'quota-anthropic': quota, 'alerts-grafana': grafana },
    secrets: stub.secrets,
    at: Temporal.Instant.from('2026-11-17T08:00:00Z'),
    clock: createFakeClock({
      startMs: Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds,
    }),
  });

  expect([
    quota.mock.calls.map(([params]) => params),
    grafana.mock.calls.map(([params]) => params),
  ]).toStrictEqual([
    [
      {
        sevenPct: 85,
        slots: [
          { id: 'slot-a', token: 'test-secret-shared' },
          { id: 'slot-b', token: 'test-secret-b' },
        ],
      },
    ],
    [{ token: 'test-secret-shared' }],
  ]);

  expect(stub.reads).toIncludeSameMembers([
    'op://vault-test/item-shared/credential',
    'op://vault-test/item-b/credential',
  ]);
});

test('it sends one cannot-run fault for the check whose reference cannot be read, and runs the others', async () => {
  const ctx = await setupTest();

  const stub = buildStubSecrets({
    'op://vault-test/item-a/credential': 'test-secret-a',
  });

  const configPath = await ctx.seed.watchConfig({
    checks: [
      {
        id: 'claude-quota',
        kind: 'quota-anthropic',
        sevenPct: 85,
        slots: [
          { id: 'slot-a', token: 'op://vault-test/item-a/credential' },
          { id: 'slot-b', token: 'op://vault-test/item-missing/credential' },
        ],
      },
      { id: 'owner', kind: 'alerts-grafana', token: 'op://vault-test/item-a/credential' },
    ],
  });

  await ctx.run({
    configPath,
    kinds: {
      'quota-anthropic': makeStubKind([[]]),
      'alerts-grafana': makeStubKind([[{ key: 'alertname="DiskFull"', line: 'DiskFull firing' }]]),
    },
    secrets: stub.secrets,
    at: Temporal.Instant.from('2026-11-17T08:00:00Z'),
    clock: createFakeClock({
      startMs: Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds,
    }),
  });

  expect(ctx.atc.stored.map((message) => message.text)).toIncludeSameMembers([
    'FAULT claude-quota: cannot run: the secret at slots.1.token: the stub holds no such secret',
    'FAULT owner:alertname="DiskFull": DiskFull firing',
  ]);
});

test('it rejects a config whose notify kind names no notifier', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ notify: { kind: 'pager', session: 's-stu' } });

  const run = ctx.run({
    configPath,
    kinds: { tcp: makeStubKind([[{ key: 'a:22', line: 'no answer from a:22' }]]) },
    at: Temporal.Instant.from('2026-11-17T08:00:00Z'),
    clock: createFakeClock({
      startMs: Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds,
    }),
  });

  await expect(run).rejects.toThrowWithMessage(Error, 'no notifier kind named pager');
});

test('it reads no reference of a check that is not due', async () => {
  const ctx = await setupTest();

  const stub = buildStubSecrets({ 'op://vault-test/item-a/credential': 'test-secret-a' });

  const configPath = await ctx.seed.watchConfig({
    checks: [
      {
        id: 'owner',
        kind: 'alerts-grafana',
        everyMin: 30,
        token: 'op://vault-test/item-a/credential',
      },
    ],
  });

  const runAt = (at: string) =>
    ctx.run({
      configPath,
      kinds: { 'alerts-grafana': makeStubKind([[], []]) },
      secrets: stub.secrets,
      at: Temporal.Instant.from(at),
      clock: createFakeClock({ startMs: Temporal.Instant.from(at).epochMilliseconds }),
    });

  await runAt('2026-11-17T08:00:00Z');
  await runAt('2026-11-17T08:01:00Z');

  expect(stub.reads).toStrictEqual(['op://vault-test/item-a/credential']);
});

test('it opens a cannot-run fault for a check whose secret read runs past 30 seconds', async () => {
  const ctx = await setupTest();

  const grafana = makeStubKind([[]]);

  const configPath = await ctx.seed.watchConfig({
    checks: [{ id: 'owner', kind: 'alerts-grafana', token: 'op://vault-test/item-a/credential' }],
  });

  const startMs = Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds;
  const clock = createFakeClock({ startMs });

  const run = ctx.run({
    configPath,
    kinds: { 'alerts-grafana': grafana },
    secrets: { readSecret: () => new Promise(() => {}) },
    at: Temporal.Instant.from('2026-11-17T08:00:00Z'),
    clock,
  });

  await waitFor(() => {
    expect(clock.readNextDueMs()).toBe(startMs + 30_000);
  });

  clock.advance(30_000);

  await run;

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT owner: cannot run: timed out after 30000 ms',
  ]);
});

test('it reads four slow references at once, inside the 30-second check timeout', async () => {
  const ctx = await setupTest();

  const quota = makeStubKind([[]]);

  const configPath = await ctx.seed.watchConfig({
    checks: [
      {
        id: 'claude-quota',
        kind: 'quota-anthropic',
        sevenPct: 85,
        slots: [
          { id: 'slot-a', token: 'op://vault-test/item-a/credential' },
          { id: 'slot-b', token: 'op://vault-test/item-b/credential' },
          { id: 'slot-c', token: 'op://vault-test/item-c/credential' },
          { id: 'slot-d', token: 'op://vault-test/item-d/credential' },
        ],
      },
    ],
  });

  const startMs = Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds;
  const clock = createFakeClock({ startMs });

  const values: Readonly<Record<string, string>> = {
    'op://vault-test/item-a/credential': 'test-secret-a',
    'op://vault-test/item-b/credential': 'test-secret-b',
    'op://vault-test/item-c/credential': 'test-secret-c',
    'op://vault-test/item-d/credential': 'test-secret-d',
  };

  // each op read takes 8 seconds, so four in a row would run past the check timeout
  const slowRun: RunProgram = async (argv) => {
    await clock.sleep(8000);

    return { code: 0, stdout: `${values[argv[2] ?? ''] ?? ''}\n` };
  };

  const run = ctx.run({
    configPath,
    kinds: { 'quota-anthropic': quota },
    secrets: createSecretsOp({
      run: slowRun,
      opEnv: { PATH: '/usr/bin', HOME: '/tmp/stu-test' },
      serviceAccountToken: 'ops-test-token',
    }),
    at: Temporal.Instant.from('2026-11-17T08:00:00Z'),
    clock,
  });

  const tracker = { isSettled: false };

  const trackWork = async () => {
    await Promise.allSettled([run]);

    tracker.isSettled = true;
  };

  const tracked = trackWork();

  await runClockUntil(clock, () => tracker.isSettled, { maxMs: 60_000 });
  await tracked;
  await run;

  expect({
    elapsedMs: clock.now() - startMs,
    calls: quota.mock.calls.map(([params]) => params),
  }).toStrictEqual({
    elapsedMs: 8000,
    calls: [
      {
        sevenPct: 85,
        slots: [
          { id: 'slot-a', token: 'test-secret-a' },
          { id: 'slot-b', token: 'test-secret-b' },
          { id: 'slot-c', token: 'test-secret-c' },
          { id: 'slot-d', token: 'test-secret-d' },
        ],
      },
    ],
  });

  expect(ctx.atc.stored).toStrictEqual([]);
});

test('it names the param whose op read hangs, and not its reference, inside the 30-second check timeout', async () => {
  const ctx = await setupTest();

  const configPath = await ctx.seed.watchConfig({
    checks: [
      {
        id: 'claude-quota',
        kind: 'quota-anthropic',
        sevenPct: 85,
        slots: [{ id: 'slot-b', token: 'op://vault-test/item-b/credential' }],
      },
    ],
  });

  const startMs = Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds;
  const clock = createFakeClock({ startMs });

  // a hung op that the runner kills at its limit, whose exit reaches the watcher just after
  const hungRun: RunProgram = async (_argv, options) => {
    await clock.sleep(options.timeoutMs + 1);

    return { code: 137, stdout: '' };
  };

  const run = ctx.run({
    configPath,
    kinds: { 'quota-anthropic': makeStubKind([[]]) },
    secrets: createSecretsOp({
      run: hungRun,
      opEnv: { PATH: '/usr/bin', HOME: '/tmp/stu-test' },
      serviceAccountToken: 'ops-test-token',
    }),
    at: Temporal.Instant.from('2026-11-17T08:00:00Z'),
    clock,
  });

  // the op read's end is due before the check timeout
  await waitFor(() => {
    expect(clock.readNextDueMs()).toBe(startMs + 10_001);
  });

  clock.advance(10_001);

  await run;

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT claude-quota: cannot run: the secret at slots.0.token: op read failed (exit 137)',
  ]);
});

test.each([
  {
    case: 'a trailing comma',
    text: '{ "notify": { "kind": "atc", "session": "s-stu" }, "checks": [], }',
    reason: 'it is not valid JSON',
  },
  {
    case: 'a capital letter in a check id',
    text: JSON.stringify({
      notify: { kind: 'atc', session: 's-stu' },
      statePath: 'reported.json',
      checks: [{ id: 'Tunnel', kind: 'tcp' }],
    }),
    reason: 'checks.0.id: a check id holds only a-z, 0-9 and -',
  },
  {
    case: 'a notify kind that names no notifier',
    text: JSON.stringify({ notify: { kind: 'pager' }, statePath: 'reported.json', checks: [] }),
    reason: 'notify.kind names no notifier',
  },
  {
    case: 'an unknown key, without quoting it',
    text: JSON.stringify({
      notify: { kind: 'atc', session: 's-stu', 'test-secret-a': true },
      statePath: 'reported.json',
      checks: [],
    }),
    reason: 'config: it has an unknown key',
  },
])(
  'it tells stu once about a config with $case, and recovers nothing until it is fixed',
  async (row) => {
    const ctx = await setupTest();
    const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });
    const good = await readFile(configPath, 'utf8');

    await ctx.runAt(configPath, '2026-11-17T08:00:00Z', [
      { key: 'a:22', line: 'no answer from a:22' },
    ]);

    await writeFile(configPath, row.text);

    const broken = await ctx.runAt(configPath, '2026-11-17T08:01:00Z', []);

    await ctx.runAt(configPath, '2026-11-17T08:02:00Z', []);

    await writeFile(configPath, good);

    await ctx.runAt(configPath, '2026-11-17T08:03:00Z', [
      { key: 'a:22', line: 'no answer from a:22' },
    ]);

    const line = `the watcher cannot load its config, so no check runs until it is fixed: ${row.reason}`;

    expect(broken.problems).toStrictEqual([line]);

    expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
      'FAULT tunnel:a:22: no answer from a:22',
      `FAULT stu-watch.config:unreadable: ${line}`,
      `RECOVERED stu-watch.config:unreadable (failing since 2026-11-17T08:01:00.000Z): ${line}`,
    ]);
  },
);

test('it copies only where to reach stu out of a config that loads, in a file only its owner reads', async () => {
  const ctx = await setupTest();

  const configPath = await ctx.seed.watchConfig({
    checks: [{ id: 'tunnel', kind: 'tcp', token: 'test-secret-a' }],
  });

  await ctx.runAt(configPath, '2026-11-17T08:00:00Z', []);

  const text = await readFile(`${configPath}.last-good`, 'utf8');
  const stats = await stat(`${configPath}.last-good`);

  const copy: unknown = JSON.parse(text);

  expect({ copy, mode: stats.mode & 0o777 }).toStrictEqual({
    copy: {
      notify: { kind: 'atc', session: 's-stu' },
      statePath: join(ctx.folder, 'reported.json'),
    },
    mode: 0o600,
  });
});

test('it tells stu when it cannot save where to reach stu, and still runs the checks', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  // a folder where the copy goes, so the write fails
  await mkdir(`${configPath}.last-good`);

  await ctx.runAt(configPath, '2026-11-17T08:00:00Z', [
    { key: 'a:22', line: 'no answer from a:22' },
  ]);

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
    expect.stringMatching(/^FAULT stu-watch\.config-copy:unsaved: .*\(E[A-Z]+\)/u),
  ]);
});

test('it starts a new reported file when it cannot read the old one, and tells stu once', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  const statePath = join(ctx.folder, 'reported.json');

  await writeFile(statePath, '{"faults": {"tun');

  await ctx.runAt(configPath, '2026-11-17T08:00:00Z', [
    { key: 'a:22', line: 'no answer from a:22' },
  ]);

  const kept = await readFile(`${statePath}.damaged`, 'utf8');

  const line = `the file of what the watcher had told stu was damaged, so the watcher started a new one, and kept a copy at ${statePath}.damaged. It sends every fault that is still open again, and no recovery for one that ended before this run`;

  expect(kept).toBe('{"faults": {"tun');

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
    `FAULT stu-watch.reported-file:damaged: ${line}`,
  ]);
});

test('it tells stu once that it cannot save while the disk stays full, and again when it fills a second time', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  const disk = { isFull: true };

  const runAt = (at: string) =>
    ctx.run({
      configPath,
      kinds: { tcp: makeStubKind([[]]) },
      at: Temporal.Instant.from(at),
      clock: createFakeClock({ startMs: Temporal.Instant.from(at).epochMilliseconds }),
      writeReported: (path, next) =>
        disk.isFull
          ? Promise.reject(Object.assign(new Error('no space left'), { code: 'ENOSPC' }))
          : writeReported(path, next),
    });

  await expect(runAt('2026-11-17T08:00:00Z')).rejects.toThrow();
  await expect(runAt('2026-11-17T08:01:00Z')).rejects.toThrow();

  disk.isFull = false;

  await runAt('2026-11-17T08:02:00Z');

  disk.isFull = true;

  await expect(runAt('2026-11-17T08:03:00Z')).rejects.toThrow();

  const text =
    'FAULT stu-watch.reported-file: the watcher cannot save its reported file (ENOSPC), so it reports nothing new until it can. No recovery message follows this one';

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([text, text]);
});

test('it keeps an open config-copy fault while the config does not load', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [] });

  await ctx.runAt(configPath, '2026-11-17T08:00:00Z', []);

  // a folder where the new copy is first written, so the copy that reaches stu stays readable
  await mkdir(`${configPath}.last-good.tmp`);

  const statePath = join(ctx.folder, 'reported.json');
  const notify = { kind: 'atc', session: 's-stu' };

  await writeFile(configPath, JSON.stringify({ notify, statePath: `${statePath}.2`, checks: [] }));

  await ctx.runAt(configPath, '2026-11-17T08:01:00Z', []);

  await writeFile(
    `${configPath}.last-good`,
    JSON.stringify({ notify, statePath: `${statePath}.2` }),
  );

  await writeFile(configPath, '{');

  await ctx.runAt(configPath, '2026-11-17T08:02:00Z', []);

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    expect.stringMatching(/^FAULT stu-watch\.config-copy:unsaved: /u),
    expect.stringMatching(/^FAULT stu-watch\.config:unreadable: /u),
  ]);
});

test('it tells stu once and changes no file when it has no right to read the reported file', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  const writes: string[] = [];

  const runAt = (at: string) =>
    ctx.run({
      configPath,
      kinds: { tcp: makeStubKind([[{ key: 'a:22', line: 'no answer from a:22' }]]) },
      at: Temporal.Instant.from(at),
      clock: createFakeClock({ startMs: Temporal.Instant.from(at).epochMilliseconds }),
      readReported: () =>
        Promise.reject(Object.assign(new Error('permission denied'), { code: 'EACCES' })),
      writeReported: (path) => {
        writes.push(path);

        return Promise.resolve();
      },
    });

  await expect(runAt('2026-11-17T08:00:00Z')).rejects.toThrow('permission denied');
  await expect(runAt('2026-11-17T08:01:00Z')).rejects.toThrow('permission denied');

  expect(writes).toStrictEqual([]);

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT stu-watch.reported-file: the watcher cannot read its reported file (EACCES), so no check runs until it can. No recovery message follows this one',
  ]);
});

test('it tells stu once when a run saves, then finds the disk full on that run and the next', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  const saves = { count: 0 };

  const runAt = (at: string) =>
    ctx.run({
      configPath,
      kinds: { tcp: makeStubKind([[{ key: 'a:22', line: 'no answer from a:22' }]]) },
      at: Temporal.Instant.from(at),
      clock: createFakeClock({ startMs: Temporal.Instant.from(at).epochMilliseconds }),
      writeReported: (path, next) => {
        saves.count += 1;

        return saves.count === 1
          ? writeReported(path, next)
          : Promise.reject(Object.assign(new Error('no space left'), { code: 'ENOSPC' }));
      },
    });

  await expect(runAt('2026-11-17T08:00:00Z')).rejects.toThrow('no space left');
  await expect(runAt('2026-11-17T08:01:00Z')).rejects.toThrow('no space left');

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
    'FAULT stu-watch.reported-file: the watcher cannot save its reported file (ENOSPC), so it reports nothing new until it can. No recovery message follows this one',
  ]);
});

test('it tells stu at the old session once while atc refuses the new one, and still runs the checks', async () => {
  const ctx = await setupTest();

  const folder = join(ctx.folder, 'refusing');

  await mkdir(folder);

  // the first key atc sees below is the one for the mistyped session, and every run tries it again
  const atc = await startStubAtc(folder, {
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: { 0: 'no_such_session' },
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  onTestFinished(() => atc.stop());

  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });
  const good = await readFile(configPath, 'utf8');

  const runAt = (at: string, faults: readonly Fault[]) =>
    ctx.run({
      configPath,
      kinds: { tcp: makeStubKind([faults]) },
      at: Temporal.Instant.from(at),
      clock: createFakeClock({ startMs: Temporal.Instant.from(at).epochMilliseconds }),
      notifiers: ctx.buildAtcNotifiers(atc.socketPath),
    });

  await runAt('2026-11-17T08:00:00Z', []);
  await writeFile(configPath, good.replace('s-stu', 's-sut'));
  await runAt('2026-11-17T08:01:00Z', [{ key: 'a:22', line: 'no answer from a:22' }]);
  await runAt('2026-11-17T08:02:00Z', [{ key: 'a:22', line: 'no answer from a:22' }]);
  await writeFile(configPath, good);
  await runAt('2026-11-17T08:03:00Z', [{ key: 'a:22', line: 'no answer from a:22' }]);

  const line =
    'the watcher cannot send through the changed notify block of its config (no_such_session), so it still sends here';

  expect(atc.stored.map((message) => [message.session, message.text])).toStrictEqual([
    ['s-stu', 'FAULT tunnel:a:22: no answer from a:22'],
    ['s-stu', `FAULT stu-watch.config:notify: ${line}`],
    [
      's-stu',
      `RECOVERED stu-watch.config:notify (failing since 2026-11-17T08:01:00.000Z): ${line}`,
    ],
  ]);
});

test('it moves to a new session once atc takes a message for it', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });
  const text = await readFile(configPath, 'utf8');

  await ctx.runAt(configPath, '2026-11-17T08:00:00Z', []);

  await writeFile(configPath, text.replace('s-stu', 's-next'));

  await ctx.runAt(configPath, '2026-11-17T08:01:00Z', [
    { key: 'a:22', line: 'no answer from a:22' },
  ]);

  await ctx.runAt(configPath, '2026-11-17T08:02:00Z', [
    { key: 'a:22', line: 'no answer from a:22' },
    { key: 'b:22', line: 'no answer from b:22' },
  ]);

  expect(ctx.atc.stored.map((message) => [message.session, message.text])).toStrictEqual([
    ['s-next', 'the config of stu-watch now names this session for its messages'],
    ['s-next', 'FAULT tunnel:a:22: no answer from a:22'],
    ['s-next', 'FAULT tunnel:b:22: no answer from b:22'],
  ]);
});

test('it announces a new session once while the copy of its address cannot be saved', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [] });
  const text = await readFile(configPath, 'utf8');

  await ctx.runAt(configPath, '2026-11-17T08:00:00Z', []);

  await writeFile(configPath, text.replace('s-stu', 's-next'));

  // a folder where the new copy is first written, so each write fails
  await mkdir(`${configPath}.last-good.tmp`);

  await ctx.runAt(configPath, '2026-11-17T08:01:00Z', []);
  await ctx.runAt(configPath, '2026-11-17T08:02:00Z', []);

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'the config of stu-watch now names this session for its messages',
    expect.stringMatching(/^FAULT stu-watch\.config-copy:unsaved: /u),
  ]);
});

test('it keeps the faults of the checks it cannot run in the summary while the config does not load', async () => {
  const ctx = await setupTest();
  const configPath = await ctx.seed.watchConfig({ checks: [{ id: 'tunnel', kind: 'tcp' }] });

  await ctx.runAt(configPath, '2026-11-17T08:00:00Z', [
    { key: 'a:22', line: 'no answer from a:22' },
  ]);

  await writeFile(configPath, '{');

  const runAt = (at: string, socketPath: string) =>
    ctx.run({
      configPath,
      kinds: {},
      at: Temporal.Instant.from(at),
      clock: createFakeClock({ startMs: Temporal.Instant.from(at).epochMilliseconds }),
      notifiers: ctx.buildAtcNotifiers(socketPath),
    });

  await runAt('2026-11-17T08:01:00Z', join(ctx.folder, 'no-daemon.sock'));
  await runAt('2026-11-17T09:01:00Z', ctx.atc.socketPath);

  expect(ctx.atc.stored.map((message) => message.text)).toStrictEqual([
    'FAULT tunnel:a:22: no answer from a:22',
    [
      'SUMMARY you may have missed messages from stu-watch since 2026-11-17T08:01:00.000Z. Every fault that no part of this summary lists had cleared by 2026-11-17T09:01:00.000Z. A fault you heard of before its start time here had cleared and come back. Broken then:',
      '- tunnel:a:22 (failing since 2026-11-17T08:00:00.000Z): no answer from a:22',
      '- stu-watch.config:unreadable (failing since 2026-11-17T08:01:00.000Z): the watcher cannot load its config, so no check runs until it is fixed: it is not valid JSON',
    ].join('\n'),
  ]);
});
